// tools/affected-tests.ts: the test files a change reaches, which a narrowed `jig verify` runs of the TypeScript suite
// (tests/next-ts.t.sh, test_next_ts_checks_pass), and what it leaves to CI. A planted package holds each kind of edge and each
// kind of path the graph cannot place. What the tool says of this package itself is in affected-tests-here.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { affectedTests, readsOf } from "../tools/affected-tests.ts";
import type { Affected } from "../tools/affected-tests.ts";
import { tmpDir } from "./helpers.ts";

const MAP = [
  "docs/page.mdx                  next-ts::",
  "docs/orphan.mdx                next-ts::",
  "docs/whole.mdx                 ALL",
  "docs/**                        -",
  "schemas/table.md               next-ts::",
  "skills/one/SKILL.md            routing:: next-ts::",
  "skills/*/SKILL.md              routing::",
  "profiles/**                    next-ts::",
  ".ai/verify/**                  next-ts::test_next_ts_checks_pass",
  "templates/**                   ALL",
  "",
].join("\n");

/** A package at `<root>/pkg/ts` with `files` written in it, and filler tests so no selection here is over half the suite. */
function plant(t: { after(fn: () => void): void }, files: Record<string, string>, filler = 12): string {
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
/** The selection, which covers the change whole: nothing is left to CI. */
const files = (a: Affected): readonly string[] => {
  assert.deepEqual(a.left, []);
  return a.files;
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

// The policy (ADR-0041): a narrowed run never runs the whole suite, so each kind of path that cannot be placed adds only the
// tests found for it and is named.
test("no path selects the whole suite: each kind the graph cannot place adds the tests found for it, or none, and is named as left to CI", (t) => {
  const pkg = plant(t, {
    ...GRAPH,
    "src/cli/verify.ts": 'import type { run } from "./run.ts";\nexport const v = 1;\n',
    "test/cmd.test.ts": 'import { v } from "../src/cli/verify.ts";\n',
    "tools/budget.ts": "export const b = 1;\n",
    "tools/alone.ts": "export const o = 1;\n",
    "test/budget.test.ts": 'import { b } from "../tools/budget.ts";\n',
    "test/table.test.ts": 'fs.readFileSync(path.join(packageRoot, "test", "ratchet.tsv"));\n',
    "test/fixture.test.ts": 'fs.readFileSync(path.join(import.meta.dirname, "fixtures", "x", "a.txt"));\n',
    "test/profiles.test.ts": 'for (const name of names) read(path.join(repoRoot, "profiles", name));\n',
    "test/shell-map.test.ts": 'fs.readFileSync(path.join(repoRoot, ".ai", "verify", "shell.map"));\n',
    // A source names paths of the project it runs in, never of this repository.
    "src/reader.ts": 'const text = at("templates/config.yaml");\n',
    "test/reader.test.ts": 'import "../src/reader.ts";\n',
  });
  const cases: Record<string, [readonly string[], RegExp]> = {
    // The commands and the dispatcher: the tests that import them.
    "pkg/ts/src/cli/verify.ts": [["test/cmd.test.ts"], /dispatcher/],
    "pkg/ts/src/cli/run.ts": [["test/e2e.test.ts"], /dispatcher/],
    "pkg/ts/src/cli/main.ts": [[], /dispatcher/],
    "pkg/ts/tools/budget.ts": [["test/budget.test.ts"], /a program/],
    "pkg/ts/tools/alone.ts": [[], /a program/],
    "pkg/ts/test/ratchet.tsv": [["test/table.test.ts"], /more than the tests found/],
    "pkg/ts/test/durations.tsv": [[], /no test is seen/],
    "pkg/ts/test/fixtures/x/a.txt": [["test/fixture.test.ts"], /more than the tests found/],
    "pkg/ts/test/fixtures/b.ts": [[], /no test is seen/],
    "pkg/ts/package.json": [[], /no test is seen/],
    "pkg/ts/schemas/x.schema.json": [[], /its generator tools\/gen-schemas\.ts is not there/],
    "profiles/php/profile.yaml": [["test/profiles.test.ts"], /more than the tests found/],
    ".ai/verify/shell.map": [["test/shell-map.test.ts"], /more than the tests found/],
    "templates/config.yaml": [[], /no test is seen/],
    "README.md": [[], /no test is seen/],
    "docs/orphan.mdx": [[], /no test is seen/],
  };
  for (const [p, [want, why]] of Object.entries(cases)) {
    const a = run(pkg, [p]);
    assert.deepEqual(a.files, want, p);
    assert.equal(a.left.length, 1, p);
    assert.ok(a.left[0]?.startsWith(`${p}: `), a.left[0]);
    assert.match(a.left[0] as string, why);
  }
  // Beside a source, each adds its own and takes nothing from it.
  const all = run(pkg, ["pkg/ts/src/core/x.ts", ...Object.keys(cases)]);
  assert.deepEqual(all.files, ["test/side.test.ts", ...Object.values(cases).flatMap(([f]) => f)].sort());
  assert.equal(all.left.length, Object.keys(cases).length);
});

test("a path the map sends elsewhere is not the suite's; a deleted path reaches nothing and breaks nothing", (t) => {
  const pkg = plant(t, GRAPH);
  assert.deepEqual(files(run(pkg, ["docs/changelog.mdx", "skills/jig-task/SKILL.md"])), []);
  assert.deepEqual(files(run(pkg, ["pkg/ts/src/gone.ts", "pkg/ts/test/gone.test.ts", ""])), []);
  assert.deepEqual(files(run(pkg, ["docs/a.mdx", "pkg/ts/src/core/x.ts"])), ["test/side.test.ts"]);
});

test("over half of the suite reached: the changed tests and the direct importers; over half again: the changed tests alone", (t) => {
  // Seven test files; a.ts reaches three, and with x.ts four, which is over half.
  const pkg = plant(t, GRAPH, 0);
  assert.equal(files(run(pkg, ["pkg/ts/src/a.ts"])).length, 3);
  const a = run(pkg, ["pkg/ts/src/a.ts", "pkg/ts/src/core/x.ts", "pkg/ts/test/unrelated.test.ts"]);
  assert.deepEqual(a.files, ["test/os/deep.test.ts", "test/unrelated.test.ts"]);
  assert.deepEqual(a.left, ["5 of 7 test files are reached, more than half: only the changed test files and the tests that import a changed file directly run here"]);

  const broad = plant(t, { "test/kit.ts": "export const k = 1;\n", "test/one.test.ts": 'import "./kit.ts";\n', "test/two.test.ts": 'import "./kit.ts";\n', "test/three.test.ts": "" }, 0);
  const b = run(broad, ["pkg/ts/test/kit.ts", "pkg/ts/test/three.test.ts"]);
  assert.deepEqual(b.files, ["test/three.test.ts"]);
  const over = "3 of 3 test files are reached, more than half: only the changed test files and the tests of a changed page run here";
  assert.deepEqual(b.left, ["pkg/ts/test/kit.ts: none of the tests it reaches is run for it", over]);
  assert.deepEqual(run(broad, ["pkg/ts/test/kit.ts"]).files, []);
});

test("over half again: a changed page still runs its tests, and every path whose tests are not run is named once", (t) => {
  const importers = Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((n) => [`test/${n}.test.ts`, 'import "./kit.ts";\n']));
  const pkg = plant(t, {
    ...importers,
    "test/kit.ts": "export const k = 1;\n",
    "src/cli/verify.ts": "export const v = 1;\n",
    "test/page.test.ts": 'fs.readFileSync(path.join(repoRoot, "docs", "page.mdx"));\n',
    "test/profiles.test.ts": 'fs.readFileSync(path.join(repoRoot, "profiles", "php", "profile.yaml"));\n',
  }, 0);
  const a = run(pkg, ["pkg/ts/test/kit.ts", "docs/page.mdx", "profiles/php/profile.yaml", "pkg/ts/src/cli/verify.ts"]);
  assert.deepEqual(a.files, ["test/page.test.ts"]);
  assert.deepEqual(a.left, [
    "pkg/ts/test/kit.ts: none of the tests it reaches is run for it",
    "pkg/ts/src/cli/verify.ts: none of the tests it reaches is run for it",
    "profiles/php/profile.yaml: none of the tests it reaches is run for it",
    "8 of 8 test files are reached, more than half: only the changed test files and the tests of a changed page run here",
  ]);

  // A page that only a helper reads has no test of its own to keep, so it is named like the rest.
  const byHelper = plant(t, { ...importers, "test/kit.ts": "export const k = 1;\n", "test/pages.ts": 'read("docs", "page.mdx");\n', "test/page.test.ts": 'import "./pages.ts";\n' }, 0);
  const b = run(byHelper, ["pkg/ts/test/kit.ts", "docs/page.mdx"]);
  assert.deepEqual(b.files, []);
  assert.ok(b.left.includes("docs/page.mdx: none of the tests it reaches is run for it"), b.left.join("\n"));
});

test("a shell test file is run by its own filter beside this suite: it is not named as left", (t) => {
  const pkg = plant(t, { ...GRAPH, "test/scene.test.ts": 'fs.readFileSync(path.join(repoRoot, "tests", "read.t.sh"));\n' });
  assert.deepEqual(files(run(pkg, ["tests/runner.t.sh"])), []);
  assert.deepEqual(files(run(pkg, ["tests/read.t.sh"])), ["test/scene.test.ts"]);
  assert.deepEqual(run(pkg, ["tests/lib/helper.sh"]).left, ["tests/lib/helper.sh: no test is seen to read it"]);
});

test("a file read through a helper of most of the suite adds nothing, and takes nothing from the rest of the change", (t) => {
  const pkg = plant(t, { ...GRAPH, "test/helpers.ts": 'copy(path.join(packageRoot, "test", "fixtures", "clock.sh"));\n' });
  const a = run(pkg, ["pkg/ts/test/fixtures/clock.sh", "pkg/ts/src/core/x.ts"]);
  assert.deepEqual(a.files, ["test/side.test.ts"]);
  assert.deepEqual(a.left, ["pkg/ts/test/fixtures/clock.sh: read through a helper of 13 of 19 test files"]);
});

test("a generated schema reaches the tests of its generator", (t) => {
  const withTool = plant(t, { ...GRAPH, "tools/gen-schemas.ts": "export const g = 1;\n", "schemas/x.schema.json": "{}\n", "test/schemas.test.ts": 'import "../tools/gen-schemas.ts";\n' });
  assert.deepEqual(files(run(withTool, ["pkg/ts/schemas/x.schema.json"])), ["test/schemas.test.ts"]);
});

// --- a page a test reads ----------------------------------------------------------------------------------------------

const PAGES: Record<string, string> = {
  ...GRAPH,
  // Each way a test of this suite builds the path of a page: the root and its parts, a reader function given the parts,
  // the path as one word, a template.
  "test/by-parts.test.ts": 'const doc = fs.readFileSync(path.join(repoRoot, "docs", "page.mdx"), "utf8");\n',
  "test/by-reader.test.ts": 'const read = (...p: string[]) => fs.readFileSync(path.join(repoRoot, ...p));\nread("schemas", "table.md");\n',
  "test/by-word.test.ts": 'fs.readFileSync(path.join(repoRoot, "docs/page.mdx"));\n',
  "test/by-template.test.ts": "fs.readFileSync(`${repoRoot}/skills/one/SKILL.md`);\n",
  "test/page-helper.ts": 'export const page = path.join(\n  repoRoot,\n  "docs",\n  "page.mdx",\n);\n',
  "test/through-helper.test.ts": 'import { page } from "./page-helper.ts";\n',
  // Names of pages that are data, and a page of a project the test made: neither reads the page.
  "test/names-only.test.ts": 'decide("docs/page.mdx", "schemas/table.md");\nconst list = ["docs/page.mdx"];\nwrite(dir, "docs/page.mdx", "x");\nfs.readFileSync(path.join(dir, "docs", "page.mdx"));\ngot.get("docs/page.mdx");\n',
};

test("a page a test reads runs the tests that read it, and what the code beside it reaches", (t) => {
  const pkg = plant(t, PAGES);
  const readers = ["test/by-parts.test.ts", "test/by-word.test.ts", "test/through-helper.test.ts"];
  assert.deepEqual(files(run(pkg, ["docs/page.mdx"])), readers);
  assert.deepEqual(files(run(pkg, ["schemas/table.md"])), ["test/by-reader.test.ts"]);
  assert.deepEqual(files(run(pkg, ["skills/one/SKILL.md"])), ["test/by-template.test.ts"]);
  const code = files(run(pkg, ["pkg/ts/src/a.ts"]));
  assert.deepEqual(files(run(pkg, ["docs/page.mdx", "pkg/ts/src/a.ts"])), [...readers, ...code].sort());
  assert.deepEqual(files(run(pkg, ["docs/page.mdx", "docs/prose.mdx"])), readers);
});

test("each form of a read is seen, a directory a path goes on under with a slash at its end, and no name of a file elsewhere", () => {
  const text = [
    'path.join(ROOT, "docs", "a.mdx")',
    'path.join(ROOT, "skills", name, "SKILL.md")',
    'path.join(PKG_ROOT, "test", "r.tsv")',
    'path.resolve(import.meta.dirname, "..", "fixtures", "f.md")',
    'read("schemas", "s.md")',
    "`${ROOT}/templates/t.yaml`",
    "`${ROOT}/profiles/${name}/profile.yaml`",
    'mkdir("tests")',
    'fail("scripts/VERSION declares no version")',
    'write(dir, "docs/b.mdx", "x")',
    'copy("docs/c.mdx", to)',
    'got.get("docs/d.mdx")',
    'path.join(ROOT, "..", "elsewhere")',
  ]
    .join("\n")
    // The roots are named here in another way: this file reads none of these.
    .replaceAll("PKG_ROOT", "packageRoot")
    .replaceAll("ROOT", "repoRoot");
  assert.deepEqual([...readsOf("test/os/x.test.ts", text, "pkg/ts")].sort(), ["docs/a.mdx", "pkg/ts/test/fixtures/f.md", "pkg/ts/test/r.tsv", "profiles/", "schemas/s.md", "skills/", "templates/t.yaml"]);
});

test("a test is reached through a tool that imports the changed source", (t) => {
  const pkg = plant(t, { ...GRAPH, "tools/t.ts": 'import { b } from "../src/b.ts";\n', "test/tool.test.ts": 'import "../tools/t.ts";\n' });
  assert.ok(files(run(pkg, ["pkg/ts/src/b.ts"])).includes("test/tool.test.ts"));
});
