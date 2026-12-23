// What `jig task ship` commits of the index (convention-test-layers, layer 2): at commit only what is staged is committed and what the
// index leaves out is named; at merge an index that leaves a change out is refused naming it, `--partial` takes what is staged and
// names the rest, a draft is never refused for it. Nothing leaves the machine in this phase. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20261029-task-ship-stages-tracked-changes-and-refuses-new-files.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, shipRun, commitPhase, leaveOut, refusedCommit, sentNothing } from "./ship-kit.ts";

const direct = landBase("direct");

test("at commit only what is staged is committed and what the index leaves out is named; nothing is pushed", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "commit");
  writeFile(dir, "untouched.txt", "not staged\n");
  leaveOut(dir);
  const r = shipRun(t, dir);
  const res = await r.ship();
  assert.equal(res.rc, 0, res.all);
  has(res.out, "committed ");
  has(res.out, "stopped at commit: push is the human's");
  lacks(res.out, "pushed ");
  has(res.err, "not part of this commit");
  has(res.err, ".ai/config.yaml");
  has(res.err, "untouched.txt");
  lacks(res.all, "msg.txt");
  assert.equal(git(dir, "status", "--porcelain", "--", "ship.txt"), "");
  has(git(dir, "status", "--porcelain", "--", ".ai/config.yaml"), " M .ai/config.yaml");
  has(git(dir, "status", "--porcelain", "--", "untouched.txt"), "?? untouched.txt");
  sentNothing(dir, r);
});

test("at merge an index that leaves a change out is refused naming it; --partial takes what is staged and names the rest; a draft is never refused for it", async (t) => {
  const dir = await direct(t);
  const before = headOf(dir);

  // A new file nobody staged.
  writeFile(dir, "forgotten.txt", "forgotten\n");
  let { run, message } = await refusedCommit(t, dir);
  has(message, "forgotten.txt");
  assert.equal(headOf(dir), before, "nothing may be committed");
  sentNothing(dir, run);
  fs.rmSync(path.join(dir, "forgotten.txt"));

  // A tracked change nobody staged.
  leaveOut(dir);
  ({ run, message } = await refusedCommit(t, dir));
  has(message, "this commit would merge without these changes:");
  has(message, ".ai/config.yaml");
  has(message, "--partial");
  lacks(message, "msg.txt");
  assert.equal(headOf(dir), before, "nothing may be committed");
  sentNothing(dir, run);
  assert.equal(git(dir, "diff", "--cached", "--name-only").trim(), "ship.txt", "the index stays as the caller left it");

  // --partial: what is staged is committed, the rest named.
  run = await commitPhase(t, dir, "--partial");
  has(run.out(), "committed ");
  has(run.err(), "not part of this commit");
  has(run.err(), ".ai/config.yaml");
  lacks(run.out() + run.err(), "would merge without");
  assert.equal(git(dir, "show", "--name-only", "--format=", "HEAD").trim(), "ship.txt");

  // A draft: the same index, committed and named, with no refusal.
  writeFile(dir, "second.txt", "second\n");
  git(dir, "add", "second.txt");
  run = await commitPhase(t, dir, "--draft");
  lacks(run.out() + run.err(), "would merge without");
  has(run.out(), "committed ");
  has(run.err(), "not part of this commit");
  assert.equal(git(dir, "show", "--name-only", "--format=", "HEAD").trim(), "second.txt");
});
