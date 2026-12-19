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
// Linux of three green runs of main), so that the time budget (tools/budget.ts), which judges a file not in the list when a
// pull request writes it, finds files of the new kind only.
//
// The scanner is this file's own (it does not reuse test/architecture.test.ts's, which holds the OS boundary of src/ and
// is listed in the OS-layer path lists of CI): `lex` blanks comments, strings and regular expressions so that a call or an
// import is found only where there is one.
//
// The list's lines are `<file relative to next/ts>\t<tests>\t<reason>`; `#` starts a comment line; CRLF is tolerated.
//
// A scenario file (under test/scenario/) is one command's and holds at most SCENARIO_LIMIT tests: a file over it is a
// violator of the computed reason `scenarios`, listed like the others, and the time budget still judges it (`budgetExempt`
// leaves its line out). The count of a file sees the tests a loop generates: a `test(`/`it(` call in the body of a
// `for … of` or of a `.forEach(`/`.map(`/`.flatMap(` over an array literal, or over a top-level `const` of the same file
// that is one, counts once for each element, and nested loops multiply. A loop whose iterations cannot be counted (a
// spread in the literal, `Object.entries(…)`, `for (;;)`, `while`, a name that is no such constant) counts its call once and,
// in a listed file or a scenario, is refused (`uncountedLoops`). The list carries its format's version in a `# version: N`
// comment (`RATCHET_VERSION`); the version changes when the count or the reasons change meaning, and `--base` against a
// base of an older version compares only the lines its version knew, never the counts, since the same file would count
// differently and read as growth.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Reason = "dispatcher" | "executor" | "slow" | "scenarios";
export const REASONS: readonly Reason[] = ["dispatcher", "executor", "slow", "scenarios"];

/** The version of the list's format: 2 counts the tests a loop generates and knows the reason `scenarios`. A list without a version line is 1. */
export const RATCHET_VERSION = 2;

/** The version of the list that introduced each reason: a base of an older version has no line of it, and its lines do not make this one's new. */
const REASON_SINCE: Readonly<Record<Reason, number>> = { dispatcher: 1, executor: 1, slow: 1, scenarios: 2 };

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

/** The most tests a scenario file holds: one command's file, the dispatcher's own words in one test of it. */
export const SCENARIO_LIMIT = 2;

/** The directories of next/ts the scan reads: a test's imports are followed through them and no further. */
const SCAN_DIRS: readonly string[] = ["test", "tools", "src/cli"];

/** A path of this machine as the list and the tree spell it. */
export const toPosix = (p: string): string => p.replaceAll("\\", "/");

// --- the scanner ----------------------------------------------------------------------------------------------------

/** `/[\w$]/` (ASCII, as `\w` is without the u flag), by the character's code: the scan asks it of every character of the tree. */
const isWord = (c: string): boolean => {
  const k = c.charCodeAt(0);
  return (k >= 48 && k <= 57) || (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || k === 95 || k === 36;
};
/** `/\s/`, with the ASCII spaces decided by the character's code and the rest left to the expression. */
const isSpace = (c: string): boolean => {
  const k = c.charCodeAt(0);
  return k === 32 || (k >= 9 && k <= 13) || (k > 127 && /\s/.test(c));
};
/** The characters at which the scan of code looks closer: a comment, a string, a template or a regular expression may start there, or a brace may close a template's expression. */
const SPECIAL = new Set(["/", '"', "'", "`", "{", "}"]);
const PLAIN_END = /[/"'`{}]/g;
/** Where the inside of a string or a template stops being plain text that the scan blanks. */
const STRING_STOP_DOUBLE = /[\\"\n]/g;
const STRING_STOP_SINGLE = /[\\'\n]/g;
const TEMPLATE_STOP = /[\\`$]/g;
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/**
 * `text` with the same length and the same lines, where every comment, the inside of every string and template (its `${…}`
 * expressions are code and stay) and the body of every regular expression literal is blanked to spaces. What is left is
 * the code, and the quotes around the blanked strings, so that a specifier can be read back from the original at the
 * offset a match found it at.
 */
export function lex(text: string): string {
  const hit = lexed.get(text);
  if (hit !== undefined) return hit;
  const out = lexOnce(text);
  lexed.set(text, out);
  return out;
}

/** What `lex` answered for each text this process read: a check of the tree reads every file several times. */
const lexed = new Map<string, string>();

function lexOnce(text: string): string {
  const n = text.length;
  let i = 0;
  // What the scan blanks, as ranges [from, to) in order, the touching ones joined: the text is copied once at the end, a
  // character at a time costing too much on a tree.
  const blanked: number[] = [];
  const skipTo = (end: number): void => {
    if (end <= i) return;
    if (blanked.length > 0 && blanked[blanked.length - 1] === i) blanked[blanked.length - 1] = end;
    else blanked.push(i, end);
    i = end;
  };
  const skip = (): void => skipTo(i + 1);
  const string = (q: string): void => {
    i++;
    const stop = q === '"' ? STRING_STOP_DOUBLE : STRING_STOP_SINGLE;
    while (i < n) {
      stop.lastIndex = i;
      skipTo(stop.exec(text)?.index ?? n);
      if (i >= n) return;
      const c = text[i] as string;
      if (c === "\\") {
        skip();
        if (i < n) skip();
      } else if (c === q) {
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
    i++;
    while (i < j) skip();
    i++;
    return true;
  };
  const template = (): void => {
    i++;
    while (i < n) {
      TEMPLATE_STOP.lastIndex = i;
      skipTo(TEMPLATE_STOP.exec(text)?.index ?? n);
      if (i >= n) return;
      const c = text[i] as string;
      if (c === "\\") {
        skip();
        if (i < n) skip();
      } else if (c === "`") {
        i++;
        return;
      } else if (c === "$" && text[i + 1] === "{") {
        i += 2;
        code(true);
        if (text[i] === "}") {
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
    // The last word read, as a range of the text: built a character at a time it cost a string per character.
    let wordFrom = 0;
    let wordTo = 0;
    let adjacent = false;
    while (i < n) {
      const c = text[i] as string;
      const d = text[i + 1];
      if (c === "/" && d === "/") {
        const end = text.indexOf("\n", i);
        skipTo(end < 0 ? n : end);
        continue;
      }
      if (c === "/" && d === "*") {
        const end = text.indexOf("*/", i + 1);
        skipTo(end < 0 ? n : end + 2);
        continue;
      }
      if (!SPECIAL.has(c)) {
        // A run of plain code up to the next character that can start or end something: read as a whole, keeping what
        // the loop below would have kept of it (the last character that is not a space, the last word, whether a word goes on).
        PLAIN_END.lastIndex = i;
        const end = PLAIN_END.exec(text)?.index ?? n;
        let k = end - 1;
        while (k >= i && isSpace(text[k] as string)) k--;
        if (k >= i) {
          last = text[k] as string;
          let w = k;
          while (w >= i && !isWord(text[w] as string)) w--;
          if (w >= i) {
            let from = w;
            while (from > i && isWord(text[from - 1] as string)) from--;
            if (!(from === i && adjacent)) wordFrom = from;
            wordTo = w + 1;
          }
        }
        adjacent = isWord(text[end - 1] as string);
        i = end;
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
      if (c === "/" && (last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last) || (isWord(last) && REGEX_AFTER_WORD.has(text.slice(wordFrom, wordTo))))) {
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
      i++;
      if (isSpace(c)) {
        adjacent = false;
        continue;
      }
      if (isWord(c)) {
        if (!adjacent) wordFrom = i - 1;
        wordTo = i;
        adjacent = true;
      } else {
        adjacent = false;
      }
      last = c;
    }
  }
  code(false);
  const parts: string[] = [];
  let kept = 0;
  for (let k = 0; k < blanked.length; k += 2) {
    const from = blanked[k] as number;
    const to = blanked[k + 1] as number;
    parts.push(text.slice(kept, from), text.slice(from, to).replace(/[^\r\n]/g, " "));
    kept = to;
  }
  parts.push(text.slice(kept));
  return parts.join("");
}

const TEST_CALL = /(?<![.\w$])(?:test|it)(?:\.(?:skip|only|todo))?\s*\(/g;

/** One call of `test(` / `it(` in code: where, how many times its loops run it, and whether every loop around it could be counted. */
interface Site {
  readonly at: number;
  readonly times: number;
  readonly counted: boolean;
}

/** A loop of the code: the range of its body and how many times it runs, undefined when that cannot be told from the text. */
interface Loop {
  readonly from: number;
  readonly to: number;
  readonly times: number | undefined;
}

/** The number of top-level elements of an array literal's inside, undefined when one is a spread. */
function elements(inner: string): number | undefined {
  let depth = 0;
  let n = 0;
  let part = "";
  const end = (): boolean => {
    const p = part.trim();
    part = "";
    if (p === "") return true;
    if (p.startsWith("...")) return false;
    n++;
    return true;
  };
  for (const c of inner) {
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (c === "," && depth === 0) {
      if (!end()) return undefined;
    } else {
      part += c;
    }
  }
  return end() ? n : undefined;
}

/** Positions of the code paired with others (an opening bracket with its closing one): a typed array, as a map of every bracket of the tree cost too much. */
class Pairs {
  private readonly to: Int32Array;
  constructor(n: number) {
    this.to = new Int32Array(n).fill(-1);
  }
  set(from: number, to: number): void {
    this.to[from] = to;
  }
  get(from: number): number | undefined {
    const t = this.to[from];
    return t === undefined || t < 0 ? undefined : t;
  }
}

const BRACKET = /[()[\]{}]/g;

/** What `sitesOf` answered for each lexed text this process read. */
const sited = new Map<string, Site[]>();

/** The sites of the test calls of lexed code, each with the product of the runs of the loops around it. */
function sitesOf(code: string): Site[] {
  const hit = sited.get(code);
  if (hit !== undefined) return hit;
  const out = sitesOnce(code);
  sited.set(code, out);
  return out;
}

function sitesOnce(code: string): Site[] {
  const at = [...code.matchAll(TEST_CALL)].map((m) => m.index ?? 0);
  if (at.length === 0) return [];
  // The brackets in pairs, and the outermost pairs (a name declared outside every pair is declared at the top level).
  const closeOf = new Pairs(code.length);
  const openOf = new Pairs(code.length);
  const outer: Array<[number, number]> = [];
  const stack: number[] = [];
  for (const m of code.matchAll(BRACKET)) {
    const i = m.index ?? 0;
    const c = m[0];
    if (c === "(" || c === "[" || c === "{") stack.push(i);
    else if (c === ")" || c === "]" || c === "}") {
      const o = stack.pop();
      if (o === undefined) continue;
      closeOf.set(o, i);
      openOf.set(i, o);
      if (stack.length === 0) outer.push([o, i]);
    }
  }
  const topLevel = (p: number): boolean => {
    let lo = 0;
    let hi = outer.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b] = outer[mid] as [number, number];
      if (p < a) hi = mid - 1;
      else if (p > b) lo = mid + 1;
      else return false;
    }
    return true;
  };
  // The constants of the top level that are an array literal, with their number of elements (undefined: a spread in it).
  const consts = new Map<string, number | undefined>();
  for (const m of code.matchAll(/(?<![.\w$])const\s+([A-Za-z_$][\w$]*)/g)) {
    if (!topLevel(m.index ?? 0)) continue;
    let p = (m.index ?? 0) + m[0].length;
    while (isSpace(code[p] ?? "")) p++;
    if (code[p] === ":") {
      let depth = 0;
      for (p++; p < code.length; p++) {
        const c = code[p] as string;
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") depth--;
        else if (c === "=" && depth === 0 && code[p + 1] !== ">" && !"=!<>".includes(code[p - 1] as string)) break;
      }
    }
    if (code[p] !== "=") continue;
    p++;
    while (isSpace(code[p] ?? "")) p++;
    const close = code[p] === "[" ? closeOf.get(p) : undefined;
    if (close === undefined || !/^\s*(?:as\s+const\s*)?(?:;|\n|$)/.test(code.slice(close + 1, close + 40))) continue;
    consts.set(m[1] as string, elements(code.slice(p + 1, close)));
  }
  /** The runs of what a loop goes over, written as the text of an expression: an array literal, or the name of one of `consts`. */
  const runs = (expr: string): number | undefined => {
    let e = expr.trim().replace(/\s+as\s+const$/, "").trim();
    while (e.startsWith("(") && e.endsWith(")")) e = e.slice(1, -1).trim().replace(/\s+as\s+const$/, "").trim();
    if (e.startsWith("[")) {
      // The whole of it is one literal, not `[…].filter(…)` or `[…][0]`.
      let depth = 0;
      for (let i = 0; i < e.length; i++) {
        const c = e[i] as string;
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") depth--;
        if (depth === 0) return i === e.length - 1 ? elements(e.slice(1, -1)) : undefined;
      }
      return undefined;
    }
    return /^[A-Za-z_$][\w$]*$/.test(e) ? consts.get(e) : undefined;
  };
  /** The end of a body that starts at `p`: its closing brace, or the end of the statement a brace-less body is. */
  const bodyEnd = (p: number): number => {
    if (code[p] === "{") return closeOf.get(p) ?? code.length;
    let depth = 0;
    for (; p < code.length; p++) {
      const c = code[p] as string;
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return p;
        depth--;
      } else if (c === ";" && depth === 0) return p;
    }
    return code.length;
  };
  const loops: Loop[] = [];
  for (const m of code.matchAll(/(?<![.\w$])for\s*(?:await\s*)?\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = closeOf.get(open);
    if (close === undefined) continue;
    const header = code.slice(open + 1, close);
    const over = header.includes(";") ? null : /^\s*(?:const|let|var)\s+[\s\S]*?\s+of\s+([\s\S]*)$/.exec(header);
    let p = close + 1;
    while (isSpace(code[p] ?? "")) p++;
    loops.push({ from: p, to: bodyEnd(p), times: over === null ? undefined : runs(over[1] as string) });
  }
  for (const m of code.matchAll(/(?<![.\w$])while\s*\(/g)) {
    const close = closeOf.get((m.index ?? 0) + m[0].length - 1);
    if (close === undefined) continue;
    let p = close + 1;
    while (isSpace(code[p] ?? "")) p++;
    loops.push({ from: p, to: bodyEnd(p), times: undefined });
  }
  for (const m of code.matchAll(/\.\s*(?:forEach|map|flatMap)\s*\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = closeOf.get(open);
    if (close === undefined) continue;
    // What the method is called on: a literal in brackets or parentheses, or a name.
    let j = (m.index ?? 0) - 1;
    while (j >= 0 && isSpace(code[j] as string)) j--;
    let times: number | undefined;
    const last = code[j] as string | undefined;
    if (last === "]" || last === ")") {
      const o = openOf.get(j);
      let k = (o ?? 0) - 1;
      while (k >= 0 && isSpace(code[k] as string)) k--;
      const before = code[k] ?? "";
      // A call or an index before the bracket (`f(…)`, `a[0]`) makes it no literal.
      if (o !== undefined && !(isWord(before) || before === ")" || before === "]")) times = runs(code.slice(o, j + 1));
    } else if (last !== undefined && isWord(last)) {
      let k = j;
      while (k >= 0 && isWord(code[k] as string)) k--;
      let q = k;
      while (q >= 0 && isSpace(code[q] as string)) q--;
      if (code[q] !== ".") times = runs(code.slice(k + 1, j + 1));
    }
    loops.push({ from: open, to: close, times });
  }
  return at.map((i) => {
    let times = 1;
    let counted = true;
    for (const l of loops) {
      if (i < l.from || i >= l.to) continue;
      if (l.times === undefined) counted = false;
      else times *= l.times;
    }
    return { at: i, times: counted ? times : 1, counted };
  });
}

/**
 * The number of tests in a file: calls of `test(` / `it(` (also `.skip`, `.only`, `.todo`) not after `.` or a word
 * character, in code. A call in the body of a loop over an array literal, or over a top-level constant of the file that is
 * one, counts once for each element; loops inside each other multiply; a loop that cannot be counted counts its call once.
 */
export function testCount(text: string): number {
  let n = 0;
  for (const s of sitesOf(lex(text))) n += s.times;
  return n;
}

/** The lines (from 1) of the test calls that a loop of uncountable runs surrounds: `testCount` counts each once. */
export function uncountedLoops(text: string): number[] {
  const code = lex(text);
  return sitesOf(code)
    .filter((s) => !s.counted)
    .map((s) => code.slice(0, s.at).split("\n").length);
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
 * The test files that break a rule, by reason, with their test counts, sorted by file: outside the scenarios a file that
 * reaches the dispatcher or starts processes, in them a file of more than SCENARIO_LIMIT tests. `reaching` is
 * `reachingDispatcher(tree)` when the caller has it already: the walk of the whole tree is most of what this costs.
 */
export function violations(tree: Tree, reaching: ReadonlySet<string> = reachingDispatcher(tree)): Row[] {
  const rows: Row[] = [];
  for (const file of [...tree.keys()].sort()) {
    if (!isTestFile(file)) continue;
    const tests = testCount(tree.get(file) as string);
    if (file.startsWith(SCENARIO_DIR)) {
      if (tests > SCENARIO_LIMIT) rows.push({ file, tests, reason: "scenarios" });
      continue;
    }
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
      throw new Error(`ratchet.tsv:${k + 1}: not "<file>\\t<tests>\\t<dispatcher|executor|slow|scenarios>": ${JSON.stringify(line)}`);
    }
    const key = `${f[0]}\t${f[2]}`;
    if (seen.has(key)) throw new Error(`ratchet.tsv:${k + 1}: ${f[0]} is listed twice for ${f[2]}`);
    seen.add(key);
    rows.push({ file: toPosix(f[0] as string), tests, reason: f[2] as Reason });
  });
  return rows;
}

/** The version a list's text says it has: the number of its `# version: N` comment line, 1 when it has none. */
export function ratchetVersion(text: string): number {
  const m = /^#[ \t]*version:[ \t]*([0-9]+)[ \t]*\r?$/m.exec(text);
  return m === null ? 1 : Number(m[1]);
}

/** The files the time budget does not judge: those of the list, a scenario that is over its limit excepted (the list holds it, the budget still judges it). */
export function budgetExempt(rows: readonly Row[]): Set<string> {
  return new Set(rows.filter((r) => r.reason !== "scenarios").map((r) => r.file));
}

/** What the committed list's text may not lack: the current version of the format, so that the line cannot be dropped to weaken the comparison with the base. */
export function versionProblems(text: string): string[] {
  const v = ratchetVersion(text);
  return v === RATCHET_VERSION ? [] : [`ratchet.tsv: version ${v}, the tools read version ${RATCHET_VERSION}. Put the line "# version: ${RATCHET_VERSION}" back above the rows (node tools/test-layers.ts prints it).`];
}

/** The rows as lines, sorted by file then reason. */
export function formatRows(rows: readonly Row[]): string {
  return [...rows]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason)))
    .map((r) => `${r.file}\t${r.tests}\t${r.reason}\n`)
    .join("");
}

/** The list as `node tools/test-layers.ts` prints it: its version line, then the rows. */
export function formatList(rows: readonly Row[]): string {
  return `# version: ${RATCHET_VERSION}\n${formatRows(rows)}`;
}

/**
 * What the committed list must say of the tree as it stands: every violator listed under its reason, no listed violator
 * that stopped being one, every listed file there with the number of tests the list says, no scenario in it but under
 * `scenarios`, and no loop of uncountable runs around a test in a listed file or a scenario. The messages say what to do,
 * since the person reading one is writing a test, not maintaining a list.
 */
export function layerProblems(tree: Tree, rows: readonly Row[], reaching?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const now = violations(tree, reaching);
  const listed = new Map(rows.map((r) => [`${r.file}\t${r.reason}`, r]));
  for (const v of now) {
    if (listed.has(`${v.file}\t${v.reason}`)) continue;
    if (v.reason === "scenarios") {
      out.push(`${v.file}: ${v.tests} tests, and a scenario file is one command's and holds at most ${SCENARIO_LIMIT}: the dispatcher's own words (usage, an unknown subcommand) go in one test. Move what the core decides down to layer 1 or 2 (test/kit.ts). The list may not grow.`);
      continue;
    }
    const how =
      v.reason === "dispatcher"
        ? "it reaches the CLI dispatcher (src/cli/run.ts) through its imports; take what it needs from test/kit.ts and src/core/"
        : "it imports the process runner (src/core/exec.ts exec, src/core/os/process.ts); use coreCtx from test/kit.ts";
    out.push(`${v.file}: ${how}. Write the test as a test of the new kind (layer 1 or 2, convention test-layers), or, to drive the CLI itself, put it in ${SCENARIO_DIR}. The list may not grow.`);
  }
  const current = new Map(now.map((v) => [`${v.file}\t${v.reason}`, v]));
  for (const r of rows) {
    if (r.file.startsWith(SCENARIO_DIR) && r.reason !== "scenarios") {
      out.push(`${r.file}: listed as ${r.reason}, but a file in ${SCENARIO_DIR} is judged by the time budget, not by the list; only the reason scenarios (over ${SCENARIO_LIMIT} tests) lists one. Remove the line.`);
      continue;
    }
    if (r.reason === "scenarios" && !r.file.startsWith(SCENARIO_DIR)) {
      out.push(`${r.file}: listed as scenarios, but it is not in ${SCENARIO_DIR}. Remove the line.`);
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
  const watched = new Set([...rows.map((r) => r.file), ...[...tree.keys()].filter((f) => isTestFile(f) && f.startsWith(SCENARIO_DIR))]);
  for (const file of [...watched].sort()) {
    const text = tree.get(file);
    if (text === undefined || !isTestFile(file)) continue;
    const lines = uncountedLoops(text);
    if (lines.length > 0) {
      out.push(`${file}: a loop around a test (line ${lines.join(", ")}) runs a number of times the check cannot count, so a row added to it would be a test it does not see. Write the table as an array literal in this file (or a top-level const of one, with no spread), or put the new tests of the new kind in a new file.`);
    }
  }
  return out;
}

/**
 * What the list at `rows` may not hold after the base's list `base`: a line for a file and reason the base has no line for
 * (a new file, a new reason for an old one, a listed file moved or renamed) and a count above the base's. A base of an
 * older version (`baseVersion`) counted differently and knew fewer reasons: only the lines of reasons it knew are compared,
 * for a new line and not for the count, and a line of a reason introduced later is not new against it.
 */
export function growth(rows: readonly Row[], base: readonly Row[], baseVersion: number = RATCHET_VERSION): string[] {
  const was = new Map(base.map((r) => [`${r.file}\t${r.reason}`, r]));
  const older = baseVersion < RATCHET_VERSION;
  const out: string[] = [];
  for (const r of rows) {
    if (older && REASON_SINCE[r.reason] > baseVersion) continue;
    const b = was.get(`${r.file}\t${r.reason}`);
    if (b === undefined) out.push(`${r.file}: a new line (${r.reason}). The list only shrinks; no file joins it, and a listed file is not renamed or moved: rewrite it to the new kind under its own name.`);
    else if (!older && r.tests > b.tests) out.push(`${r.file}: ${r.tests} tests, the base's list says ${b.tests}. A listed file gets no new tests.`);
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
    process.stdout.write(formatList(currentRows(scanTree(root), readList(path.join(root, RATCHET)))));
    return 0;
  }
  if (argv.length === 2 && argv[0] === "--base") {
    let rows: Row[];
    let base: Row[];
    let baseVersion: number;
    try {
      rows = parseRatchet(fs.readFileSync(path.join(root, RATCHET), "utf8"));
      const baseText = fs.readFileSync(argv[1] as string, "utf8");
      base = parseRatchet(baseText);
      baseVersion = ratchetVersion(baseText);
    } catch (e) {
      process.stderr.write(`tools/test-layers.ts: ${(e as Error).message}\n`);
      return 2;
    }
    const problems = growth(rows, base, baseVersion);
    for (const p of problems) process.stderr.write(`${p}\n`);
    if (problems.length > 0) process.stderr.write(`tools/test-layers.ts: ${RATCHET} grew against the base (${problems.length} problem(s)).\n`);
    return problems.length > 0 ? 1 : 0;
  }
  process.stderr.write("usage: node tools/test-layers.ts [--base <the base's ratchet.tsv>]\n");
  return 2;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
