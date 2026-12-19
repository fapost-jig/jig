// `jig task receipt --check`: the task's own change goes stale by content, not by knowledge, specs or a commit of the same content.
// Through the core (convention-test-layers, layer 2); moved from task-receipt.test.ts. The behaviour rests on
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree) and adr-20260921-review-receipt-pins-what-was-reviewed.
// The files of `receipt-check-*` split one phase each so that each stays inside the time budget: a check costs about twenty git processes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { DAY, append, check, receiptRepo, sign } from "./receipt-kit.ts";

const plain = receiptRepo();

test("check goes stale on the task's own change, by content, and not on knowledge, specs or a commit of the reviewed content", async (t) => {
  const dir = await plain(t);
  writeFile(dir, "work.txt", "work in progress\n");
  assert.equal((await sign(dir)).code, 0);

  // A tracked file edited, and a new untracked file: both are the task's change.
  append(dir, "AGENTS.md", "# edited\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.equal(c.out, `receipt: stale (diff, reviewed ${DAY})`);
  git(dir, "checkout", "--", "AGENTS.md");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "untracked.txt", "new\n");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
  fs.rmSync(path.join(dir, "untracked.txt"));

  // The task's own knowledge and specs are written after the review (consolidation): not a change to review.
  writeFile(dir, ".ai/knowledge/domains/foo/OVERVIEW.md", "x\n");
  writeFile(dir, ".ai/specs/bar/roadmap.md", "x\n");
  assert.equal((await check(dir)).out, "receipt: current");

  // Committing the reviewed content changes nothing; amending it to other content does.
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "commit the reviewed content");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "work.txt", "different content\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "amended", "--amend");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
});
