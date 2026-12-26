// The count of a run's tests for the `jig verify` it belongs to: what the reporter counts (tools/counts.ts), and how tools/test.ts
// turns it on and keeps its variables from the tests.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import counts, { countOf } from "../tools/counts.ts";
import { COUNTS_FILE, beginCount, nodeArgs, parseArgs, testEnv } from "../tools/test.ts";
import { tmpDir } from "./helpers.ts";
import { STUCK } from "./stuck-kit.ts";

test("a test that ended counts once; a suite, a skipped test and an unfinished one do not", () => {
  const ev = (type: string, more: object = {}): Parameters<typeof countOf>[0] => ({ type, data: { details: { type: "test" }, ...more } });
  assert.equal(countOf(ev("test:pass")), "pass");
  assert.equal(countOf(ev("test:fail")), "fail");
  assert.equal(countOf({ type: "test:pass", data: {} }), "pass");
  for (const e of [ev("test:pass", { details: { type: "suite" } }), ev("test:pass", { skip: "" }), ev("test:pass", { skip: true }), ev("test:fail", { todo: "later" }), ev("test:start"), ev("test:complete")]) assert.equal(countOf(e), undefined, JSON.stringify(e));
});

test("the reporter prints nothing, adds to its file, and a file that cannot be written is no failure", async (t) => {
  async function* events(): AsyncGenerator<{ type: string }> {
    await Promise.resolve();
    yield { type: "test:pass" };
    yield { type: "test:fail" };
  }
  const file = path.join(tmpDir(t), "counts");
  fs.writeFileSync(file, "files 2\n");
  const printed: string[] = [];
  const before = process.env[COUNTS_FILE];
  t.after(() => (before === undefined ? delete process.env[COUNTS_FILE] : (process.env[COUNTS_FILE] = before)));
  for (const f of [file, path.join(file, "no", "such")]) {
    process.env[COUNTS_FILE] = f;
    for await (const out of counts(events())) printed.push(out);
  }
  assert.equal(fs.readFileSync(file, "utf8"), "files 2\npass\nfail\n");
  assert.deepEqual(printed, []);
});

test("a run counts only for a file that is there, says how many test files it has, and gives no test the path", (t) => {
  const file = path.join(tmpDir(t), "counts");
  assert.equal(beginCount({ JIG_TEST_COUNTS: file }, ["test/test-counts.test.ts"]), undefined);
  assert.equal(fs.existsSync(file), false);
  assert.equal(beginCount({}, []), undefined);
  fs.writeFileSync(file, "");
  assert.equal(beginCount({ JIG_TEST_COUNTS: file }, ["test/test-counts.test.ts", "test/scenario/verify*.test.ts"]), file);
  assert.match(fs.readFileSync(file, "utf8"), /^files [2-9]\n$/);
  const env = testEnv({ PATH: "/bin", JIG_TEST_COUNTS: file, JIG_VERIFY_COUNTS: file, [COUNTS_FILE]: file }, "/home/x");
  assert.deepEqual(Object.entries(env).filter(([, v]) => v === file), []);
  // The count goes beside the report, and changes nothing where nobody counts.
  assert.deepEqual(nodeArgs(parseArgs(["test/a.test.ts"]), undefined, true), [
    `--import=${STUCK}`,
    "--test",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=./tools/counts.ts",
    "--test-reporter-destination=stdout",
    "test/a.test.ts",
  ]);
});
