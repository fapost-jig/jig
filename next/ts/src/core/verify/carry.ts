// The green run a `jig verify` carries (adr-20261208-verify-carries-a-green-run-over-docs-and-comments). A run that passed writes
// a record in its checkout (`.ai/runtime/verify/green`): the tree of the working state it checked and the key of everything else
// the verdict depended on. The next run with the same key compares its own tree with that one; when every path that differs is
// markdown no test reads, or a `.ts` or `.sh` file whose change is whole comment lines, it carries the green result in one line
// instead of running the checks. Anything else, and anything this module cannot judge, runs the checks. TypeScript only: the
// bash jig of 0.51.2 never carries (an intended difference).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { mapApply } from "./map.ts";
import * as vfs from "../storage/verify-files.ts";

// --- the code of a source file, comments left out ----------------------------------------------------------------------------

/** A source kind whose whole comment lines the carry may skip. */
export type SourceKind = "ts" | "sh";

/** The kind of a path by its extension, or undefined for any other file. */
export function sourceKind(path: string): SourceKind | undefined {
  if (path.endsWith(".ts")) return "ts";
  if (path.endsWith(".sh")) return "sh";
  return undefined;
}

// A comment that a tool reads: a type checker, a linter, a bundler. Changing one changes a verdict, so its line is code.
const TS_DIRECTIVE = /@ts-|eslint|biome-|prettier-ignore|\bc8\b|istanbul|@license|@preserve|[@#]__PURE__|sourceMappingURL|^\/\/\/|^\/\*!/;
const SH_DIRECTIVE = /shellcheck/i;

/**
 * The code lines of a shell script, in order: every line but blank ones and whole comment lines outside a string or a here
 * document. The shebang and a `# shellcheck` directive are code. Undefined when the scan cannot be trusted: a string or a here
 * document left open at the end of the file.
 */
function shCode(src: string): string[] | undefined {
  const lines = src.split("\n");
  const code: string[] = [];
  let quote = ""; // "", "'", "\"" or "$'"
  let continued = false;
  const pending: Array<{ delim: string; strip: boolean }> = [];
  let doc: { delim: string; strip: boolean } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (doc !== undefined) {
      code.push(line);
      if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) doc = pending.shift();
      continue;
    }
    if (quote === "" && !continued) {
      const t = line.trim();
      if (t === "") continue;
      if (t.startsWith("#")) {
        if ((i === 0 && line.startsWith("#!")) || SH_DIRECTIVE.test(t)) code.push(line);
        continue;
      }
    }
    code.push(line);
    continued = false;
    for (let j = 0; j < line.length; j++) {
      const c = line[j] as string;
      if (quote === "'") {
        if (c === "'") quote = "";
        continue;
      }
      if (quote === "\"" || quote === "$'") {
        if (c === "\\") j++;
        else if ((quote === "\"" && c === "\"") || (quote === "$'" && c === "'")) quote = "";
        continue;
      }
      if (c === "\\") {
        if (j === line.length - 1) continued = true;
        j++;
        continue;
      }
      if (c === "'") {
        quote = j > 0 && line[j - 1] === "$" ? "$'" : "'";
        continue;
      }
      if (c === "\"") {
        quote = "\"";
        continue;
      }
      if (c === "#" && (j === 0 || /[\s;|&()]/.test(line[j - 1] as string))) break;
      if (c === "<" && line[j + 1] === "<") {
        if (line[j + 2] === "<") {
          j += 2;
          continue;
        }
        const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z0-9_]+))/.exec(line.slice(j));
        if (m === null) return undefined;
        pending.push({ delim: (m[2] ?? m[3] ?? m[4]) as string, strip: m[1] === "-" });
        j += m[0].length - 1;
      }
    }
    if (quote === "" && pending.length > 0) doc = pending.shift();
  }
  if (quote !== "" || doc !== undefined || pending.length > 0 || continued) return undefined;
  return code;
}

// The words after which a `/` starts a regular expression, not a division.
const REGEX_AFTER_WORD = /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await|instanceof)$/;

/**
 * The code lines of a TypeScript file, in order: every line but blank ones and whole comment lines (`//`, and `/* … *\/` lines
 * that hold nothing else) outside a string, a template literal or a regular expression. A directive a tool reads is code, and
 * so is every line of a legal comment (`/*!`, `@license`, `@preserve`). Undefined when the scan cannot be trusted: a string,
 * template, comment or brace left open at the end, or a regular expression that does not close on its line.
 */
function tsCode(src: string): string[] | undefined {
  const lines = src.split("\n");
  const code: string[] = [];
  // The open constructs: "{" a brace of code, "${" a template's expression, "`" a template's text.
  const stack: string[] = [];
  let block = false;
  let legal = false;
  let quote = ""; // a string continued by a backslash at the end of a line
  let prev = ""; // the last significant code text, for the regex rule
  const inTemplate = (): boolean => stack[stack.length - 1] === "`";

  for (const line of lines) {
    const t = line.trim();
    // A line that starts outside any string: blank, or a whole comment, is not code.
    if (!block && quote === "" && !inTemplate()) {
      if (t === "") continue;
      if (t.startsWith("//")) {
        if (TS_DIRECTIVE.test(t)) code.push(line);
        continue;
      }
      if (t.startsWith("/*")) {
        const end = t.indexOf("*/", 2);
        if (end < 0) {
          block = true;
          legal = t.startsWith("/*!") || /@license|@preserve/.test(t);
          if (legal || TS_DIRECTIVE.test(t)) code.push(line);
          continue;
        }
        if (t.slice(end + 2).trim() === "") {
          if (TS_DIRECTIVE.test(t)) code.push(line);
          continue;
        }
        // A comment followed by code on its line: the line is code, scanned below.
      }
    } else if (block) {
      const end = line.indexOf("*/");
      if (end < 0 || line.slice(end + 2).trim() === "") {
        if (legal || TS_DIRECTIVE.test(t)) code.push(line);
        if (end >= 0) {
          block = false;
          legal = false;
        }
        continue;
      }
    }

    code.push(line);
    let j = 0;
    if (block) {
      j = line.indexOf("*/") + 2;
      block = false;
      legal = false;
    }
    for (; j < line.length; j++) {
      const c = line[j] as string;
      if (quote !== "") {
        if (c === "\\") {
          if (j === line.length - 1) break;
          j++;
        } else if (c === quote) {
          quote = "";
          prev = "x";
        }
        continue;
      }
      if (inTemplate()) {
        if (c === "\\") j++;
        else if (c === "`") {
          stack.pop();
          prev = "x";
        } else if (c === "$" && line[j + 1] === "{") {
          stack.push("${");
          j++;
          prev = "(";
        }
        continue;
      }
      if (c === "/" && line[j + 1] === "/") break;
      if (c === "/" && line[j + 1] === "*") {
        const end = line.indexOf("*/", j + 2);
        if (end < 0) {
          block = true;
          legal = line.startsWith("/*!", j) || /@license|@preserve/.test(line.slice(j));
          break;
        }
        j = end + 1;
        continue;
      }
      if (/\s/.test(c)) continue;
      if (c === "'" || c === "\"") {
        quote = c;
        continue;
      }
      if (c === "`") {
        stack.push("`");
        continue;
      }
      if (c === "{") {
        stack.push("{");
        prev = c;
        continue;
      }
      if (c === "}") {
        const top = stack.pop();
        if (top === undefined) return undefined;
        prev = top === "${" ? "x" : c;
        continue;
      }
      if (c === "/") {
        const before = prev.trim();
        const regex = before === "" || /[(,=:[!&|?{};+\-*%<>~^]$/.test(before) || REGEX_AFTER_WORD.test(before);
        if (!regex) {
          prev = c;
          continue;
        }
        let k = j + 1;
        let cls = false;
        for (; k < line.length; k++) {
          const d = line[k] as string;
          if (d === "\\") k++;
          else if (d === "[") cls = true;
          else if (d === "]") cls = false;
          else if (d === "/" && !cls) break;
        }
        if (k >= line.length) return undefined;
        j = k;
        prev = "x";
        continue;
      }
      if (/[\w$]/.test(c)) {
        // A whole word, so the regex rule can see `return` and the like.
        let k = j;
        while (k + 1 < line.length && /[\w$]/.test(line[k + 1] as string)) k++;
        prev = `${prev.slice(-20)} ${line.slice(j, k + 1)}`;
        j = k;
        continue;
      }
      prev = c;
    }
    // A string that does not end on its line is continued only by a backslash; anything else is a scan gone wrong.
    if (quote !== "" && !line.endsWith("\\")) return undefined;
  }
  if (block || quote !== "" || stack.length > 0) return undefined;
  return code;
}

/** The code lines of a source text (blank and whole comment lines left out), or undefined when it cannot be judged. */
export function codeLines(src: string, kind: SourceKind): string[] | undefined {
  if (src.includes("\0")) return undefined;
  const text = src.replaceAll("\r\n", "\n");
  return kind === "ts" ? tsCode(text) : shCode(text);
}

/** Whether `before` and `after` differ in whole comment lines (and blank ones) only. */
export function commentsOnly(before: string, after: string, kind: SourceKind): boolean {
  const a = codeLines(before, kind);
  const b = codeLines(after, kind);
  if (a === undefined || b === undefined) return false;
  return a.length === b.length && a.every((l, i) => l === b[i]);
}

// --- markdown ------------------------------------------------------------------------------------------------------------------

// Markdown a test or a tool reads as data, whatever a map says: what `jig upgrade` places, the
// tests and their fixtures, the project map itself. Knowledge is not here: it reaches a test only when a map says so.
const DATA_SEGMENTS = new Set(["tests", "test", "fixtures", "schemas", "templates", "skills", "profiles"]);
const DATA_PREFIXES = [".ai/verify/", ".ai/templates/", ".ai/profiles/"];

/** Whether a path is markdown: `.md` or `.mdx`, in any case. */
export function isMarkdown(path: string): boolean {
  return /\.mdx?$/i.test(path);
}

/**
 * Whether a markdown path reaches no test: not under a directory whose markdown is data, and decided `-` (or not at all) by
 * every map given. A map that names a test for it is a claim that a test reads it.
 */
export function docReachesNoTest(path: string, maps: readonly string[]): boolean {
  if (!isMarkdown(path)) return false;
  if (DATA_PREFIXES.some((p) => path.startsWith(p))) return false;
  if (path.split("/").slice(0, -1).some((s) => DATA_SEGMENTS.has(s))) return false;
  for (const map of maps) {
    const decided = mapApply(map, [path])[0] ?? "";
    const decision = decided.slice(decided.indexOf("\t") + 1);
    if (decision !== "-" && decision !== "?") return false;
  }
  return true;
}

// --- the diff between two trees ------------------------------------------------------------------------------------------------

/** One path of `git diff-tree -r -M --raw`: its status letter, modes, blobs and path (and the source path of a rename). */
export interface TreeChange {
  readonly status: string;
  readonly oldMode: string;
  readonly newMode: string;
  readonly oldBlob: string;
  readonly newBlob: string;
  readonly path: string;
  readonly from?: string | undefined;
}

/** `git diff-tree -r -z --raw` output, parsed. */
export function parseRawDiff(out: string): TreeChange[] {
  const parts = out.split("\0");
  const changes: TreeChange[] = [];
  for (let i = 0; i < parts.length; ) {
    const head = parts[i] as string;
    if (!head.startsWith(":")) {
      i++;
      continue;
    }
    const [oldMode, newMode, oldBlob, newBlob, status] = head.slice(1).split(" ") as [string, string, string, string, string];
    const letter = status.charAt(0);
    if (letter === "R" || letter === "C") {
      changes.push({ status: letter, oldMode, newMode, oldBlob, newBlob, from: parts[i + 1] as string, path: parts[i + 2] as string });
      i += 3;
    } else {
      changes.push({ status: letter, oldMode, newMode, oldBlob, newBlob, path: parts[i + 1] as string });
      i += 2;
    }
  }
  return changes;
}

const REGULAR = new Set(["100644", "100755"]);

/**
 * Whether one change cannot break code: markdown that reaches no test (added, changed, deleted, or renamed markdown to
 * markdown), or a `.ts`/`.sh` file changed in whole comment lines only, its mode kept. `blob` reads a blob's text.
 */
export async function nonCode(c: TreeChange, maps: readonly string[], blob: (sha: string) => Promise<string | undefined>): Promise<boolean> {
  const doc = (p: string): boolean => docReachesNoTest(p, maps);
  switch (c.status) {
    case "A":
      return REGULAR.has(c.newMode) && doc(c.path);
    case "D":
      return REGULAR.has(c.oldMode) && doc(c.path);
    case "R":
      return REGULAR.has(c.oldMode) && REGULAR.has(c.newMode) && doc(c.from ?? "") && doc(c.path);
    case "M": {
      if (!REGULAR.has(c.oldMode) || c.oldMode !== c.newMode) return false;
      if (doc(c.path)) return true;
      const kind = sourceKind(c.path);
      if (kind === undefined) return false;
      const before = await blob(c.oldBlob);
      const after = await blob(c.newBlob);
      if (before === undefined || after === undefined) return false;
      return commentsOnly(before, after, kind);
    }
    default:
      return false;
  }
}

// --- the record ------------------------------------------------------------------------------------------------------------------

/** Where a checkout keeps its last green run. */
export function recordPath(ctx: JigCtx): string {
  return `${ctx.root}/.ai/runtime/verify/green`;
}

/** The record: the tree a green run checked, when, and the key it was run under. */
export interface GreenRecord {
  readonly tree: string;
  readonly at: string;
  readonly key: readonly string[];
}

export function formatRecord(r: GreenRecord): string {
  return `tree: ${r.tree}\nat: ${r.at}\n${r.key.map((k) => `key: ${k}\n`).join("")}`;
}

export function parseRecord(t: string): GreenRecord | undefined {
  let tree = "";
  let at = "";
  const key: string[] = [];
  for (const line of t.split("\n")) {
    if (line.startsWith("tree: ")) tree = line.slice(6);
    else if (line.startsWith("at: ")) at = line.slice(4);
    else if (line.startsWith("key: ")) key.push(line.slice(5));
  }
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return undefined;
  return { tree, at, key };
}

/** Write the record of a green run; a record that cannot be written is a carry missed, never a failure. */
export function writeRecord(ctx: JigCtx, r: GreenRecord): void {
  const file = recordPath(ctx);
  if (!vfs.makeDirs(file.slice(0, file.lastIndexOf("/")))) return;
  vfs.writeText(file, formatRecord(r));
}

/** Forget the green run: a run that did not pass comes after it. Only the one file this module names is removed, its shape checked. */
export function dropRecord(ctx: JigCtx): void {
  const file = recordPath(ctx);
  if (!file.endsWith("/.ai/runtime/verify/green")) return;
  vfs.removeFile(file);
}

// --- the tree of the working state ---------------------------------------------------------------------------------------------

/**
 * The tree of the checkout as it is now: tracked and untracked files that are not ignored, staged or not, `.ai/runtime` left
 * out. Built in a copy of the index, so the checkout's own index is never touched; "" when git cannot build it.
 */
export async function snapshotTree(ctx: JigCtx, tmpDir: string): Promise<string> {
  const idx = await git(ctx, ctx.root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (idx.code !== 0) return "";
  const real = text(idx.stdout).replace(/\n$/, "");
  // The index is copied over a file made for this run, and git builds a new one in its place when there is none to copy.
  const tmp = vfs.makeTempFile(tmpDir, "jig-verify-index");
  if (tmp === undefined) return "";
  try {
    if (vfs.isFile(real)) {
      if (!vfs.copyFile(real, tmp)) return "";
    } else {
      vfs.removeFile(tmp);
    }
    const env = { GIT_INDEX_FILE: tmp };
    // No pathspec: `git add` refuses one that names an ignored path, and `.ai/runtime` usually is.
    const add = await git(ctx, ctx.root, ["add", "-A"], { env });
    if (add.code !== 0) return "";
    // A project that does not ignore its runtime state still keeps the record out of the tree it describes.
    const rm = await git(ctx, ctx.root, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".ai/runtime"], { env });
    if (rm.code !== 0) return "";
    const tree = await git(ctx, ctx.root, ["write-tree"], { env });
    if (tree.code !== 0) return "";
    return text(tree.stdout).trim();
  } finally {
    vfs.removeFile(tmp);
  }
}

/** The blob ids of files, by `git hash-object`; "" for each when git cannot answer. */
export async function hashFiles(ctx: JigCtx, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const r = await git(ctx, ctx.root, ["hash-object", "--no-filters", "--stdin-paths"], { input: `${files.join("\n")}\n` });
  const ids = r.code === 0 ? text(r.stdout).split("\n").filter((l) => l !== "") : [];
  return files.map((_, i) => ids[i] ?? "");
}

// --- the carry -----------------------------------------------------------------------------------------------------------------

/** The paths a carried run names, or undefined when the run must check. */
export async function carriedFrom(ctx: JigCtx, record: GreenRecord, key: readonly string[], tree: string): Promise<string[] | undefined> {
  if (tree === "" || record.key.length !== key.length || record.key.some((k, i) => k !== key[i])) return undefined;
  if (record.tree === tree) return [];
  const diff = await git(ctx, ctx.root, ["diff-tree", "-r", "-z", "-M", "--raw", "--no-ext-diff", "--no-textconv", record.tree, tree]);
  if (diff.code !== 0) return undefined;
  const changes = parseRawDiff(text(diff.stdout));
  const maps = projectMaps(ctx);
  const blob = async (sha: string): Promise<string | undefined> => {
    const r = await git(ctx, ctx.root, ["cat-file", "blob", sha]);
    return r.code === 0 ? text(r.stdout) : undefined;
  };
  const paths: string[] = [];
  for (const c of changes) {
    if (!(await nonCode(c, maps, blob))) return undefined;
    paths.push(c.path);
  }
  return paths;
}

/** Every project map in the checkout (`.ai/verify/*.map`), as text. */
function projectMaps(ctx: JigCtx): string[] {
  const dir = `${ctx.root}/.ai/verify`;
  if (!vfs.isDir(dir)) return [];
  return vfs
    .dirEntries(dir)
    .filter((e) => e.kind === "file" && e.name.endsWith(".map"))
    .map((e) => vfs.readText(`${dir}/${e.name}`) ?? "");
}

/** The line a carried run says, naming what changed since the green run. */
export function carryLine(at: string, paths: readonly string[]): string {
  const what = paths.length === 0 ? "nothing changed since" : `since then only docs and comment lines changed: ${paths.join(", ")}`;
  return `verify: carried the green run of ${at}: ${what} (jig verify --rerun runs the checks)`;
}
