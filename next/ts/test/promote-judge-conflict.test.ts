// `judgePromotion` and the conflict of the task branch with the base (convention-test-layers, layer 2): the trial merge is a
// person's to resolve and leaves no trace in the checkout, a resolution `rerere` knows does not hide it, an open promotion's
// link is kept, and the merge of the base a person resolved is the tip to push. Moved from task-promote.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { gitTry, Hist, has, judged, PR5, PromoForge, promoteBase, remoteRef, rev } from "./promote-kit.ts";

const base = promoteBase("git");

/** `promote_conflict`: main changes shared.txt one way and T-1, landed on staging, another. */
function conflictWorld(dir: string): void {
  new Hist()
    .commit("main", "Main changes shared.txt", { "shared.txt": "main side\n" })
    .commit("task/T-1", "T-1 changes shared.txt", { "shared.txt": "task side\n" })
    .land("T-1", "task/T-1", "Land T-1 on staging", { "shared.txt": "task side\n" })
    .apply(dir);
}

/** The merge of the base a person makes in the task's checkout: resolved, and committed. */
function resolveMerge(dir: string): void {
  gitTry(dir, "merge", "-q", "origin/main");
  writeFile(dir, "shared.txt", "resolved\n");
  git(dir, "add", "shared.txt");
  git(dir, "commit", "-q", "--no-edit");
}

test("a conflict with the base is handed to a person and leaves no trace", async (t) => {
  const dir = await base(t);
  conflictWorld(dir);
  const before = remoteRef(dir, "refs/heads/task/T-1");
  const headBefore = rev(dir, "HEAD");
  const worktrees = git(dir, "worktree", "list").split("\n").length;
  const { j, p } = await judged(dir);
  assert.equal(j.kind, "conflict");
  if (j.kind !== "conflict") return;
  has(j.message, "task promote: task/T-1 conflicts with main in:");
  has(j.message, "  shared.txt");
  has(j.message, "Nothing was pushed. Merge main into the task branch");
  assert.equal(j.said, "", "no promotion is open");
  assert.equal(p.forge.createArgv, undefined);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), before);
  assert.equal(rev(dir, "HEAD"), headBefore);
  assert.equal(git(dir, "worktree", "list").split("\n").length, worktrees, "the trial merge's worktree must be gone");
  assert.ok(!fs.existsSync(path.join(dir, ".git", "MERGE_HEAD")));
  assert.equal(git(dir, "status", "--porcelain", "--untracked-files=no"), "");
});

// The person's rerere, with a resolution recorded and autoupdate on, would stage the conflicting path in the trial merge:
// the conflict is still named.
test("a conflict rerere has a resolution for is still named", async (t) => {
  const dir = await base(t);
  conflictWorld(dir);
  git(dir, "config", "rerere.enabled", "true");
  git(dir, "config", "rerere.autoupdate", "true");
  resolveMerge(dir);
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  const { j } = await judged(dir);
  assert.equal(j.kind, "conflict");
  if (j.kind !== "conflict") return;
  has(j.message, "task promote: task/T-1 conflicts with main in:");
  has(j.message, "  shared.txt");
});

// Run again with a promotion open, the conflict still prints its link.
test("a conflict on an open promotion keeps its link", async (t) => {
  const dir = await base(t);
  conflictWorld(dir);
  const forge = new PromoForge();
  forge.openMain = `${PR5}\n`;
  const { j } = await judged(dir, { forge });
  assert.equal(j.kind, "conflict");
  assert.equal(j.kind === "conflict" ? j.said : "", `pr ${PR5} (already open)\n`);
});

// The merge of the base a person resolved is pushed, and it is not the task's own work: the task stays on staging.
test("the resolved merge of the base is the tip to push, and the task stays on staging", async (t) => {
  const dir = await base(t);
  conflictWorld(dir);
  const osha = remoteRef(dir, "refs/heads/task/T-1");
  resolveMerge(dir);
  const { j } = await judged(dir);
  assert.equal(j.kind, "ok");
  if (j.kind !== "ok") return;
  assert.equal(j.push, true);
  assert.equal(j.tip, rev(dir, "HEAD"));
  assert.equal(j.osha, osha);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), osha, "the judgement sends nothing");
});
