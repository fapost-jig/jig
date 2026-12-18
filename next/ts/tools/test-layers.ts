// The layers of the TypeScript suite as a check (convention-test-layers): which test files drive the whole CLI or start a
// process of their own, and the list (test/ratchet.tsv) of those that may still do it. The list only shrinks: a file is
// listed or it is a test of the new kind, and a listed file is rewritten to the new kind, not moved or renamed.
//
//   node tools/test-layers.ts                  print the list as the tree stands (what to put in test/ratchet.tsv)
//   node tools/test-layers.ts --base <file>    compare test/ratchet.tsv with the list of the base; exit 1 when it grew
//
// A test file outside test/scenario/ is a violator of
//   dispatcher  a value of src/cli/run.ts or src/cli/main.ts is reachable from it through its imports (test/, tools/ and
//               src/cli/ are followed; `import type` and `export type` load nothing and are not edges), so it runs the CLI;
//   executor    the file itself imports `exec` from src/core/exec.ts, or anything from src/core/os/process.ts, so it starts
//               processes behind the core's back. The tests of the executor itself are exempt by name (EXECUTOR_EXEMPT).
// A third reason, `slow`, is put in the list by hand for a file that reaches neither and still takes over 1.5 s (the mean on
// Linux of three green runs of main): the time budget (tools/budget.ts) judges every file not in the list against 2 s, and a
// quarter's margin keeps a runner's noise from failing CI over a file of the old kind.
//
// The scanner is this file's own (it does not reuse test/architecture.test.ts's, which holds the OS boundary of src/ and
// is listed in the OS-layer path lists of CI): `lex` blanks comments, strings and regular expressions so that a call or an
// import is found only where there is one.
//
// The list's lines are `<file relative to next/ts>\t<tests>\t<reason>`; `#` starts a comment line; CRLF is tolerated.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Reason = "dispatcher" | "executor" | "slow";
export const REASONS: readonly Reason[] = ["dispatcher", "executor", "slow"];

/** The source of every file the scan reads: path relative to next/ts with forward slashes, to its text. */
export type Tree = ReadonlyMap<string, string>;

export interface Row {
  /** Relative to next/ts, forward slashes. */
  readonly file: string;
  /** How many tests the file has now (`testCount`). */
  readonly tests: number;
  readonly reason: Reason;
}

/** The dispatcher: a value of either file means the whole CLI is loaded. */
export const DISPATCHER: readonly string[] = ["src/cli/run.ts", "src/cli/main.ts"];

/** The process module and the executor in front of it. */
const EXECUTOR = "src/core/exec.ts";
const PROCESS = "src/core/os/process.ts";

/** The tests of the executor itself: they start processes because that is what they test. */
export const EXECUTOR_EXEMPT: readonly string[] = ["test/os/", "test/exec.test.ts", "test/exec-memo.test.ts"];

/** Where the scenarios live: the one folder in which a test may drive the whole CLI. */
export const SCENARIO_DIR = "test/scenario/";

/** The directories of next/ts the scan reads: a test's imports are followed through them and no further. */
const SCAN_DIRS: readonly string[] = ["test", "tools", "src/cli"];

/** A path of this machine as the list and the tree spell it. */
export const toPosix = (p: string): string => p.replaceAll("\\", "/");

// --- the scanner ----------------------------------------------------------------------------------------------------

const isWord = (c: string): boolean => /[\w$]/.test(c);
const blank = (c: string): string => (c === "\n" || c === "\r" ? c : " ");
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/**
 * `text` with the same length and the same lines, where every comment, the inside of every string and template (its `${…}`
 * expressions are code and stay) and the body of every regular expression literal is blanked to spaces. What is left is
 * the code, and the quotes around the blanked strings, so that a specifier can be read back from the original at the
 * offset a match found it at.
 */
export function lex(text: string): string {
  const n = text.length;
  let i = 0;
  let out = "";
  const skip = (): void => {
    out += blank(text[i] as string);
    i++;
  };
  const string = (q: string): void => {
    out += q;
    i++;
    while (i < n) {
      const c = text[i] as string;
      if (c === "\\") {
        skip();
        if (i < n) skip();
      } else if (c === q) {
        out += q;
        i++;
        return;
      } else if (c === "\n") {
        return;
      } else {
        skip();
      }
    }
  };
  const regex = (): boolean => {
    // A regular expression ends on its line; one that does not is a division after all, and the text goes on as code.
    let j = i + 1;
    let inClass = false;
    while (j < n && text[j] !== "\n") {
      const c = text[j] as string;
      if (c === "\\") j++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) break;
      j++;
    }
    if (j >= n || text[j] !== "/") return false;
    out += "/";
    i++;
    while (i < j) skip();
    out += "/";
    i++;
    return true;
  };
  const template = (): void => {
    out += "`";
    i++;
    while (i < n) {
      const c = text[i] as string;
      if (c === "\\") {
        skip();
        if (i < n) skip();
      } else if (c === "`") {
        out += "`";
        i++;
        return;
      } else if (c === "$" && text[i + 1] === "{") {
        out += "${";
        i += 2;
        code(true);
        if (text[i] === "}") {
          out += "}";
          i++;
        }
      } else {
        skip();
      }
    }
  };
  function code(nested: boolean): void {
    let depth = 0;
    let last = "";
    let word = "";
    let adjacent = false;
    while (i < n) {
      const c = text[i] as string;
      const d = text[i + 1];
      if (c === "/" && d === "/") {
        while (i < n && text[i] !== "\n") skip();
        continue;
      }
      if (c === "/" && d === "*") {
        while (i < n && !(text[i] === "*" && text[i + 1] === "/")) skip();
        if (i < n) {
          skip();
          skip();
        }
        continue;
      }
      if (c === '"' || c === "'") {
        string(c);
        last = c;
        adjacent = false;
        continue;
      }
      if (c === "`") {
        template();
        last = c;
        adjacent = false;
        continue;
      }
      if (c === "/" && (last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last) || (isWord(last) && REGEX_AFTER_WORD.has(word)))) {
        if (regex()) {
          last = "/";
          adjacent = false;
          continue;
        }
      }
      if (nested) {
        if (c === "{") depth++;
        else if (c === "}") {
          if (depth === 0) return;
          depth--;
        }
      }
      out += c;
      i++;
      if (/\s/.test(c)) {
        adjacent = false;
        continue;
      }
      if (isWord(c)) {
        word = adjacent ? word + c : c;
        adjacent = true;
      } else {
        adjacent = false;
      }
      last = c;
    }
  }
  code(false);
  return out;
}

/** The number of tests in a file: calls of `test(` / `it(` (also `.skip`, `.only`, `.todo`) not after `.` or a word character, in code. */
export function testCount(text: string): number {
  return [...lex(text).matchAll(/(?<![.\w$])(?:test|it)(?:\.(?:skip|only|todo))?\s*\(/g)].length;
}

export interface Import {
  /** The specifier as written. */
  readonly spec: string;
  /** `import type …` and `export type …`: nothing is loaded. */
  readonly typeOnly: boolean;
  /** The text between `import` and `from` (`{ exec as run, type X }`, `* as ns`, `name`), "" for a side-effect import. */
  readonly clause: string;
}

/** Every module an `import`, `export … from`, `import(…)` or `require(…)` of the text names, in the order of the text. */
export function importsOf(text: string): Import[] {
  const code = lex(text);
  const found: Array<{ at: number; imp: Import }> = [];
  // `m[0]` ends with the opening quote, the blanked specifier (`width` spaces) and the closing quote: the specifier is read
  // from the original text at the same place.
  const specAt = (m: RegExpMatchArray, width: number): string => {
    const open = (m.index ?? 0) + (m[0] as string).length - 2 - width;
    return text.slice(open + 1, open + 1 + width);
  };
  for (const m of code.matchAll(/\b(import|export)(?!\s*[.(])(\s+type\b)?([^;"'`]*?)\s*\bfrom\s*(["'])( *)\4/g)) {
    const clause = (m[3] as string).trim();
    if (m[1] === "export" && clause === "" && m[2] === undefined) continue;
    found.push({ at: m.index ?? 0, imp: { spec: specAt(m, (m[5] as string).length), typeOnly: m[2] !== undefined, clause } });
  }
  for (const m of code.matchAll(/\bimport\s*(["'])( *)\1/g)) found.push({ at: m.index ?? 0, imp: { spec: specAt(m, (m[2] as string).length), typeOnly: false, clause: "" } });
  for (const m of code.matchAll(/\b(?:import|require)\(\s*(["'])( *)\1\s*\)/g)) {
    // The closing parenthesis and any space before it follow the quote: find the quote from the right.
    const body = m[0] as string;
    const close = body.lastIndexOf(m[1] as string);
    const open = (m.index ?? 0) + close - (m[2] as string).length - 1;
    found.push({ at: m.index ?? 0, imp: { spec: text.slice(open + 1, open + 1 + (m[2] as string).length), typeOnly: false, clause: "" } });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.imp);
}

/** The names an import clause takes by name (`{ exec as run, type X }` gives `exec`; a `type` name is no value), and whether it takes the whole namespace. */
function clauseNames(clause: string): { names: string[]; namespace: boolean } {
  const names: string[] = [];
  const inner = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
  for (const part of inner.split(",")) {
    const p = part.trim();
    if (p === "" || /^type\s/.test(p)) continue;
    names.push((p.split(/\s+as\s+/)[0] as string).trim());
  }
  return { names, namespace: /\*\s*as\s/.test(clause) };
}

// --- the graph ------------------------------------------------------------------------------------------------------

/** The file of the tree a relative specifier of `from` names; undefined for a package, a built-in module or a file out of the tree. */
function resolve(tree: Tree, from: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  return tree.has(target) ? target : undefined;
}

/** The value edges of one file: the files of the tree it loads. */
function edges(tree: Tree, file: string): string[] {
  const out: string[] = [];
  for (const imp of importsOf(tree.get(file) as string)) {
    if (imp.typeOnly) continue;
    const to = resolve(tree, file, imp.spec);
    if (to !== undefined) out.push(to);
  }
  return out;
}

/** Every file of the tree from which a value of the dispatcher is reachable, the files of the dispatcher themselves included. */
export function reachingDispatcher(tree: Tree): Set<string> {
  const back = new Map<string, string[]>();
  for (const file of tree.keys()) {
    for (const to of edges(tree, file)) {
      let from = back.get(to);
      if (from === undefined) back.set(to, (from = []));
      from.push(file);
    }
  }
  const seen = new Set<string>(DISPATCHER.filter((f) => tree.has(f)));
  const queue = [...seen];
  while (queue.length > 0) {
    for (const from of back.get(queue.pop() as string) ?? []) {
      if (!seen.has(from)) {
        seen.add(from);
        queue.push(from);
      }
    }
  }
  return seen;
}

/** Whether the file itself imports the executor's `exec`, or anything of the process module. */
export function startsProcesses(tree: Tree, file: string): boolean {
  for (const imp of importsOf(tree.get(file) as string)) {
    if (imp.typeOnly) continue;
    const to = resolve(tree, file, imp.spec) ?? path.posix.normalize(path.posix.join(path.posix.dirname(file), imp.spec));
    if (to === PROCESS) return true;
    if (to === EXECUTOR) {
      const c = clauseNames(imp.clause);
      if (c.namespace || c.names.includes("exec")) return true;
    }
  }
  return false;
}

const isTestFile = (file: string): boolean => file.startsWith("test/") && file.endsWith(".test.ts");

/**
 * The test files outside the scenarios that break a rule, by reason, with their test counts, sorted by file. `reaching` is
 * `reachingDispatcher(tree)` when the caller has it already: the walk of the whole tree is most of what this costs.
 */
export function violations(tree: Tree, reaching: ReadonlySet<string> = reachingDispatcher(tree)): Row[] {
  const rows: Row[] = [];
  for (const file of [...tree.keys()].sort()) {
    if (!isTestFile(file) || file.startsWith(SCENARIO_DIR)) continue;
    const tests = testCount(tree.get(file) as string);
    if (reaching.has(file)) rows.push({ file, tests, reason: "dispatcher" });
    if (!EXECUTOR_EXEMPT.some((e) => file === e || (e.endsWith("/") && file.startsWith(e))) && startsProcesses(tree, file)) rows.push({ file, tests, reason: "executor" });
  }
  return rows;
}

/** The files `scan` reads under `root` (next/ts): test/, tools/ and src/cli/, fixtures and node_modules left out. */
export function scanTree(root: string): Map<string, string> {
  const tree = new Map<string, string>();
  const walk = (rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && child !== "test/fixtures") walk(child);
      } else if (e.name.endsWith(".ts")) {
        tree.set(child, fs.readFileSync(path.join(root, child), "utf8"));
      }
    }
  };
  for (const d of SCAN_DIRS) walk(d);
  return tree;
}

// --- the list -------------------------------------------------------------------------------------------------------

/** The rows of a list's text: comment and blank lines skipped, CRLF tolerated. A line that is not a row is an error naming it. */
export function parseRatchet(text: string): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  text.split("\n").forEach((raw, k) => {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) return;
    const f = line.split("\t");
    const tests = Number(f[1]);
    if (f.length !== 3 || !/^[0-9]+$/.test(f[1] as string) || !Number.isSafeInteger(tests) || !REASONS.includes(f[2] as Reason) || f[0] === "") {
      throw new Error(`ratchet.tsv:${k + 1}: not "<file>\\t<tests>\\t<dispatcher|executor|slow>": ${JSON.stringify(line)}`);
    }
    const key = `${f[0]}\t${f[2]}`;
    if (seen.has(key)) throw new Error(`ratchet.tsv:${k + 1}: ${f[0]} is listed twice for ${f[2]}`);
    seen.add(key);
    rows.push({ file: toPosix(f[0] as string), tests, reason: f[2] as Reason });
  });
  return rows;
}

/** The rows as lines, sorted by file then reason. */
export function formatRows(rows: readonly Row[]): string {
  return [...rows]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason)))
    .map((r) => `${r.file}\t${r.tests}\t${r.reason}\n`)
    .join("");
}

/**
 * What the committed list must say of the tree as it stands: every violator listed under its reason, no listed violator
 * that stopped being one, every listed file there with the number of tests the list says, and no scenario in it. The
 * messages say what to do, since the person reading one is writing a test, not maintaining a list.
 */
export function layerProblems(tree: Tree, rows: readonly Row[], reaching?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const now = violations(tree, reaching);
  const listed = new Map(rows.map((r) => [`${r.file}\t${r.reason}`, r]));
  for (const v of now) {
    if (listed.has(`${v.file}\t${v.reason}`)) continue;
    const how =
      v.reason === "dispatcher"
        ? "it reaches the CLI dispatcher (src/cli/run.ts) through its imports; take what it needs from test/kit.ts and src/core/"
        : "it imports the process runner (src/core/exec.ts exec, src/core/os/process.ts); use coreCtx from test/kit.ts";
    out.push(`${v.file}: ${how}. Write the test as a test of the new kind (layer 1 or 2, convention test-layers), or, to drive the CLI itself, put it in ${SCENARIO_DIR}. The list may not grow.`);
  }
  const current = new Map(now.map((v) => [`${v.file}\t${v.reason}`, v]));
  for (const r of rows) {
    if (r.file.startsWith(SCENARIO_DIR)) {
      out.push(`${r.file}: listed, but a file in ${SCENARIO_DIR} is judged by the time budget, not by the list. Remove the line.`);
      continue;
    }
    const text = tree.get(r.file);
    if (text === undefined) {
      out.push(`${r.file}: listed (${r.reason}) but there is no such file. Remove the line (a file is rewritten to the new kind under its name, never moved while listed).`);
      continue;
    }
    if (!isTestFile(r.file)) out.push(`${r.file}: listed, but it is not a test/**/*.test.ts file.`);
    if (r.reason !== "slow" && !current.has(`${r.file}\t${r.reason}`)) {
      out.push(`${r.file}: listed as ${r.reason} and it is not any more. Remove the line: the list only shrinks.`);
      continue;
    }
    const n = testCount(text);
    if (n > r.tests) out.push(`${r.file}: ${n} tests, the list says ${r.tests}. New tests are of the new kind (test/kit.ts); put them in a new file, not in this one.`);
    else if (n < r.tests) out.push(`${r.file}: ${n} tests, the list says ${r.tests}. Lower the count to ${n}.`);
  }
  return out;
}

/**
 * What the list at `rows` may not hold after the base's list `base`: a line for a file and reason the base has no line for
 * (a new file, a new reason for an old one, a listed file moved or renamed) and a count above the base's.
 */
export function growth(rows: readonly Row[], base: readonly Row[]): string[] {
  const was = new Map(base.map((r) => [`${r.file}\t${r.reason}`, r]));
  const out: string[] = [];
  for (const r of rows) {
    const b = was.get(`${r.file}\t${r.reason}`);
    if (b === undefined) out.push(`${r.file}: a new line (${r.reason}). The list only shrinks; no file joins it, and a listed file is not renamed or moved: rewrite it to the new kind under its own name.`);
    else if (r.tests > b.tests) out.push(`${r.file}: ${r.tests} tests, the base's list says ${b.tests}. A listed file gets no new tests.`);
  }
  return out;
}

/**
 * The list as `node tools/test-layers.ts` prints it: the violators the tree has now, and the `slow` lines of `previous` for
 * files still there that are not violators (a violator keeps its own reason), with the counts as they stand.
 */
export function currentRows(tree: Tree, previous: readonly Row[]): Row[] {
  const now = violations(tree);
  const reasoned = new Set(now.map((r) => r.file));
  const slow = previous
    .filter((r) => r.reason === "slow" && tree.has(r.file) && !reasoned.has(r.file))
    .map((r) => ({ ...r, tests: testCount(tree.get(r.file) as string) }));
  return [...now, ...slow];
}

// --- the command line -----------------------------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RATCHET = "test/ratchet.tsv";

function main(argv: readonly string[]): number {
  const readList = (file: string): Row[] => (fs.existsSync(file) ? parseRatchet(fs.readFileSync(file, "utf8")) : []);
  if (argv.length === 0) {
    process.stdout.write(formatRows(currentRows(scanTree(root), readList(path.join(root, RATCHET)))));
    return 0;
  }
  if (argv.length === 2 && argv[0] === "--base") {
    let rows: Row[];
    let base: Row[];
    try {
      rows = parseRatchet(fs.readFileSync(path.join(root, RATCHET), "utf8"));
      base = parseRatchet(fs.readFileSync(argv[1] as string, "utf8"));
    } catch (e) {
      process.stderr.write(`tools/test-layers.ts: ${(e as Error).message}\n`);
      return 2;
    }
    const problems = growth(rows, base);
    for (const p of problems) process.stderr.write(`${p}\n`);
    if (problems.length > 0) process.stderr.write(`tools/test-layers.ts: ${RATCHET} grew against the base (${problems.length} problem(s)).\n`);
    return problems.length > 0 ? 1 : 0;
  }
  process.stderr.write("usage: node tools/test-layers.ts [--base <the base's ratchet.tsv>]\n");
  return 2;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
