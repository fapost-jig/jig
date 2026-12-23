// `jig task receipt --check`: the knowledge the review resolved, and the task's own edits of it.
// Through the core (convention-test-layers, layer 2); moved from task-receipt.test.ts. The behaviour rests on
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree) and adr-20260921-review-receipt-pins-what-was-reviewed.
// The files of `receipt-check-*` split one phase each so that each stays inside the time budget: a check costs about twenty git processes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, readFile, writeFile } from "./kit.ts";
import { append, baseMoves, check, receipt, receiptRepo } from "./receipt-kit.ts";

test("check follows the knowledge the review resolved, not the task's own edits of it", async (t) => {
  const dir = await receiptRepo({ convention: true, reviewed: true })(t);

  // The task's own knowledge, written at consolidation: a new document, and an edit of the one the review resolved.
  writeFile(dir, ".ai/knowledge/adr-own.md", "---\nid: adr-own\ntype: adr\nstatus: accepted\npaths:\n  - work.txt\nsummary: The task's own decision.\n---\n# The task decided this\n");
  assert.equal((await check(dir)).out, "receipt: current");
  append(dir, ".ai/knowledge/rule-work.md", "the task adds a note\n");
  assert.equal((await check(dir)).out, "receipt: current");
  const since = await receipt(dir, ["T-1", "--since-review"]);
  assert.ok(!since.out.includes("knowledge the review relied on changed"), since.out);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the task's knowledge");
  assert.equal((await check(dir)).out, "receipt: current");
});

test("check goes stale in context when the convention is revised on the base and merged in", async (t) => {
  const dir = await receiptRepo({ convention: true, reviewed: true })(t);
  baseMoves(
    dir,
    () => writeFile(dir, ".ai/knowledge/rule-work.md", readFile(dir, ".ai/knowledge/rule-work.md").replace(/^summary: .*$/m, "summary: Work files follow this, revised.")),
    "the base revises the convention",
  );
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(context, reviewed/);
});
