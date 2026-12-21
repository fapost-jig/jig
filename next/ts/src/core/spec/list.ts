// `jig spec list [--json]` and `jig spec read <id> spec|roadmap [--json]` (spec_list, _spec_list_json_specs, spec_read,
// _spec_read in scripts/lib/spec.sh): the reads. Local refs only: no fetch, no forge.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull, utf8Clean } from "../json.ts";

/** `json_utf8_clean` of a byte string, as a byte string. */
function cleanBytes(bytes: string): { text: string; lossy: boolean } {
  const c = utf8Clean(Buffer.from(bytes, "latin1"));
  return { text: Buffer.from(c.text, "utf8").toString("latin1"), lossy: c.lossy };
}
import { paths } from "../os/paths.ts";
import { isDir, isFile, isReadableFile, readByteString } from "../storage/spec.ts";
import { baseRef, branchNameOk, headBranch, showPath } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { bytesOf, padBytes } from "./out.ts";
import { writeWaiting } from "../owntree/owntree.ts";
import { AI_DIR, epicBranch, epicOf, epicState, mergedMemo, roadmapRef, specIds, specsDir, validId } from "./project.ts";
import type { Memo } from "./project.ts";
import { hasUncheckedDone, itemHandles, phaseCounts, progressLine, releaseLevel, specSummary, specTitle } from "./roadmap.ts";
import type { CountRow } from "./roadmap.ts";
import { withEpicHint } from "./onepic.ts";

const EM = bytesOf("—");

/** A file read as bash's `[ -r ] && [ -f ]` readers do: undefined when it is not a readable file. */
function readable(file: string): string | undefined {
  return isReadableFile(file) ? readByteString(file) : undefined;
}

/** `$(...)` of a text then `<<<`: the trailing newlines replaced by one, an empty text left empty. */
function hereString(text: string): string {
  const t = text.replace(/\n+$/, "");
  return t === "" ? "" : `${t}\n`;
}

// --- spec list (text) ------------------------------------------------------------------------------------------

/** `_spec_there_v`: the tasks of the items already checked where `jig spec item check` would start its write. */
export async function checkedThere(ctx: JigCtx, memo: Memo, id: string, roadmap: string, rows: readonly CountRow[]): Promise<Set<string>> {
  const there = new Set<string>();
  if (!hasUncheckedDone(rows)) return there;
  const line = epicOf(roadmap);
  if (line !== "" && epicState(line) !== "finished") return there;
  let ref = memo.baseRef;
  if (memo.recDir !== "" && isFile(paths.join(memo.recDir, `spec-${id}`))) {
    const w = await writeWaiting(ctx, `spec:${id}`);
    if (w !== undefined) ref = w.tip;
  }
  if (ref === "") return there;
  const text = (await showPath(ctx, ref, `${AI_DIR}/specs/${id}/roadmap.md`)) ?? "";
  for (const r of phaseCounts(text, memo.merged, true)) {
    if (r.kind === "item" && r.checked && r.task !== "") there.add(r.task);
  }
  return there;
}

/** `spec_progress`: "roadmap D/T done, F filed, fog G[, N merged but unchecked]". */
async function progress(ctx: JigCtx, memo: Memo, id: string, roadmap: string): Promise<string> {
  const rows = phaseCounts(readable(roadmap) ?? "", memo.merged, true);
  return progressLine(rows, await checkedThere(ctx, memo, id, roadmap, rows));
}

/** `spec_list_state`: what `spec list` says about a spec's progress, as a byte string. */
async function listState(ctx: JigCtx, memo: Memo, id: string, roadmap: string): Promise<string> {
  const line = epicOf(roadmap);
  if (line === "" || epicState(line) === "finished") return progress(ctx, memo, id, roadmap);
  const branch = epicBranch(line);
  const here = bytesOf(await headBranch(ctx));
  if (here === branch) return `${await progress(ctx, memo, id, roadmap)} (on ${branch})`;
  const name = Buffer.from(branch, "latin1").toString("utf8");
  if (!(await branchNameOk(ctx, name)) || (await baseRef(ctx, name)) === "") return `${branch} ${EM} branch missing`;
  return `${branch} ${EM} progress is on the epic`;
}

/** `spec_list_rows`: one `[id, title, state]` per spec, as byte strings. */
export async function listRows(ctx: JigCtx): Promise<Array<[string, string, string]>> {
  const root = specsDir(ctx.root);
  const memo = await mergedMemo(ctx);
  const rows: Array<[string, string, string]> = [];
  for (const id of specIds(ctx.root)) {
    let title = "";
    const missing: string[] = [];
    const spec = paths.join(root, id, "spec.md");
    const roadmap = paths.join(root, id, "roadmap.md");
    if (isFile(spec)) title = specTitle(readable(spec) ?? "");
    else missing.push("spec.md");
    if (!isFile(roadmap)) missing.push("roadmap.md");
    const state = missing.length > 0 ? `incomplete (no ${missing.join(", ")})` : await listState(ctx, memo, id, roadmap);
    if (title === "") title = "-";
    rows.push([bytesOf(id), title.replace(/\t/g, " "), state]);
  }
  return rows;
}

/** `jig spec list`: one aligned line per spec. */
export async function listText(ctx: JigCtx, out: SpecOut): Promise<void> {
  const rows = await listRows(ctx);
  if (rows.length === 0) return;
  let wi = 0;
  let wt = 0;
  for (const [i, t] of rows) {
    wi = Math.max(wi, i.length);
    wt = Math.max(wt, t.length);
  }
  for (const [i, t, s] of rows) out.out(`${padBytes(i, wi)}   ${padBytes(t, wt)}   ${s}\n`);
}

// --- spec list --json ------------------------------------------------------------------------------------------

/** `_spec_json_phases`: the phases with their items, and their sum. */
export function phasesJson(text: string, merged: ReadonlySet<string>): { phases: string; progress: string } {
  const rows = phaseCounts(text, merged, true);
  const handles = itemHandles(rows);
  let k = 0;
  let items = "";
  let out = "";
  let sd = 0;
  let st = 0;
  let sf = 0;
  let sg = 0;
  for (const r of rows) {
    if (r.kind === "section") continue;
    if (r.kind === "item") {
      const task = r.task === "" ? "null" : jsonQuote(r.task);
      const item = `{"id":"${handles[k++] as string}","text":${jsonQuote(r.text)},"checked":${r.checked},"done":${r.done},"task":${task},"fog":${r.fog}}`;
      items = items === "" ? item : `${items},${item}`;
      continue;
    }
    const num = jsonIntOrNull(r.phase);
    const t = r.title.endsWith("\r") ? r.title.slice(0, -1) : r.title;
    const title = t === "-" ? "null" : jsonQuote(t);
    const phase = `{"phase":${num},"title":${title},"done":${r.done},"total":${r.total},"filed":${r.filed},"fog":${r.fog},"items":[${items}]}`;
    out = out === "" ? phase : `${out},${phase}`;
    items = "";
    sd += r.done;
    st += r.total;
    sf += r.filed;
    sg += r.fog;
  }
  return { phases: `[${out}]`, progress: `{"done":${sd},"total":${st},"filed":${sf},"fog":${sg}}` };
}

/** `spec_release_check` as `spec list` asks it: the level, or "" for none and for a refusal. */
function releaseOf(text: string): string {
  const r = releaseLevel(text);
  return "level" in r ? r.level : "";
}

/** `_spec_json_waiting`: the edit of the spec that has not landed, with the roadmap on its branch, or `null`. */
async function waitingJson(ctx: JigCtx, memo: Memo, id: string): Promise<string> {
  const w = await writeWaiting(ctx, `spec:${id}`);
  if (w === undefined) return "null";
  const rec =
    `{"target":${jsonQuote(`spec:${id}`)},"branch":${jsonQuote(bytesOf(w.branch))},"base":${jsonQuote(bytesOf(w.base))}` +
    `,"commit":${jsonQuote(w.tip)},"commits":${w.commits},"pushed":${w.pushed},"pr":${jsonStrOrNull(bytesOf(w.pr))},"merged":false`;
  const content = hereString((await showPath(ctx, w.tip, `${AI_DIR}/specs/${id}/roadmap.md`)) ?? "");
  if (content === "") return `${rec},"progress":null,"phases":[]}`;
  const p = phasesJson(content, memo.merged);
  return `${rec},"progress":${p.progress},"phases":${p.phases}}`;
}

/** `_spec_list_json_specs` then the cleaning: `{"specs":[...]}`. */
export async function listJson(ctx: JigCtx, out: SpecOut): Promise<void> {
  const root = specsDir(ctx.root);
  const memo = await mergedMemo(ctx);
  const here = bytesOf(await headBranch(ctx));
  const specs: string[] = [];
  for (const id of specIds(ctx.root)) {
    const dir = paths.join(root, id);
    let title = "";
    let summary = "";
    const missing: string[] = [];
    const specFile = paths.join(dir, "spec.md");
    const roadmap = paths.join(dir, "roadmap.md");
    if (isFile(specFile)) {
      const text = readable(specFile) ?? "";
      title = specTitle(text);
      summary = specSummary(text);
    } else {
      missing.push('"spec.md"');
    }
    if (!isFile(roadmap)) missing.push('"roadmap.md"');
    let epic = "null";
    let phases = "[]";
    let prog = "null";
    let release = "";
    if (isFile(roadmap)) {
      const line = epicOf(roadmap);
      const loc = await roadmapRef(ctx, id);
      let ref = "";
      let fromFile = true;
      let content = "";
      if (loc.rc === 0 && loc.ref !== "") {
        ref = loc.ref;
        fromFile = false;
        content = hereString((await showPath(ctx, ref, `${AI_DIR}/specs/${id}/roadmap.md`)) ?? "");
      }
      if (line !== "") {
        const branch = epicBranch(line);
        const state = epicState(line);
        const checkedOut = state === "open" && branch === here;
        epic = `{"branch":${jsonQuote(branch)},"state":"${state}","checked_out":${checkedOut},"missing":${loc.rc !== 0},"ref":${jsonStrOrNull(bytesOf(ref))}}`;
      }
      const text = fromFile ? (readByteString(roadmap) ?? "") : content;
      if (fromFile || content !== "") release = releaseOf(text);
      if (loc.rc === 0 && (fromFile || content !== "")) {
        const p = phasesJson(text, memo.merged);
        phases = p.phases;
        prog = p.progress;
      }
    }
    const waiting = await waitingJson(ctx, memo, id);
    specs.push(
      `{"id":${jsonQuote(id)},"title":${jsonStrOrNull(title)},"summary":${jsonStrOrNull(summary)},"missing_files":[${missing.join(",")}]` +
        `,"release":${jsonStrOrNull(release)},"epic":${epic},"progress":${prog},"phases":${phases},"waiting":${waiting}}`,
    );
  }
  out.out(cleanBytes(`{"specs":[${specs.join(",")}]}\n`).text);
}

// --- spec read -------------------------------------------------------------------------------------------------

const READ_USAGE = "usage: jig spec read <id> spec|roadmap [--json]";

/** `_spec_read <as_json> <id> <kind>`: the document as written, or the object holding it. */
export async function read(ctx: () => Promise<JigCtx>, args: readonly string[], json: boolean, out: SpecOut): Promise<void> {
  if (args.length !== 2) throw new JigError("usage", `spec read: ${READ_USAGE}`);
  const [id, kind] = args as [string, string];
  if (id.startsWith("-")) throw new JigError("usage", `spec read: unexpected argument: ${id} (${READ_USAGE})`);
  if (kind !== "spec" && kind !== "roadmap") {
    if (kind.startsWith("-")) throw new JigError("usage", `spec read: unexpected argument: ${kind} (${READ_USAGE})`);
    throw new JigError("usage", `spec read: unknown document: ${kind} (one of: spec, roadmap)`);
  }
  const c = await ctx();
  if (!validId(id)) throw new JigError("usage", `spec read: invalid spec id: ${id}`);
  const root = specsDir(c.root);
  if (!isDir(paths.join(root, id))) throw new JigError("not-found", await withEpicHint(c, id, `spec read: no spec ${id}`));
  const rel = `${AI_DIR}/specs/${id}/${kind}.md`;
  let ref = "";
  if (kind === "roadmap") {
    const loc = await roadmapRef(c, id);
    if (loc.rc !== 0) {
      throw new JigError("epic-missing", `spec read: the roadmap of ${id} is on its epic, and the epic's branch is neither here nor fetched from the remote`);
    }
    ref = loc.ref;
  }
  let content: string;
  if (ref !== "") {
    const shown = await showPath(c, ref, rel);
    if (shown === undefined) throw new JigError("not-found", `spec read: ${id} has no ${kind}.md on ${ref}`);
    content = shown;
  } else {
    const file = paths.join(root, id, `${kind}.md`);
    if (!isFile(file)) throw new JigError("not-found", `spec read: ${id} has no ${kind}.md`);
    const text = readByteString(file);
    if (text === undefined) throw new JigError("failed", `spec read: cannot read ${rel}`);
    content = text;
  }
  if (!json) {
    out.out(content);
    return;
  }
  const clean = cleanBytes(content);
  out.out(
    `{"spec":${jsonQuote(id)},"kind":"${kind}","path":${jsonQuote(rel)},"ref":${jsonStrOrNull(ref)},"bytes":${content.length}` +
      `,"content":${jsonQuote(clean.text)},"lossy":${clean.lossy}}\n`,
  );
}
