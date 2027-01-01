// What a rename of `git.base_branch` does not get past a ship: an epic on the staging flow, and the check of a release's
// notes (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { configSet, landBase, localSet, refusal, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, originHas, prepared, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");
const release = landBase("release");

/** T-1 with its work committed and `epic/x` merged into its branch. */
function carryEpic(dir: string): void {
  git(dir, "commit", "-q", "-m", "the task's work", "--", "ship.txt");
  git(dir, "checkout", "-q", "main");
  writeFile(dir, ".ai/specs/x/spec.md", "# X\n");
  writeFile(dir, ".ai/specs/x/roadmap.md", "# Roadmap: x\n");
  git(dir, "add", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "spec x", "--", ".ai/specs/x");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "-b", "epic/x");
  writeFile(dir, "epic.txt", "epic work\n");
  git(dir, "add", "epic.txt");
  git(dir, "commit", "-q", "-m", "epic work", "--", "epic.txt");
  git(dir, "push", "-q", "origin", "epic/x");
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge the epic", "epic/x");
}

test("a task that only renames the base branch and carries an epic is refused before the commit", async (t) => {
  const dir = await staging(t);
  carryEpic(dir);
  configSet(dir, "git.base_branch", "develop");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: T-1 carries epic/x and changes git.base_branch, which would take the epic past staging.");
  has(r.all, "Nothing was committed.");
  assert.equal(headOf(dir), before);
  assert.equal(run.stub.createArgv, undefined);
});

test("a task that turns the staging flow off and renames the base branch does not take an epic past staging", async (t) => {
  const dir = await staging(t);
  carryEpic(dir);
  configSet(dir, "git.flow", "direct");
  configSet(dir, "git.base_branch", "develop");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: T-1 carries epic/x and changes the git flow, which would take the epic past staging.");
  assert.equal(headOf(dir), before);
  assert.equal(run.stub.createArgv, undefined);
});

test("a release that renames the base branch still has its notes checked", async (t) => {
  const dir = await release(t);
  rewriteState(dir, (x) => x.replace(/^notes_through:.*\n/m, ""));
  configSet(dir, "git.base_branch", "develop");
  git(dir, "add", ".ai/config.yaml");
  localSet(dir, "agent.git", "pr");
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run);
  await sh.commit(f, m);
  has((await refusal(sh.send(f, m))).message, "not sent: this change raises the version");
  assert.ok(!originHas(dir, "task/T-1"));
});
