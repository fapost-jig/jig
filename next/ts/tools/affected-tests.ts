// The test files of this package a change reaches: what a narrowed `jig verify` runs of the TypeScript suite instead of all of
// it (tests/next-ts.t.sh, test_next_ts_checks_pass). CI runs the whole suite on every run that tests at all (the `ts` job,
// adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own); this only keeps a task's local run to the files it can break.
//
//   node tools/affected-tests.ts <file of changed paths | ->
//
// The changed paths are relative to the repository root, one per line (what JIG_TEST_CHANGED_FILES holds). It prints `ALL`
// and why on the next line, `NONE` when no test file is reached, or the test files to run, relative to this package, one per
// line. It never fails: a question it cannot answer is `ALL`, and a reader takes no answer at all for `ALL` too.
//
// A test reaches a source file when it imports it, directly or through other files (`import … from`, `export … from`,
// `import "…"`, `import("…")`), or reads it by path (`path.join(packageRoot, "src", …)`, a `"src/….ts"` literal). The walk does
// not pass through the CLI dispatcher (src/cli/run.ts, src/cli/main.ts, and the directory src/cli/ a test hands it as its
// entry): it imports every command, so through it every source
// file reaches most of the suite. A test that drives Jig through the dispatcher, in process or as a subprocess, is run by CI.
// A generated schema under schemas/ is read by its generator, tools/gen-schemas.ts, so it reaches the tests that import that
// tool. Everything the graph cannot see is `ALL`: a change under src/cli/, a fixture, any other file of this package
// (package.json, tsconfig, tools/), a generated schema whose generator is missing, a path outside it that the project's
// map sends to this suite as a whole or does not name, and a selection of more than half the suite.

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

export type Affected = { readonly all: true; readonly reason: string } | { readonly all: false; readonly files: readonly string[] };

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

/** What one file depends on: the files it imports or reads, and the directories it reads (a prefix ending in `/`). */
export function edgesOf(rel: string, text: string, exists: (rel: string) => boolean): { files: Set<string>; dirs: Set<string> } {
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
  return { files, dirs };
}

/** The test files `input.changed` reaches, or ALL with the reason. */
export function affectedTests(input: AffectedInput): Affected {
  const { pkg, pkgRel } = input;
  const prefix = `${pkgRel}/`;
  const start: string[] = [];
  const readers = new Set<string>();
  const outside: string[] = [];
  for (const p of input.changed) {
    if (p === "") continue;
    if (!p.startsWith(prefix)) {
      outside.push(p);
      continue;
    }
    const rel = p.slice(prefix.length);
    if (rel.startsWith("src/cli/")) return { all: true, reason: `${p}: the CLI dispatcher reaches every command` };
    if (rel.startsWith("test/fixtures/")) return { all: true, reason: `${p}: a fixture is read by tests the graph cannot name` };
    const reader = READERS.find(([dir]) => rel.startsWith(dir));
    if (reader !== undefined) readers.add(reader[1]);
    else if ((rel.startsWith("src/") || rel.startsWith("test/")) && rel.endsWith(".ts")) start.push(rel);
    else return { all: true, reason: `${p}: not a source or test file of the suite` };
  }
  if (outside.length > 0) {
    for (const line of mapApply(input.map, outside)) {
      const [p, decision = "?"] = line.split("\t");
      const w = decision.split(" ");
      if (w.some((d) => WHOLE.includes(d))) return { all: true, reason: `${p}: the map sends it to ${decision === "?" ? "no line (the whole suite)" : decision}` };
    }
  }
  if (start.length === 0 && readers.size === 0) return { all: false, files: [] };

  // tools/ is in the graph for its edges only: a test that imports a tool which imports a source file is reached through it.
  const known = new Set([...tsFiles(pkg, "src"), ...tsFiles(pkg, "test"), ...tsFiles(pkg, "tools")]);
  const exists = (rel: string): boolean => known.has(rel);
  // A reader that is gone (renamed, moved) leaves its data unwatched: the whole suite, never an empty selection.
  for (const r of readers) {
    if (!known.has(r)) return { all: true, reason: `${prefix}${READERS.find(([, f]) => f === r)?.[0]}…: its reader ${r} is not in the suite's graph` };
    if (!start.includes(r)) start.push(r);
  }
  const rev = new Map<string, Set<string>>();
  const dirReaders: Array<readonly [string, string]> = [];
  for (const f of known) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(pkg, f), "utf8");
    } catch {
      continue;
    }
    const e = edgesOf(f, text, exists);
    for (const t of e.files) {
      let s = rev.get(t);
      if (s === undefined) rev.set(t, (s = new Set()));
      s.add(f);
    }
    for (const d of e.dirs) dirReaders.push([d, f]);
  }

  const seen = new Set<string>(start);
  const queue = [...start];
  while (queue.length > 0) {
    const x = queue.pop() as string;
    if (CUT.includes(x) && !start.includes(x)) continue;
    const next = new Set(rev.get(x) ?? []);
    for (const [d, f] of dirReaders) if (x.startsWith(d)) next.add(f);
    for (const y of next) {
      if (seen.has(y)) continue;
      seen.add(y);
      queue.push(y);
    }
  }
  const suite = [...known].filter((f) => f.startsWith("test/") && f.endsWith(".test.ts"));
  // A test file that is gone (deleted, or renamed away) is not run.
  const files = [...seen].filter((f) => known.has(f) && f.startsWith("test/") && f.endsWith(".test.ts")).sort();
  if (files.length * 2 > suite.length) return { all: true, reason: `${files.length} of ${suite.length} test files are reached` };
  return { all: false, files };
}

function main(argv: readonly string[]): void {
  const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repo = path.resolve(here, "../..");
  const pkgRel = path.relative(repo, here).split(path.sep).join("/");
  let answer: Affected;
  try {
    const src = argv[0];
    if (src === undefined) throw new Error("usage: node tools/affected-tests.ts <file of changed paths | ->");
    const list = fs.readFileSync(src === "-" ? 0 : src, "utf8");
    let map = "";
    try {
      map = fs.readFileSync(path.join(repo, ".ai/verify/shell.map"), "utf8");
    } catch {
      // no map: a path outside the package is decided by no line, which is the whole suite
    }
    answer = affectedTests({ pkg: here, pkgRel, changed: list.split(/\r?\n/), map });
  } catch (e) {
    answer = { all: true, reason: e instanceof Error ? e.message : String(e) };
  }
  const out = answer.all ? `ALL\n${answer.reason}\n` : answer.files.length === 0 ? "NONE\n" : answer.files.map((f) => `${f}\n`).join("");
  process.stdout.write(out);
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

if (isMain()) main(process.argv.slice(2));
