// `jig task receipt --stage`: the review receipt a reviewer signs, written through the core (convention-test-layers, layer 2).
// Moved from task-receipt.test.ts. The behaviour rests on adr-20260921-review-receipt-pins-what-was-reviewed and
// adr-20261003-receipt-pins-what-the-review-read. Reading it back is receipt-check-diff, -edits, -context, -pins and -worktree.test.ts, the gates are receipt-gates.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { DAY, RECEIPT, check, receipt, receiptKey, receiptRepo, receiptText, sign, stateValue } from "./receipt-kit.ts";

const withGlobals = receiptRepo({ globals: true });
const plain = receiptRepo();

test("a receipt writes every key, pinned to the task's own change, and prints the same text", async (t) => {
  const dir = await withGlobals(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "# design\n");
  const baseCommit = stateValue(dir, "base_commit");

  const r = await sign(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^stage: review$/m);
  assert.equal(r.out, receiptText(dir));
  const keys = receiptText(dir)
    .split("\n")
    .map((l) => /^([a-z_]+):/.exec(l)?.[1])
    .filter((k) => k !== undefined && k !== "context_doc");
  assert.deepEqual(keys, ["stage", "stages", "reviewed_at", "tree", "diff", "context", "merge_base", "base_commit", "head", "design", "findings", "review_session", "signed_at"]);
  assert.equal(receiptKey(dir, "reviewed_at"), DAY);
  assert.equal(receiptKey(dir, "base_commit"), baseCommit);
  assert.equal(receiptKey(dir, "findings"), "-");
  assert.notEqual(receiptKey(dir, "design"), "-");
  assert.notEqual(receiptKey(dir, "diff"), "");
  assert.notEqual(receiptKey(dir, "context"), "");
  // The merge base is a commit: the one the task's branch left its base at.
  const mb = receiptKey(dir, "merge_base") as string;
  assert.equal(git(dir, "cat-file", "-t", mb).trim(), "commit");
  assert.equal(mb, git(dir, "merge-base", "HEAD", "main").trim());
  assert.equal(receiptKey(dir, "head"), git(dir, "rev-parse", "HEAD").trim());

  // A re-review under another stage replaces the stage and keeps the stages it was written for.
  const again = await sign(dir, "architecture-review");
  assert.equal(again.code, 0, again.err);
  assert.equal(receiptKey(dir, "stage"), "architecture-review");
  assert.equal(receiptKey(dir, "stages"), "review,architecture-review");
  assert.ok(!/^stage: review$/m.test(receiptText(dir)));
});

test("a receipt reads through a throwaway index: what is staged stays staged, byte for byte", async (t) => {
  const dir = await plain(t);
  writeFile(dir, "staged.txt", "staged\n");
  git(dir, "add", "staged.txt");
  const cached = git(dir, "diff", "--cached", "--name-only");
  const index = git(dir, "ls-files", "-s");
  const r = await sign(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), cached);
  assert.equal(git(dir, "ls-files", "-s"), index);
});

test("a receipt refuses a task whose branch is checked out nowhere, and --check counts the unreadable tree as changed", async (t) => {
  const dir = await plain(t);
  git(dir, "checkout", "-q", "main");
  const r = await sign(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /task receipt: task\/T-1 is not checked out in any worktree; review the task where its branch is/);
  assert.equal(fs.existsSync(path.join(dir, RECEIPT)), false);

  git(dir, "checkout", "-q", "task/T-1");
  assert.equal((await sign(dir)).code, 0);
  git(dir, "checkout", "-q", "main");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
});

test("a receipt refuses an unknown task, a missing stage or value, a bad stage or argument, and options that exclude each other", async (t) => {
  const dir = await plain(t);
  const refuse = async (args: readonly string[], message: RegExp): Promise<void> => {
    const r = await receipt(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, message);
  };
  await refuse(["nope", "--stage", "review"], /task receipt: unknown task: nope/);
  await refuse(["T-1"], /usage: jig task receipt/);
  await refuse(["T-1", "--stage"], /task receipt: --stage requires a value/);
  await refuse(["T-1", "--stage", "bogus"], /task receipt: invalid stage: bogus \(expected review\|architecture-review\)/);
  await refuse(["T-1", "--bogus"], /task receipt: unknown argument: --bogus/);
  await refuse(["T-1", "--check", "--stage", "review"], /task receipt: --stage and --check are mutually exclusive/);
  await refuse(["T-1", "--since-review", "--stage", "review"], /--since-review takes no --stage or --check/);
  await refuse(["T-1", "--since-review", "--check"], /--since-review takes no --stage or --check/);
  await refuse(["T-1", "--check", "--format", "paths"], /--format goes with --since-review/);
  assert.equal(fs.existsSync(path.join(dir, RECEIPT)), false);
});
