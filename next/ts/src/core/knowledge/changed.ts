// `jig knowledge changed`: the knowledge documents created, modified, renamed or deleted since a base, and the edits to
// the sources stubs link (km_changed); `--to-review` prints only the linked sources that wait for a human
// (km_changed_sources_block).

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { textLines } from "../os/lines.ts";
import { isFile, readBytes } from "../storage/files.ts";
import { byteCompare } from "../storage/bytes.ts";
import { readStateValue, stateFile, validTaskId } from "../storage/state-read.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";
import { sourceStates } from "./stale.ts";
import { paths } from "../os/paths.ts";

const USAGE = "usage: jig knowledge changed --base <ref> | --task <id> [--to-review]";

/** `km_stub_sources`: one `{src, id, type}` per stub that is not retired, in document order. */
interface Stub {
  readonly src: string;
  readonly id: string;
  readonly type: string;
}

function stubSources(ctx: JigCtx): Stub[] {
  const stubs: Stub[] = [];
  for (const doc of allDocs(ctx)) {
    if (!doc.has) continue;
    const src = docSource(doc);
    if (src === "") continue;
    const status = fmGet(doc, "status");
    if (status !== "proposed" && status !== "active" && status !== "accepted") continue;
    stubs.push({ src, id: fmGet(doc, "id"), type: fmGet(doc, "type") });
  }
  return stubs;
}

/** `km_source_note`: "source of <id>" (", a decision record" for an ADR) of the first stub linking the source. */
function sourceNote(src: string, stubs: readonly Stub[]): string {
  const s = stubs.find((x) => x.src === src);
  return s === undefined ? "" : `source of ${s.id}${s.type === "adr" ? ", a decision record" : ""}`;
}

/**
 * `LC_ALL=C sort -k2,2` over name-status lines: the key is field 2 alone (the blanks before it included, fields
 * being runs of blanks and non-blanks), and lines with equal keys fall back to the whole line, byte by byte.
 */
function sortByField2(lines: readonly string[]): string[] {
  const key = (l: string): string => /^[ \t]*[^ \t]*([ \t]*[^ \t]*)/.exec(l)?.[1] ?? "";
  return [...lines].sort((a, b) => byteCompare(key(a), key(b)) || byteCompare(a, b));
}

const sortLines = (lines: readonly string[]): string[] => [...lines].sort(byteCompare);

/** `${line%%<TAB>*}` and `${line#*<TAB>}`. */
function splitTab(s: string): [string, string] {
  const i = s.indexOf("\t");
  return i < 0 ? [s, s] : [s.slice(0, i), s.slice(i + 1)];
}

async function gitLines(ctx: JigCtx, args: readonly string[]): Promise<string[]> {
  return textLines(text((await git(ctx, ctx.root, args)).stdout));
}

/** `jig_review_commit`: the full sha of a base, or a refusal naming the command. */
async function reviewCommit(ctx: JigCtx, ref: string, who: string): Promise<string> {
  if (ref === "" || ref.startsWith("-")) throw die(`${who}: invalid base: ${ref}`);
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (r.code !== 0) throw die(`${who}: cannot resolve commit: ${ref}`);
  return text(r.stdout).replace(/\n+$/, "");
}

/** The report of `km_changed` as its lines, for a resolved base. */
async function changedLines(ctx: JigCtx, base: string): Promise<string> {
  let out = "";
  let created = 0;
  let modified = 0;
  let deleted = 0;
  let renamed = 0;
  let seen = "";

  for (const line of sortByField2(await gitLines(ctx, ["diff", "--name-status", base, "--", ".ai/knowledge"]))) {
    if (line === "") continue;
    const [status, restOfLine] = splitTab(line);
    let rel = restOfLine;
    if (/^[RC]/.test(status)) {
      const [oldRel, newRel] = splitTab(rel);
      rel = newRel;
      if (!rel.endsWith(".md")) continue;
      out += `renamed    ${oldRel} -> ${rel}\n`;
      renamed++;
      seen += `\n${rel}`;
      continue;
    }
    if (!rel.endsWith(".md")) continue;
    seen += `\n${rel}`;
    if (status.startsWith("A")) {
      out += `created    ${rel}\n`;
      created++;
    } else if (status.startsWith("D")) {
      out += `deleted    ${rel}\n`;
      deleted++;
    } else {
      out += `modified   ${rel}\n`;
      modified++;
    }
  }

  // Untracked documents: `git diff` cannot see them. The two layers are not disjoint, so one already reported is
  // skipped (a substring test, as the shell's `case` makes it).
  for (const rel of sortLines(await gitLines(ctx, ["ls-files", "--others", "--exclude-standard", "--", ".ai/knowledge"]))) {
    if (rel === "" || !rel.endsWith(".md")) continue;
    if (`\n${seen}`.includes(`\n${rel}`)) continue;
    out += `created    ${rel}\n`;
    created++;
  }

  // Edits to the sources of stubs.
  const stubs = stubSources(ctx);
  let edits = 0;
  if (stubs.length > 0) {
    const specs = stubs.map((s) => `:(literal)${s.src}`);
    const srcSeen = new Set<string>();
    for (const line of sortByField2(await gitLines(ctx, ["diff", "--no-renames", "--name-status", base, "--", ...specs]))) {
      if (line === "") continue;
      const [status, rel] = splitTab(line);
      const note = sourceNote(rel, stubs);
      const word = status.startsWith("A") ? "created   " : status.startsWith("D") ? "deleted   " : "modified  ";
      out += `${word} ${rel}  (${note})\n`;
      srcSeen.add(rel);
      edits++;
    }
    for (const rel of sortLines(await gitLines(ctx, ["ls-files", "--others", "--exclude-standard", "--", ...specs]))) {
      if (rel === "" || srcSeen.has(rel)) continue;
      out += `created    ${rel}  (${sourceNote(rel, stubs)})\n`;
      edits++;
    }
  }

  out += `knowledge changed: ${created} created, ${modified} modified, ${renamed} renamed, ${deleted} deleted, ${edits} source edits\n`;
  return out;
}

/** `km_changed_sources_block`: the "Changed linked sources" block, or nothing. */
async function sourcesBlock(ctx: JigCtx, base: string): Promise<string> {
  const edits: { status: string; src: string }[] = [];
  for (const line of textLines(await changedLines(ctx, base))) {
    if (!line.includes("  (source of ")) continue;
    const status = /^[ \t]*([^ \t]+)/.exec(line)?.[1] ?? "";
    const src = line.replace(/^[a-z]+ +/, "").replace(/  \(source of .*$/, "");
    edits.push({ status, src });
  }
  if (edits.length === 0) return "";
  const states = await sourceStates(ctx);
  let body = "";
  for (const { status, src } of edits) {
    if (src === "") continue;
    for (const row of states) {
      if (row.src !== src) continue;
      if (!["changed", "unrecorded", "missing", "proposed"].includes(row.state)) continue;
      let size = "";
      if (status === "deleted") {
        // no size
      } else if ((await git(ctx, ctx.root, ["ls-files", "--error-unmatch", "--", `:(literal)${src}`])).code === 0) {
        const first = (await gitLines(ctx, ["diff", "--numstat", base, "--", `:(literal)${src}`]))[0] ?? "";
        const [added = "", removed = ""] = first.split("\t");
        if (added !== "" && added !== "-") size = `, +${added} -${removed}`;
      } else if (isFile(paths.join(ctx.root, src))) {
        const buf = readBytes(paths.join(ctx.root, src)) ?? Buffer.alloc(0);
        size = `, +${buf.filter((b) => b === 0x0a).length}`;
      }
      const note = fmGet(row.doc, "type") === "adr" ? ", a decision record" : "";
      body += `\n- ${fmGet(row.doc, "id")}: ${src} (${status}${size}${note}) — jig knowledge sources --diff ${fmGet(row.doc, "id")}`;
    }
  }
  return body === "" ? "" : `Changed linked sources — need your review (jig-accept):${body}\n`;
}

export async function knowledgeChanged(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  let base = "";
  let taskId = "";
  let toReview = false;
  for (let i = 0; i < args.length; ) {
    const a = args[i];
    if (a === "--base" || a === "--task") {
      if (args.length - i < 2) throw die(`knowledge changed: ${a} requires a value`);
      if (a === "--base") base = args[i + 1] ?? "";
      else taskId = args[i + 1] ?? "";
      i += 2;
    } else if (a === "--to-review") {
      toReview = true;
      i++;
    } else {
      throw die(USAGE);
    }
  }

  if (base === "" && taskId !== "") {
    // `task_dir` dies inside the command substitution on an invalid id: its message is printed, the test sees no file.
    if (!validTaskId(taskId)) out.err(`jig: error: invalid task id: ${taskId}\n`);
    if (!validTaskId(taskId) || !isFile(stateFile(ctx, taskId))) throw die(`knowledge changed: unknown task: ${taskId}`);
    base = readStateValue(ctx, taskId, "base_commit") ?? "";
    if (base === "") throw die(`knowledge changed: task ${taskId} has no base_commit; pass --base <ref>`);
  }
  if (base === "") throw die(USAGE);
  base = await reviewCommit(ctx, base, "knowledge changed");

  out.out(toReview ? await sourcesBlock(ctx, base) : await changedLines(ctx, base));
  return 0;
}
