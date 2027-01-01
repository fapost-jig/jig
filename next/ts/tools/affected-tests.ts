// The test files of this package a change reaches: what a narrowed `jig verify` runs of the TypeScript suite instead of all of
// it (tests/next-ts.t.sh, test_next_ts_checks_pass). The answer is always bounded: CI runs the whole suite on every run that
// tests at all (the `ts` job, adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own), so a path this tool cannot place
// adds nothing here and is named as left to CI. It never answers "everything".
//
//   node tools/affected-tests.ts <file of changed paths | ->
//
// The changed paths are relative to the repository root, one per line (what JIG_TEST_CHANGED_FILES holds). It prints
//
//   suite <n>                 how many test files the suite has: the first line of every answer
//   left <path>: <why>        what this selection does not cover, one line each
//   test/<file>.test.ts       the test files to run, relative to this package, one line each
//
// A question it cannot answer is an error: a message on stderr and exit 1. Whoever asks takes that, or an answer without its
// first line, for a broken selector, never for an empty selection.
//
// What a changed path reaches:
// - a source or a test file: the tests that import it, directly or through other files (`import … from`, `export … from`,
//   `import "…"`, `import("…")`), or read it by path (`path.join(packageRoot, "src", …)`, a `"src/….ts"` literal), or start it by
//   path as a process of its own (`path.join(packageRoot, "test", "writer.ts")`, `new URL("../tools/x.ts", import.meta.url)`). A
//   helper of test/ that no test is seen to reach is named as left to CI. The walk does not pass through the CLI dispatcher
//   (src/cli/run.ts, src/cli/main.ts, and the directory src/cli/ a test hands it as its entry): it imports every command, so
//   through it every source file reaches most of the suite. A test that drives Jig through the dispatcher, in process or as a
//   subprocess, is run by CI;
// - a command of src/cli/: the tests that import it; the dispatcher itself, the tests that import that very file;
// - a file of tools/: the tests that import it or start it by path;
// - a generated schema under schemas/: the tests that import its generator, tools/gen-schemas.ts;
// - anything else that is read, not imported (a page, a template, a profile, an adapter, the map, a fixture, a table,
//   package.json): the tests that build its path from the root of the repository or of this package (`readsOf`). A path read by
//   what over half of the suite goes through (a helper) says nothing about where to look, and adds nothing.
// A source, a test file, a generated schema with its generator, and a page a test reads need nothing more. Every other path is
// also named as left to CI, with or without tests found: the dispatcher, a program or the code under test reads it as well.
//
// When all this is more than half the suite, only the changed test files and the tests that import or read a changed file
// directly are run; when that is still more than half, only the changed test files and the tests that read a changed page, and
// every other path is named as left. Either way the size of what was reached is said.
//
// A test that reaches a source only through the dispatcher is not looked for, so it is not named by path: that this is a part
// of the suite is what the numbers say.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mapApply } from "../src/core/verify/map.ts";

/** The dispatcher the walk does not pass through. */
const CUT: readonly string[] = ["src/cli/run.ts", "src/cli/main.ts"];

/** A generated data directory of this package, and the file that reads it: the tests reach the data through that file's imports. */
const READERS: ReadonlyArray<readonly [string, string]> = [["schemas/", "tools/gen-schemas.ts"]];

/** A map decision that sends a path to this whole suite. */
const WHOLE: readonly string[] = ["ALL", "?", "next-ts::", "next-ts::test_next_ts_checks_pass"];

/**
 * A page of the repository: prose that a test may hold to the code. Nothing under these names runs, so the tests that read a
 * page are all it reaches (a skill is also copied by the install tests, which compare the copy with the source, not its text).
 * templates/, profiles/ and adapters/ are read by the code under test and are never one.
 */
const PAGE = /^(?:docs|schemas|skills)\/.+\.mdx?$/;

/** A shell test file of the repository: the shell profile runs it by its own filter in the same run, so it is never left. */
const OWN = /\.t\.sh$/;

export interface Affected {
  /** The test files to run, relative to the package, sorted. Never more than half of `suite`, but for the changed ones and a changed page's. */
  readonly files: readonly string[];
  /** How many test files the suite has. */
  readonly suite: number;
  /** What `files` does not cover, `<path>: <why>`: CI's. */
  readonly left: readonly string[];
}

export interface AffectedInput {
  /** This package's directory. */
  readonly pkg: string;
  /** Its path from the repository root, `next/ts`. */
  readonly pkgRel: string;
  /** The changed paths, from the repository root. */
  readonly changed: readonly string[];
  /** The text of the project's map (`.ai/verify/shell.map`); "" when there is none. */
  readonly map: string;
}

/** Every `.ts` file under `dir`, relative to `pkg`, fixtures left out. */
function tsFiles(pkg: string, dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(pkg, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && child !== "test/fixtures") walk(child);
      } else if (e.name.endsWith(".ts")) {
        out.push(child);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** `a/b/../c.ts` as `a/c.ts`; undefined when it leaves the package. */
function normal(rel: string): string | undefined {
  const n = path.posix.normalize(rel);
  return n.startsWith("../") || n === ".." ? undefined : n;
}

/** What one file depends on: the files it imports, starts or reads, and the directories it reads (a prefix ending in `/`). */
export function edgesOf(rel: string, text: string, pkgRel: string, exists: (rel: string) => boolean): { files: Set<string>; dirs: Set<string> } {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const from = path.posix.dirname(rel);
  const specs = [
    ...text.matchAll(/\b(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/g),
    ...text.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
  ];
  for (const m of specs) {
    const spec = m[1] as string;
    if (!spec.startsWith(".")) continue;
    const target = normal(path.posix.join(from, spec));
    if (target !== undefined) files.add(target);
  }
  // A file read by path from this package: `path.join(packageRoot, "src", "core", "x.ts")` (or `…, "..", "src", …`), the
  // literals after "src" are the path. A "src" under a directory of the test's own (`path.join(tmp, "src")`) is not this one.
  for (const m of text.matchAll(/(?:packageRoot|["']\.\.["'])\s*,\s*["']src["']((?:\s*,\s*["'][^"'\n]+["'])*)/g)) {
    const parts = [...(m[1] as string).matchAll(/["']([^"'\n]+)["']/g)].map((p) => p[1] as string);
    const target = normal(["src", ...parts].join("/"));
    if (target === undefined) continue;
    if (target.endsWith(".ts")) files.add(target);
    // The directory the dispatcher loads its commands from (`entryDir`) is the dispatcher itself, which the walk does not pass.
    else if (!`${target}/`.startsWith("src/cli/")) dirs.add(`${target}/`);
  }
  // A literal that names a source file that exists: `"src/core/context/required.ts"`.
  for (const m of text.matchAll(/["'`](src\/[^"'`\s]+\.ts)["'`]/g)) {
    const target = normal(m[1] as string);
    if (target !== undefined && exists(target)) files.add(target);
  }
  // A module named by a URL beside this one: `new URL("../tools/stuck.ts", import.meta.url)`.
  for (const m of text.matchAll(/\bnew URL\(\s*["'](\.[^"'\s]*\.ts)["']\s*,\s*import\.meta\.url\s*\)/g)) {
    const target = normal(path.posix.join(from, m[1] as string));
    if (target !== undefined && exists(target)) files.add(target);
  }
  // A module whose path is written out from a root or from the file's own directory, as a helper started as a process of its own
  // is: `path.join(packageRoot, "test", "writer.ts")`. A directory says nothing about which of its files is started, so it is
  // no edge here. The sources build paths of the project they are run in, never of this package.
  if (!rel.startsWith("src/")) {
    for (const read of readsOf(rel, text, pkgRel)) {
      const target = read.startsWith(`${pkgRel}/`) ? read.slice(pkgRel.length + 1) : "";
      if (exists(target)) files.add(target);
    }
  }
  return { files, dirs };
}

/** Whether a read of `read` (a path, or a directory with a `/` at its end) reads `p`. */
const covers = (read: string, p: string): boolean => (read.endsWith("/") ? p.startsWith(read) : p === read || p.startsWith(`${read}/`));

/**
 * What the file `rel` of this package reads by a path written in it, relative to the repository's root:
 * `path.join(repoRoot, "docs", "x.mdx")`, the same from `packageRoot` and from the file's own directory
 * (`import.meta.dirname`), a function given nothing but the path (`read("docs", "x.mdx")`) and `${repoRoot}/docs/x.mdx`. A path
 * that goes on with a variable (`path.join(repoRoot, "profiles", name)`) is the directory before it, with a `/` at its end.
 * A path among other arguments, one word alone, a path given to a method or under another root is a name or a file of the
 * test's own.
 */
export function readsOf(rel: string, text: string, pkgRel: string): Set<string> {
  const out = new Set<string>();
  const add = (base: string, literals: string, more: boolean): void => {
    const parts = [...literals.matchAll(/["']([^"'\n]+)["']/g)].map((p) => p[1] as string);
    const target = path.posix.normalize([base, ...parts].join("/"));
    // The root itself, or a path out of the repository, says nothing about what is read.
    if (target === "." || target === "./" || target.startsWith("..") || target === pkgRel) return;
    out.add(more && !target.endsWith("/") ? `${target}/` : target);
  };
  const literals = /((?:["'][^"'\n]+["']\s*,\s*)*["'][^"'\n]+["'])\s*(,?)\s*(\)?)/y;
  for (const m of text.matchAll(/\b(repoRoot|packageRoot|import\.meta\.dirname)\s*,\s*|\(\s*(?=["'])/g)) {
    // A call of a method, or no call at all.
    if (m[1] === undefined && !/(?:^|[^.\w])\w+$/.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
    literals.lastIndex = m.index + m[0].length;
    const l = literals.exec(text);
    if (l === null) continue;
    const more = l[3] === "";
    // A function with other arguments after the literals was given a name, not a path; a join goes on with a variable.
    if (more && (m[1] === undefined || l[2] === "")) continue;
    // One word given to a function (`mkdir("tests")`) is a name, and so is a text with a blank in it.
    if (m[1] === undefined && (!/[/,]/.test(l[1] as string) || /["'][^"',]*\s[^"',]*["']/.test(l[1] as string))) continue;
    add(m[1] === undefined || m[1] === "repoRoot" ? "." : m[1] === "packageRoot" ? pkgRel : `${pkgRel}/${path.posix.dirname(rel)}`, l[1] as string, more);
  }
  for (const m of text.matchAll(/\$\{(repoRoot|packageRoot)\}\/([^`"'\s$]+)(\$?)/g)) {
    const whole = m[3] === "" ? (m[2] as string) : (m[2] as string).replace(/[^/]*$/, "");
    if (whole !== "") add(m[1] === "repoRoot" ? "." : pkgRel, `"${whole}"`, false);
  }
  return out;
}

const isTest = (f: string): boolean => f.startsWith("test/") && f.endsWith(".test.ts");

/** The test files `input.changed` reaches, and what is left to CI. */
export function affectedTests(input: AffectedInput): Affected {
  const { pkg, pkgRel } = input;
  const prefix = `${pkgRel}/`;
  // tools/ is in the graph for its edges only: a test that imports a tool which imports a source file is reached through it.
  const known = new Set([...tsFiles(pkg, "src"), ...tsFiles(pkg, "test"), ...tsFiles(pkg, "tools")]);
  const suite = [...known].filter(isTest).length;
  const left: string[] = [];

  // Every changed path is either a file of the graph (`start`) or data something reads (`data`), or not this suite's at all.
  const start: string[] = [];
  // Of the changed paths, those that are not a test file themselves and have tests of their own to run.
  const placed: string[] = [];
  const data: string[] = [];
  const outside: string[] = [];
  for (const p of input.changed) {
    if (p === "") continue;
    const rel = p.startsWith(prefix) ? p.slice(prefix.length) : undefined;
    const reader = rel === undefined ? undefined : READERS.find(([dir]) => rel.startsWith(dir))?.[1];
    if (rel === undefined) {
      outside.push(p);
    } else if (reader !== undefined) {
      if (known.has(reader)) {
        start.push(reader);
        placed.push(p);
      } else left.push(`${p}: its generator ${reader} is not there`);
    } else if (/^(?:src|test|tools)\/.*\.ts$/.test(rel) && !rel.startsWith("test/fixtures/")) {
      start.push(rel);
      if (!isTest(rel)) placed.push(p);
      if (rel.startsWith("src/cli/")) left.push(`${p}: the tests that drive it through the dispatcher`);
      else if (rel.startsWith("tools/")) left.push(`${p}: a program the checks and CI run`);
    } else {
      data.push(p);
    }
  }
  if (outside.length > 0) {
    for (const line of mapApply(input.map, outside)) {
      const [p, decision = "?"] = line.split("\t");
      if (decision.split(" ").some((d) => WHOLE.includes(d))) data.push(p as string);
    }
  }
  if (start.length === 0 && data.length === 0) return { files: [], suite, left };

  const exists = (rel: string): boolean => known.has(rel);
  const rev = new Map<string, Set<string>>();
  const dirReaders: Array<readonly [string, string]> = [];
  const dataReaders = new Map<string, string[]>(data.map((p) => [p, []]));
  for (const f of known) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(pkg, f), "utf8");
    } catch {
      continue;
    }
    const e = edgesOf(f, text, pkgRel, exists);
    for (const t of e.files) {
      let s = rev.get(t);
      if (s === undefined) rev.set(t, (s = new Set()));
      s.add(f);
    }
    for (const d of e.dirs) dirReaders.push([d, f]);
    // The sources read the project they are run in, never this repository: a path in them is no read of it.
    if (data.length === 0 || f.startsWith("src/")) continue;
    const reads = [...readsOf(f, text, pkgRel)];
    for (const [p, by] of dataReaders) if (reads.some((r) => covers(r, p))) by.push(f);
  }

  /** The files that import `x`, or read it or its directory by path. */
  const importers = (x: string): Set<string> => {
    const next = new Set(rev.get(x) ?? []);
    for (const [d, f] of dirReaders) if (x.startsWith(d)) next.add(f);
    return next;
  };
  /** Of `files`, the tests there are. A test file that is gone (deleted, or renamed away) is not run. */
  const tests = (files: Iterable<string>): string[] => [...files].filter((f) => known.has(f) && isTest(f));
  /** The test files `from` reaches, itself included; of a changed dispatcher, the tests that import it. */
  const reached = (from: readonly string[]): string[] => {
    const seen = new Set<string>(from);
    const queue = [...from];
    while (queue.length > 0) {
      const x = queue.pop() as string;
      if (CUT.includes(x)) {
        if (from.includes(x)) for (const y of tests(importers(x))) seen.add(y);
        continue;
      }
      for (const y of importers(x)) {
        if (seen.has(y)) continue;
        seen.add(y);
        queue.push(y);
      }
    }
    return tests(seen);
  };
  const tooMany = (n: number): boolean => n * 2 > suite;

  // A helper nothing is seen to import or start: how a test reaches it is not told by the graph, so it is never silently nothing.
  for (const x of new Set(start)) {
    if (!x.startsWith("test/") || isTest(x) || !known.has(x) || reached([x]).length > 0) continue;
    left.push(`${prefix}${x}: no test is seen to import or start it`);
    placed.splice(placed.indexOf(`${prefix}${x}`), 1);
  }

  const found = new Set(reached(start));
  const direct = new Set(tests([...start, ...start.flatMap((x) => [...importers(x)])]));
  const least = new Set(tests(start));
  for (const [p, by] of dataReaders) {
    const got = reached(by);
    if (got.length === 0) {
      if (!OWN.test(p)) left.push(`${p}: no test is seen to read it`);
    } else if (tooMany(got.length)) {
      left.push(`${p}: read through a helper of ${got.length} of ${suite} test files`);
    } else {
      for (const f of got) found.add(f);
      for (const f of tests(by)) direct.add(f);
      if (PAGE.test(p)) {
        // A page only a helper reads has no test of its own to keep when the selection is cut to the least.
        const own = tests(by);
        if (own.length === 0) placed.push(p);
        for (const f of own) least.add(f);
      } else {
        placed.push(p);
        if (!OWN.test(p)) left.push(`${p}: read by more than the tests found here`);
      }
    }
  }
  if (!tooMany(found.size)) return { files: [...found].sort(), suite, left };
  const over = `${found.size} of ${suite} test files are reached, more than half`;
  if (!tooMany(direct.size)) return { files: [...direct].sort(), suite, left: [...left, `${over}: only the changed test files and the tests that import a changed file directly run here`] };
  // Nothing runs for these any more, so whatever was said of them above gives way to that.
  const said = left.filter((l) => !placed.some((p) => l.startsWith(`${p}: `)));
  const none = placed.map((p) => `${p}: none of the tests it reaches is run for it`);
  return { files: [...least].sort(), suite, left: [...said, ...none, `${over}: only the changed test files and the tests of a changed page run here`] };
}

function main(argv: readonly string[]): void {
  const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repo = path.resolve(here, "../..");
  const src = argv[0];
  if (src === undefined) throw new Error("usage: node tools/affected-tests.ts <file of changed paths | ->");
  const list = fs.readFileSync(src === "-" ? 0 : src, "utf8");
  let map = "";
  try {
    map = fs.readFileSync(path.join(repo, ".ai/verify/shell.map"), "utf8");
  } catch {
    // no map: a path outside the package is decided by no line, so it is read or left like any other
  }
  const a = affectedTests({ pkg: here, pkgRel: path.relative(repo, here).split(path.sep).join("/"), changed: list.split(/\r?\n/), map });
  // An empty suite is a broken graph (a moved directory), never a change that reaches no test.
  if (a.suite === 0) throw new Error(`no test file under ${here}/test`);
  process.stdout.write([`suite ${a.suite}`, ...a.left.map((l) => `left ${l}`), ...a.files].map((l) => `${l}\n`).join(""));
}

/** Whether this module is the one node was started with: compared by real path, since node resolves a link in it and argv keeps it. */
function isMain(): boolean {
  const started = process.argv[1];
  if (started === undefined) return false;
  try {
    return fs.realpathSync(started) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`affected-tests: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
}
