// The output of a whole-project check cut down to the diagnostics of the edited file (core/editcheck/filter.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { pathRules } from "../src/core/os/paths.ts";
import { onlyFile } from "../src/core/editcheck/filter.ts";

const posix = pathRules("posix");
const win = pathRules("win32");

const TSC = [
  "src/other.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "src/a.ts(12,5): error TS2345: Argument of type 'X' is not assignable to parameter of type 'Y'.",
  "  Type 'X' is missing the following properties from type 'Y': id, name",
  "    The expected type comes from this call.",
  "src/other.ts(9,1): error TS2304: Cannot find name 'q'.",
  "src/a.ts(20,1): error TS2304: Cannot find name 'z'.",
  "Found 4 errors in 2 files.",
  "",
].join("\n");

test("tsc: the errors of the edited file and the lines that explain them, nothing of other files", () => {
  assert.equal(
    onlyFile("tsc", TSC, "/p", "/p/src/a.ts", posix),
    [
      "src/a.ts(12,5): error TS2345: Argument of type 'X' is not assignable to parameter of type 'Y'.",
      "  Type 'X' is missing the following properties from type 'Y': id, name",
      "    The expected type comes from this call.",
      "src/a.ts(20,1): error TS2304: Cannot find name 'z'.",
    ].join("\n"),
  );
});

test("tsc: a failing run with no line for the file is empty, which is a pass", () => {
  assert.equal(onlyFile("tsc", TSC, "/p", "/p/src/clean.ts", posix), "");
  assert.equal(onlyFile("tsc", "error TS5083: Cannot read file '/p/tsconfig.json'.\n", "/p", "/p/src/a.ts", posix), "");
});

test("tsc: a path with `..` or an absolute one is the same file", () => {
  const out = "../lib/a.ts(1,1): error TS1: x\n/p/lib/a.ts(2,2): error TS2: y\nlib/b.ts(1,1): error TS3: z\n";
  assert.equal(onlyFile("tsc", out, "/p/app", "/p/lib/a.ts", posix), "../lib/a.ts(1,1): error TS1: x\n/p/lib/a.ts(2,2): error TS2: y");
});

test("tsc: Windows spells the path with backslashes and any case", () => {
  const out = "src\\A.ts(1,1): error TS1: x\nsrc\\b.ts(1,1): error TS2: y\n";
  assert.equal(onlyFile("tsc", out, "C:/p", "C:/p/src/a.ts", win), "src\\A.ts(1,1): error TS1: x");
  assert.equal(onlyFile("tsc", "C:\\p\\src\\a.ts(4,4): error TS9: w\n", "C:/p", "C:/p/src/a.ts", win), "C:\\p\\src\\a.ts(4,4): error TS9: w");
});

const MYPY = [
  "pkg/other.py:3: error: Incompatible types in assignment  [assignment]",
  "pkg/a.py:12: error: Argument 1 to \"f\" has incompatible type \"str\"; expected \"int\"  [arg-type]",
  "pkg/a.py:12: note: See the docs",
  "pkg/a.py:30:5: error: Name \"q\" is not defined  [name-defined]",
  "Found 4 errors in 2 files (checked 3 source files)",
  "",
].join("\n");

test("mypy: the errors and notes of the edited file only, without the summary", () => {
  assert.equal(
    onlyFile("mypy", MYPY, "/p", "/p/pkg/a.py", posix),
    [
      "pkg/a.py:12: error: Argument 1 to \"f\" has incompatible type \"str\"; expected \"int\"  [arg-type]",
      "pkg/a.py:12: note: See the docs",
      "pkg/a.py:30:5: error: Name \"q\" is not defined  [name-defined]",
    ].join("\n"),
  );
  assert.equal(onlyFile("mypy", "Success: no issues found in 3 source files\n", "/p", "/p/pkg/a.py", posix), "");
});
