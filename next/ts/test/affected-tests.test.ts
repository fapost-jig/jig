// tools/affected-tests.ts: the test files a change reaches, which a narrowed `jig verify` runs of the TypeScript suite
// (tests/next-ts.t.sh, test_next_ts_checks_pass). A planted package holds each kind of edge; one check runs on this
// package itself, to say the narrowing narrows here.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { affectedTests } from "../tools/affected-tests.ts";
import type { Affected } from "../tools/affected-tests.ts";
import { tmpDir } from "./helpers.ts";

const MAP = [
  "docs/**                        -",
  "skills/*/SKILL.md              routing::",
  "profiles/**                    next-ts::",
  ".ai/verify/**                  next-ts::test_next_ts_checks_pass",
  "templates/**                   ALL",
  "",
].join("\n");

/** A package at `<root>/pkg/ts` with `files` written in it, and filler tests so no selection here is over half the suite. */
function plant(t: { after(fn: () => void): void }, files: Record<string, string>, filler = 20): string {
  const root = tmpDir(t);
  const pkg = path.join(root, "pkg", "ts");
  const all: Record<string, string> = { ...files };
  for (let i = 0; i < filler; i++) all[`test/filler-${i}.test.ts`] = `import "./helpers.ts";\n`;
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(pkg, rel)), { recursive: true });
    fs.writeFileSync(path.join(pkg, rel), text);
  }
  return pkg;
}

const run = (pkg: string, changed: string[], map = MAP): Affected => affectedTests({ pkg, pkgRel: "pkg/ts", changed, map });
const files = (a: Affected): readonly string[] => {
  assert.equal(a.all, false, a.all ? a.reason : "");
  return a.all ? [] : a.files;
};

const GRAPH: Record<string, string> = {
  "src/a.ts": "export const a = 1;\n",
  // A multi-line import, a re-export, a dynamic import, a side-effect import.
  "src/b.ts": 'import {\n  a,\n} from "./a.ts";\nexport const b = a;\n',
  "src/c.ts": 'export { a as c } from "./a.ts";\n',
  "src/d.ts": 'export async function d() {\n  return import("./b.ts");\n}\n',
  "src/e.ts": 'import "./core/x.ts";\n',
  "src/core/x.ts": "export const x = 1;\n",
  "src/cli/run.ts": 'import { a } from "../a.ts";\nexport const run = a;\n',
  "src/cli/main.ts": 'import { run } from "./run.ts";\nexport const main = run;\n',
  "test/helpers.ts": "export const h = 1;\n",
  "test/c-helper.ts": 'import { c } from "../src/c.ts";\nexport const ch = c;\n',
  "test/via-helper.test.ts": 'import { ch } from "./c-helper.ts";\n',
  "test/dynamic.test.ts": 'import { d } from "../src/d.ts";\n',
  "test/side.test.ts": 'import "../src/e.ts";\n',
  "test/os/deep.test.ts": 'import { a } from "../../src/a.ts";\n',
  "test/e2e.test.ts": 'import { run } from "../src/cli/run.ts";\n',
  "test/entry.test.ts": 'const entryDir = path.join(packageRoot, "src", "cli");\n',
  "test/unrelated.test.ts": 'import { h } from "./helpers.ts";\n',
};

test("a source file reaches the tests that import it, through helpers, re-exports, dynamic and multi-line imports", (t) => {
  const pkg = plant(t, GRAPH);
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/a.ts"])), ["test/dynamic.test.ts", "test/os/deep.test.ts", "test/via-helper.test.ts"]);
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/core/x.ts"])), ["test/side.test.ts"]);
  // A changed test file is its own test; a changed helper reaches the tests that import it.
  assert.deepEqual(files(run(pkg, ["pkg/ts/test/unrelated.test.ts"])), ["test/unrelated.test.ts"]);
  assert.deepEqual(files(run(pkg, ["pkg/ts/test/c-helper.ts"])), ["test/via-helper.test.ts"]);
});

test("the walk does not pass the CLI dispatcher, by import or as the entry directory a test hands it", (t) => {
  const pkg = plant(t, GRAPH);
  const got = files(run(pkg, ["pkg/ts/src/a.ts"]));
  assert.ok(!got.includes("test/e2e.test.ts"), got.join(" "));
  assert.ok(!got.includes("test/entry.test.ts"), got.join(" "));
});

test("a test that reads a source file by path is reached by it; a directory it reads, by any file under it", (t) => {
  const pkg = plant(t, {
    ...GRAPH,
    "test/by-path.test.ts": 'const m = pathToFileURL(path.join(packageRoot, "src", "core", "x.ts")).href;\n',
    "test/by-literal.test.ts": 'for (const marker of ["src/b.ts", "src/not-there.ts"]) use(marker);\n',
    "test/whole-src.test.ts": 'const src = path.join(packageRoot, "src");\n',
    "test/up-src.test.ts": 'const core = path.join(import.meta.dirname, "..", "src", "core");\n',
    // A directory named src of a test's own project is not this package's.
    "test/own-src.test.ts": 'const src = path.join(tmp, "src");\nconst lib = path.join(dir, "src", "a.ts");\n',
  });
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/core/x.ts"])), ["test/by-path.test.ts", "test/side.test.ts", "test/up-src.test.ts", "test/whole-src.test.ts"]);
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/b.ts"])), ["test/by-literal.test.ts", "test/dynamic.test.ts", "test/whole-src.test.ts"]);
});

test("what the graph cannot see is the whole suite, with the reason", (t) => {
  const pkg = plant(t, GRAPH);
  const all = (changed: string[], why: RegExp): void => {
    const a = run(pkg, changed);
    assert.equal(a.all, true, JSON.stringify(a));
    if (a.all) assert.match(a.reason, why);
  };
  all(["pkg/ts/src/a.ts", "pkg/ts/src/cli/verify.ts"], /CLI dispatcher/);
  all(["pkg/ts/test/fixtures/x/a.txt"], /fixture/);
  all(["pkg/ts/package.json"], /not a source or test file/);
  all(["pkg/ts/tools/test.ts"], /not a source or test file/);
  all(["pkg/ts/test/durations.tsv"], /not a source or test file/);
  all(["profiles/php/profile.yaml"], /next-ts::/);
  all([".ai/verify/shell.map"], /next-ts::test_next_ts_checks_pass/);
  all(["templates/config.yaml"], /ALL/);
  all(["README.md"], /no line/);
});

test("a path the map sends elsewhere is not the suite's; a deleted path reaches nothing and breaks nothing", (t) => {
  const pkg = plant(t, GRAPH);
  assert.deepEqual(files(run(pkg, ["docs/changelog.mdx", "skills/jig-task/SKILL.md"])), []);
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/gone.ts", "pkg/ts/test/gone.test.ts", ""])), []);
  assert.deepEqual(files(run(pkg, ["docs/a.mdx", "pkg/ts/src/core/x.ts"])), ["test/side.test.ts"]);
});

test("a selection of more than half the suite is the whole suite", (t) => {
  const pkg = plant(t, GRAPH, 0);
  // Seven test files; a.ts reaches three, which is narrowed, and with x.ts four, which is not.
  assert.equal(files(run(pkg, ["pkg/ts/src/a.ts"])).length, 3);
  const a = run(pkg, ["pkg/ts/src/a.ts", "pkg/ts/src/core/x.ts"]);
  assert.equal(a.all, true);
  if (a.all) assert.match(a.reason, /^4 of 7 test files are reached$/);
});

test("a generated schema reaches the tests of its generator; with no generator it is the whole suite", (t) => {
  const withTool = plant(t, { ...GRAPH, "tools/gen-schemas.ts": "export const g = 1;\n", "schemas/x.schema.json": "{}\n", "test/schemas.test.ts": 'import "../tools/gen-schemas.ts";\n' });
  assert.deepEqual(files(run(withTool, ["pkg/ts/schemas/x.schema.json"])), ["test/schemas.test.ts"]);
  const without = plant(t, { ...GRAPH, "schemas/x.schema.json": "{}\n" });
  const a = run(without, ["pkg/ts/schemas/x.schema.json"]);
  assert.equal(a.all, true, JSON.stringify(a));
  if (a.all) assert.match(a.reason, /tools\/gen-schemas\.ts/);
});

test("on this package a module deep in the core, or a generated schema, is narrowed, not the whole suite", () => {
  const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const map = fs.readFileSync(path.join(pkg, "..", "..", ".ai", "verify", "shell.map"), "utf8");
  const a = affectedTests({ pkg, pkgRel: "next/ts", changed: ["next/ts/src/core/housekeeping/housekeeping.ts"], map });
  assert.equal(a.all, false, a.all ? a.reason : "");
  if (!a.all) assert.ok(a.files.length > 0);
  const s = affectedTests({ pkg, pkgRel: "next/ts", changed: ["next/ts/schemas/task-state.schema.json"], map });
  assert.equal(s.all, false, s.all ? s.reason : "");
  if (!s.all) assert.ok(s.files.includes("test/schemas.test.ts"), s.files.join(" "));
});

test("the tool answers through a linked checkout, and says NONE rather than nothing for an empty selection", { skip: process.platform === "win32" }, (t) => {
  const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const link = path.join(tmpDir(t), "linked");
  fs.symlinkSync(pkg, link);
  const ask = (list: string): string =>
    spawnSync(process.execPath, [path.join(link, "tools", "affected-tests.ts"), "-"], { input: list, encoding: "utf8" }).stdout;
  assert.equal(ask("docs/changelog.mdx\n"), "NONE\n");
  assert.match(ask("next/ts/package.json\n"), /^ALL\n/);
  assert.match(ask("next/ts/src/core/housekeeping/housekeeping.ts\n"), /^test\/[^\n]+\.test\.ts\n/);
});

test("a test is reached through a tool that imports the changed source", (t) => {
  const pkg = plant(t, { ...GRAPH, "tools/t.ts": 'import { b } from "../src/b.ts";\n', "test/tool.test.ts": 'import "../tools/t.ts";\n' });
  assert.ok(files(run(pkg, ["pkg/ts/src/b.ts"])).includes("test/tool.test.ts"));
});
