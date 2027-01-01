// Which `jig verify --files` lists name only test files (src/core/verify/test-files.ts): by the file's name, by its being there, and
// by what the project's map sends it to. Data, and one folder of empty files.

import assert from "node:assert/strict";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { isTestFile, onlyTestFiles } from "../src/core/verify/test-files.ts";
import { tmpDir } from "./helpers.ts";
import { writeFile } from "./kit.ts";

test("a test file is told by the name the stack's profile takes for one, and nothing that only looks like it is", () => {
  const tests = [
    "a.test.ts",
    "web/src/a.spec.jsx",
    "test/a.test.mjs",
    "tests/Unit/FooTest.php",
    "pkg/test_a.py",
    "pkg/a_test.py",
    "spec/models/a_spec.rb",
    "test/models/a_test.rb",
    "test/a_test.dart",
    "tests/a.t.sh",
  ];
  const others = [
    "x.test.helper.ts",
    "__snapshots__/x.test.ts.snap",
    "x.test.json",
    "test.ts",
    "test/helpers.ts",
    "tests/lib/assert.sh",
    "pkg/a_test.go",
    "src/FooTest.java",
    "src/Test.phpt",
    "models/a_spec.rb",
    "test_a.txt",
    "",
  ];
  assert.deepEqual(tests.filter((f) => !isTestFile(f)), []);
  assert.deepEqual(others.filter((f) => isTestFile(f)), []);
});

test("a list is only test files when each is a file that is there and the project's map sends none to several places", (t) => {
  const root = paths.fromOs(tmpDir(t));
  for (const f of ["a.test.ts", "b.test.ts", "wide.test.ts", "roll/c.test.ts", "one/d.test.ts", "none/e.test.ts", "src.ts"]) writeFile(root, f, "");
  writeFile(root, "dir.test.ts/x", "");
  const only = (...files: string[]): boolean => onlyTestFiles(root, files, ["wide.test.ts ALL\nroll/** one:: two::\n", "one/** one::\nnone/** -\n"]);
  assert.equal(only("a.test.ts", "b.test.ts", "one/d.test.ts", "none/e.test.ts"), true);
  for (const other of ["src.ts", "gone.test.ts", "dir.test.ts", "wide.test.ts", "roll/c.test.ts"]) assert.equal(only("a.test.ts", other), false, other);
  assert.equal(onlyTestFiles(root, [], []), false, "no file is not only test files");
});
