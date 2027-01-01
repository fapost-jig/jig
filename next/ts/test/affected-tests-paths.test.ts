// tools/affected-tests.ts, a file of test/ or tools/ that no test imports: one a test starts as a process of its own, or reads, by a
// path written in the test selects that test, and one no test is seen to reach is named as left to CI, never passed over in silence.
// A planted package holds each form of such a path; the last test asks the same of this package. The other kinds of edge are in
// affected-tests.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { affectedTests, edgesOf } from "../tools/affected-tests.ts";
import type { Affected } from "../tools/affected-tests.ts";
import { packageRoot, tmpDir } from "./helpers.ts";

/** What a change of `changed` selects in a package at `<root>/pkg/ts` holding `files` and enough other tests for a selection to stay under half. */
function ask(t: { after(fn: () => void): void }, files: Record<string, string>, ...changed: string[]): Affected {
  const pkg = path.join(tmpDir(t), "pkg", "ts");
  const all: Record<string, string> = { ...files };
  for (let i = 0; i < 12; i++) all[`test/other-${i}.test.ts`] = "";
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(pkg, rel)), { recursive: true });
    fs.writeFileSync(path.join(pkg, rel), text);
  }
  return affectedTests({ pkg, pkgRel: "pkg/ts", changed: changed.map((f) => `pkg/ts/${f}`), map: "" });
}

test("a helper a test starts by its path selects that test, in each form the path is written in", (t) => {
  const forms: Record<string, string> = {
    "from the package's root": 'spawn(node, [path.join(packageRoot, "test", "writer.ts"), root]);\n',
    "from the test's own directory": 'const writer = path.join(import.meta.dirname, "..", "writer.ts");\n',
    "as a URL beside the module": 'const writer = fileURLToPath(new URL("../writer.ts", import.meta.url));\n',
    "in a template": "const writer = `${packageRoot}/test/writer.ts`;\n",
    "from the repository's root": 'const writer = path.join(repoRoot, "pkg", "ts", "test", "writer.ts");\n',
  };
  for (const [form, text] of Object.entries(forms)) {
    const a = ask(t, { "test/writer.ts": "", "test/os/races.test.ts": text }, "test/writer.ts");
    assert.deepEqual([a.files, a.left], [["test/os/races.test.ts"], []], form);
  }
});

test("a helper started by another helper or a tool's path reaches the tests behind it, and so does what the helper imports", (t) => {
  const files = {
    "src/core/a.ts": "",
    "test/writer.ts": 'import "../src/core/a.ts";\n',
    "test/run-kit.ts": 'export const WRITER = new URL("./writer.ts", import.meta.url);\nexport const TOOL = new URL("../tools/watch.ts", import.meta.url);\n',
    "test/races.test.ts": 'import { WRITER } from "./run-kit.ts";\n',
    "tools/watch.ts": "",
  };
  assert.deepEqual(ask(t, files, "src/core/a.ts").files, ["test/races.test.ts"]);
  assert.deepEqual(ask(t, files, "test/writer.ts").files, ["test/races.test.ts"]);
  assert.deepEqual(ask(t, files, "tools/watch.ts").files, ["test/races.test.ts"]);
});

test("a helper no test is seen to reach is named as left to CI, one that is gone is not", (t) => {
  const files = {
    "test/writer.ts": "",
    "test/a.test.ts": "",
    // The name alone, a file of the test's own project, and the whole directory with a name that is not written out: none says who runs it.
    "test/names.test.ts": 'const names = ["writer.ts"];\nconst own = path.join(dir, "test", "writer.ts");\nread(path.join(packageRoot, "test", name));\n',
  };
  const alone = ask(t, files, "test/writer.ts", "test/gone.ts");
  assert.deepEqual([alone.files, alone.left], [[], ["pkg/ts/test/writer.ts: no test is seen to import or start it"]]);
  // Beside a change that has a test of its own it is still named.
  const beside = ask(t, files, "test/writer.ts", "test/a.test.ts");
  assert.deepEqual([beside.files, beside.left], [["test/a.test.ts"], alone.left]);
});

test("in this package every helper is reached by a file of the suite, but the one only the rollback proof reads", () => {
  const all = ["test", "tools"].flatMap((d) => fs.readdirSync(path.join(packageRoot, d), { recursive: true, encoding: "utf8" }).map((f) => `${d}/${f.split(path.sep).join("/")}`));
  const code = all.filter((f) => f.endsWith(".ts") && !f.startsWith("test/fixtures/"));
  const reached = new Set(code.flatMap((f) => [...edgesOf(f, fs.readFileSync(path.join(packageRoot, f), "utf8"), "next/ts", (x) => code.includes(x)).files]));
  const alone = code.filter((f) => f.startsWith("test/") && !f.endsWith(".test.ts") && !reached.has(f));
  assert.deepEqual(alone, ["test/baseline-keys.ts"], "a test that starts a helper by its path writes the path as edgesOf reads it (tools/affected-tests.ts)");
  const a = affectedTests({ pkg: packageRoot, pkgRel: "next/ts", changed: ["next/ts/test/json-revision-writer.ts", "next/ts/test/baseline-keys.ts"], map: "" });
  assert.deepEqual([a.files, a.left], [["test/json-revision.test.ts"], ["next/ts/test/baseline-keys.ts: no test is seen to import or start it"]]);
});
