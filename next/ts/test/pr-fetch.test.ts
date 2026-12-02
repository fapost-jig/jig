// `jig pr fetch`'s issue lookup (core/pr/fetch.ts): the pattern as awk reads it, and the candidates it finds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PatternUnreadable, ereToJs, issueCandidates } from "../src/core/pr/fetch.ts";

const PAT = "[A-Z]+-[0-9]+";

test("a candidate in the head branch counts at the segment's end or before - _ .", () => {
  assert.deepEqual(issueCandidates(PAT, "task/SRD-2455-fix-login", "Fix the login", "It is broken."), ["SRD-2455\thead branch"]);
  assert.deepEqual(issueCandidates(PAT, "SRD-1_x", "", ""), ["SRD-1\thead branch"]);
  assert.deepEqual(issueCandidates(PAT, "SRD-1x", "", ""), []);
});

test("title and body take whole words only, and a bare number needs a hash", () => {
  const lines = issueCandidates(PAT, "feature", "SRD-10: add it (SRD-1010x is not it)", "Closes SRD-10, relates to SRD-11, xSRD-12 and SRD-13.");
  assert.deepEqual(lines, ["SRD-10\ttitle, body", "SRD-11\tbody", "SRD-13\tbody"]);
  assert.deepEqual(issueCandidates("[0-9]+", "feature", "Fix it for 99", "See #99\nand 7"), ["99\tbody"]);
});

test("at most five candidates, then a `more` line", () => {
  const body = "A-1 B-2 C-3 D-4 E-5 F-6 G-7";
  assert.deepEqual(issueCandidates(PAT, "feature", "", body), ["A-1\tbody", "B-2\tbody", "C-3\tbody", "D-4\tbody", "E-5\tbody", "more\t-"]);
});

test("awk takes the longest match of an alternation", () => {
  assert.deepEqual(issueCandidates("[A-Z]+|[A-Z]+-[0-9]+", "x", "SRD-5", ""), ["SRD-5\ttitle"]);
});

test("a pattern awk cannot read is refused when it is first used", () => {
  assert.throws(() => issueCandidates("[A-Z", "task/SRD-1", "t", "b"), PatternUnreadable);
  assert.throws(() => ereToJs("(?:a)"), PatternUnreadable);
  assert.throws(() => ereToJs("a)"), PatternUnreadable);
});

test("POSIX classes and escapes read as in an ERE", () => {
  assert.equal(new RegExp(`^${ereToJs("[[:upper:]]+\\.[[:digit:]]{2}")}$`).test("AB.12"), true);
  assert.equal(new RegExp(`^${ereToJs("[]a]+")}$`).test("]a]"), true);
});
