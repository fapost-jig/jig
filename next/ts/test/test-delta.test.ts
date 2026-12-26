// The line CI writes of the tests a change adds and removes (tools/test-delta.ts), on data.

import assert from "node:assert/strict";
import { test } from "node:test";
import { delta, deltaLine } from "../tools/test-delta.ts";

const tests = (n: number): string => Array.from({ length: n }, (_, i) => `test("t${i}", () => {});\n`).join("");

test("a change's tests are counted file by file: what a file gained is added, what it lost, a deleted file too, is removed", () => {
  const before = new Map([["test/a.test.ts", tests(3)], ["test/b.test.ts", tests(4)], ["test/gone.test.ts", tests(2)], ["test/same.test.ts", tests(5)]]);
  const after = new Map([["test/a.test.ts", tests(5)], ["test/b.test.ts", tests(1)], ["test/new.test.ts", tests(1)], ["test/same.test.ts", tests(5)], ["test/untouched.test.ts", tests(10)]]);
  const d = delta([...before.keys(), "test/new.test.ts"], before, after);
  assert.equal(deltaLine(d), "Tests: 3 added, 5 removed, 22 in all");
  assert.deepEqual(d.files.map((f) => [f.file, f.before, f.after]), [["test/a.test.ts", 3, 5], ["test/b.test.ts", 4, 1], ["test/gone.test.ts", 2, 0], ["test/new.test.ts", 0, 1]]);
});
