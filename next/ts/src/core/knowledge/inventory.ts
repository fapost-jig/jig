// `jig knowledge inventory [--scope <dir>]`: deterministic facts about the repository's shape (km_inventory).

import type { JigCtx, Output } from "../context.ts";
import { frameworkAgentFiles } from "../install/adapters.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { fileSize, isDir as isDirFs, isFile, isSymlink } from "../storage/files.ts";
import { sortBytes } from "../storage/bytes.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";

const AI = ".ai/";

/** `printf '%-14s %s'`: the label padded to 14 characters, a space, the rest. */
function row(label: string, rest: string): string {
  return `${label.padEnd(14)} ${rest}\n`;
}

/** `km_files_word`. */
function filesWord(n: number): string {
  return n === 1 ? "1 file" : `${n} files`;
}

/** `tr '\0' '\n'`, split into lines (a name with a newline is two lines). */
function nulLines(buf: Buffer): string[] {
  return text(buf).replaceAll("\0", "\n").split("\n");
}

/** awk's `tolower` in the C locale: ASCII only. */
function lowerAscii(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** The awk's `instruction(p)`: a file that holds another tool's project rules. */
function isInstruction(p: string): boolean {
  const b = p.slice(p.lastIndexOf("/") + 1);
  if (b === "AGENTS.md" || b === "CLAUDE.md" || b === "GEMINI.md") return true;
  if (b === ".cursorrules" || b === ".windsurfrules") return true;
  if (p === ".github/copilot-instructions.md" || p.endsWith("/.github/copilot-instructions.md")) return true;
  return /^\.cursor\/rules\/[^/]*\.mdc$/.test(p) || /\/\.cursor\/rules\/[^/]*\.mdc$/.test(p);
}

/** `km_inventory`. */
export async function knowledgeInventory(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  let scope = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--scope") {
      if (args.length - i < 2) throw die("knowledge inventory: --scope requires a value");
      scope = args[i + 1] as string;
      i += 2;
    } else {
      throw die(`knowledge inventory: unknown argument: ${a}`);
    }
  }

  if (scope !== "") {
    if (scope.startsWith("/")) throw die(`knowledge inventory: --scope must be repository-relative: ${scope}`);
    if (scope.includes("..")) throw die(`knowledge inventory: --scope may not contain '..': ${scope}`);
    if (/[^A-Za-z0-9._/-]/.test(scope)) throw die(`knowledge inventory: invalid --scope '${scope}': expected [A-Za-z0-9._/-]`);
    if (scope.endsWith("/")) scope = scope.slice(0, -1);
    if (!isDirAt(ctx.root, scope)) throw die(`knowledge inventory: no such directory: ${scope}`);
  }
  const prefix = scope === "" ? "" : `${scope}/`;
  const spec = scope === "" ? "." : scope;

  const tr = await git(ctx, ctx.root, ["ls-files", "-z", "--", spec]);
  if (tr.code !== 0) throw die("knowledge inventory: could not list tracked files");
  const tracked = sortBytes(nulLines(tr.stdout));
  const ur = await git(ctx, ctx.root, ["ls-files", "-z", "--others", "--exclude-standard", "--", spec]);
  if (ur.code !== 0) throw die("knowledge inventory: could not list untracked files");
  const ir = await git(ctx, ctx.root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", spec]);
  if (ir.code !== 0) throw die("knowledge inventory: could not list ignored files");

  let result = "";
  const strip = (f: string): string => (f.startsWith(prefix) ? f.slice(prefix.length) : f);

  for (const t of tracked) {
    if (t === "") continue;
    const f = strip(t);
    if (f.includes("/")) continue;
    result += row("root:", prefix + f);
  }

  // `<state><TAB><path>` for every candidate; the awk's pass sorts them into instruction files, documents and skipped directories.
  const all: string[] = [];
  for (const t of tracked) all.push(`tracked\t${t}`);
  for (const u of nulLines(ur.stdout)) all.push(`untracked\t${u}`);
  for (const g of nulLines(ir.stdout)) all.push(`ignored\t${g}`);
  const classed: string[] = [];
  const agentFiles = frameworkAgentFiles(ctx);
  for (const line of all) {
    const tab = line.indexOf("\t");
    const state = tab < 0 ? line : line.slice(0, tab);
    const p = line.slice(state.length + 1);
    if (p === "" || p.includes("\t")) continue;
    if (p.startsWith(AI) || p.startsWith(".git/")) continue;
    if (p.startsWith(".claude/skills/") || p.startsWith(".codex/skills/")) continue;
    if (agentFiles.includes(p)) continue;
    if (state === "ignored" && p.endsWith("/")) {
      classed.push(`skip\t${p}`);
      continue;
    }
    const lb = lowerAscii(p.slice(p.lastIndexOf("/") + 1));
    if (lb === "claude.local.md") continue;
    if (isInstruction(p)) classed.push(`inst\t${p}\t${state}`);
    else if (/\.(md|mdc|markdown|rst|adoc)$/.test(lb)) classed.push(`doc\t${p}\t${state}`);
  }
  const cls = sortBytes(classed);

  // Sources already linked by a stub: `<source><TAB><id>`, in document order.
  const linked: [string, string][] = [];
  for (const d of allDocs(ctx)) {
    if (!d.has) continue;
    const src = docSource(d);
    if (src === "") continue;
    const f = `${src}\t${fmGet(d, "id")}`.split("\t");
    linked.push([f[0] as string, f[1] ?? ""]);
  }

  for (const line of cls) {
    const [k, p = "", state = ""] = line.split("\t");
    if (k !== "inst") continue;
    const src = linked.find((l) => l[0] === p)?.[1] ?? "";
    if (state === "tracked" && src === "") result += row("instructions:", p);
    else if (state === "tracked") result += row("instructions:", `${p}  (linked by ${src})`);
    else result += row("instructions:", `${p}  (${state})`);
  }

  let last = "";
  let count = 0;
  for (const t of tracked) {
    if (t === "") continue;
    const f = strip(t);
    if (!f.includes("/")) continue;
    const dir = f.slice(0, f.indexOf("/"));
    if (dir !== last) {
      if (last !== "") result += row("tree:", `${prefix}${last}  (${filesWord(count)})`);
      last = dir;
      count = 0;
    }
    count++;
  }
  if (last !== "") result += row("tree:", `${prefix}${last}  (${filesWord(count)})`);

  // Only existing regular files are measured: a symlink would report what it points at.
  const by = new Map<string, string>();
  for (const [s, id] of linked) by.set(s, id);
  for (const line of cls) {
    const f = line.split("\t");
    if (f[0] !== "doc") continue;
    const p = f[1] as string;
    let extra = f[2] as string;
    const abs = paths.join(ctx.root, p);
    if (isFile(abs) && !isSymlink(abs)) {
      const size = fileSize(abs);
      if (size !== undefined) extra += `, ${size} bytes`;
    }
    const by1 = by.get(p);
    if (by1 !== undefined) extra += `, linked by ${by1}`;
    result += row("doc:", `${p}  (${extra})`);
  }
  for (const line of cls) {
    const f = line.split("\t");
    if (f[0] === "skip") result += row("skipped:", `${f[1]}  (ignored directory, not inspected)`);
  }

  out.out(result);
  return 0;
}

function isDirAt(root: string, rel: string): boolean {
  return isDirFs(paths.join(root, rel));
}
