// The pure pieces of the lifecycle writes of `jig task` (core/task/new.ts, write.ts): what the bash awk and case
// statements they port answer. The commands themselves were held to bash by the parity replay until it was retired.

import assert from "node:assert/strict";
import { test } from "node:test";
import { goalCheck, putGoal, validDomains } from "../src/core/task/new.ts";
import { stateWithout, validField, validRevision } from "../src/core/task/write.ts";

test("putGoal puts the goal in place of the template's placeholder comment under ## Goal", () => {
  const brief = "# t\n\n## Goal\n\n<!-- One paragraph. -->\n\n## Scope\n";
  assert.equal(putGoal(brief, "Do it."), "# t\n\n## Goal\n\nDo it.\n\n## Scope\n");
});

test("putGoal puts the goal before a paragraph that is not a comment, and adds a section to a brief without one", () => {
  assert.equal(putGoal("## Goal\nold\n", "new"), "## Goal\nnew\n\nold\n");
  assert.equal(putGoal("# t\n", "g"), "# t\n\n## Goal\n\ng\n");
  assert.equal(putGoal("## Goal\n\n", "g"), "## Goal\n\ng\n");
});

test("goalCheck trims the goal and refuses one that is not one paragraph", () => {
  assert.equal(goalCheck("task new", "  do it \t"), "do it");
  assert.throws(() => goalCheck("task new", "a\nb"), /--goal is one line/);
  assert.throws(() => goalCheck("task new", " \t "), /--goal is empty/);
  assert.throws(() => goalCheck("task new", " # x"), /cannot start with #/);
});

test("validDomains takes comma-separated [a-z0-9-] items and nothing empty", () => {
  assert.equal(validDomains("a,b-2"), true);
  for (const v of ["", ",a", "a,", "a,,b", "A", "a b"]) assert.equal(validDomains(v), false, v);
});

test("stateWithout drops every line of the keys and refreshes updated_at", () => {
  const s = "task_id: t\nmoved_to: x#y\nnote\ncreated_at: 2026-01-01\nupdated_at: 2026-01-01\n";
  assert.equal(stateWithout(s, ["moved_to", "absent"], "2026-02-02"), "task_id: t\nnote\ncreated_at: 2026-01-01\nupdated_at: 2026-02-02\n");
});

test("a reason is one line with no tab, and a revision a plain number", () => {
  assert.equal(validField("a b"), true);
  assert.equal(validField("a\tb"), false);
  assert.equal(validRevision("0"), true);
  assert.equal(validRevision("12"), true);
  assert.equal(validRevision("012"), false);
  assert.equal(validRevision("1a"), false);
});
