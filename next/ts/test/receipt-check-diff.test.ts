// `jig task receipt --check`: none, current, and the task's change against a merge of the base.
// Through the core (convention-test-layers, layer 2); moved from task-receipt.test.ts. The behaviour rests on
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree) and adr-20260921-review-receipt-pins-what-was-reviewed.
// The files of `receipt-check-*` split one phase each so that each stays inside the time budget: a check costs about twenty git processes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { check, receiptRepo, sign, baseMoves } from "./receipt-kit.ts";

const plain = receiptRepo();

test("check says none without a receipt, current right after writing, and leaves what a merge of the base brought in out of the task's change", async (t) => {
  const dir = await plain(t);
  writeFile(dir, "work.txt", "the task work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "task work");
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: none" });
  assert.equal((await sign(dir)).code, 0);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });

  baseMoves(dir, () => writeFile(dir, "other.txt", "someone else\n"), "unrelated change on the base");
  assert.ok(fs.existsSync(path.join(dir, "other.txt")));
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  // The same merge, and the task's own file changes after the review.
  writeFile(dir, "work.txt", "the task work, changed\n");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff, reviewed/);
});

test("check goes stale when the base changes a file the task also edited: the review did not see the merged diff", async (t) => {
  const dir = await plain(t);
  baseMoves(dir, () => writeFile(dir, "shared.txt", "line one\nline two\nline three\n"), "a shared file on the base");
  writeFile(dir, "shared.txt", "line one\nline two\nline three\ntask line\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "task edit");
  assert.equal((await sign(dir)).code, 0);
  baseMoves(dir, () => writeFile(dir, "shared.txt", "base line\nline one\nline two\nline three\n"), "base edits the same file");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff, reviewed/);
});
