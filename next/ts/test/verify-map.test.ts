// The project map of a narrowed run (core/verify/map.ts, fnmatch.ts): what is a bad line, and which line decides a path.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fnmatch } from "../src/core/verify/fnmatch.ts";
import { mapApply, mapCheck } from "../src/core/verify/map.ts";

test("a map line needs a decision, and `-` and `ALL` stand alone", () => {
  assert.equal(mapCheck("a/** x\n"), undefined);
  assert.equal(mapCheck("# only a comment\n\n"), undefined);
  assert.equal(mapCheck("a/** x\nb/**\n"), "2: no decision for b/**");
  assert.equal(mapCheck("a/** - x\n"), "1: '-' and 'ALL' stand alone: - x");
  assert.equal(mapCheck("a/** ALL ALL\n"), "1: '-' and 'ALL' stand alone: ALL ALL");
  assert.equal(mapCheck("a/** -\r\n"), undefined);
  assert.equal(mapCheck("a/** -  # why\n"), undefined);
});

test("the first line whose glob matches decides a path; `**` and `*` match across `/`; none is `?`", () => {
  const map = "src/*/x.sh  a:: b::\nsrc/** -\n*.md ALL\n";
  assert.deepEqual(mapApply(map, ["src/a/b/x.sh", "src/q.sh", "README.md", "other"]), [
    "src/a/b/x.sh\ta:: b::",
    "src/q.sh\t-",
    "README.md\tALL",
    "other\t?",
  ]);
  // A map without a final newline cannot join its last rule to the next map's first: the caller ends each with one.
  assert.deepEqual(mapApply("a ALL\n\nb -\n", ["b"]), ["b\t-"]);
});

test("a glob is a word of `case`, never a file name: [], ?, and an escaped star", () => {
  assert.ok(fnmatch("a[0-9].sh", "a7.sh"));
  assert.ok(!fnmatch("a[!0-9].sh", "a7.sh"));
  assert.ok(fnmatch("a?c", "a/c"));
  assert.ok(fnmatch("a\\*c", "a*c"));
  assert.ok(!fnmatch("a\\*c", "abc"));
  assert.ok(fnmatch("[[:alpha:]]x", "qx"));
  assert.ok(fnmatch("a[", "a["));
});

test("a decision is kept as it was written: `-`, `ALL`, several filters; a CRLF line reads as its LF twin", () => {
  assert.deepEqual(mapApply("docs/** -\n", ["docs/readme.md"]), ["docs/readme.md\t-"]);
  assert.deepEqual(mapApply("tests/run.sh ALL\n", ["tests/run.sh"]), ["tests/run.sh\tALL"]);
  assert.deepEqual(mapApply("adapters/** adapters:: verify::\n", ["adapters/claude/adapter.sh"]), ["adapters/claude/adapter.sh\tadapters:: verify::"]);
  assert.equal(mapCheck("a/** x::\r\n"), undefined);
  assert.deepEqual(mapApply("a/** x::\r\n", ["a/b.sh"]), ["a/b.sh\tx::"]);
});
