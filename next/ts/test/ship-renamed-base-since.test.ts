// A task started before the base branch was renamed still records the old name. On the staging flow a ship sends it there
// and leaves the merge to the human (core/task/basebranch.ts; layer 2). A task cut from another branch: ship-renamed-base-elsewhere.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { configSet, landBase, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { commitConfig, round, shipAtMerge } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

/** main's config names `develop` as the base branch, which is on origin; main is merged into task/T-1. */
function renamedSince(dir: string): void {
  git(dir, "checkout", "-q", "main");
  configSet(dir, "git.base_branch", "develop");
  commitConfig(dir);
  git(dir, "push", "-q", "origin", "main", "main:develop");
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge main", "main");
}

test("a task started when main was the base branch is sent into main and not merged", async (t) => {
  const dir = await staging(t);
  git(dir, "commit", "-q", "-m", "the task's work", "--", "ship.txt");
  renamedSince(dir);
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: T-1 was started when main was the base branch, which is develop now; its pull request goes into main, and merging it there is the human's");
  has(r.out, "not merged: on the staging flow a pull request into main is a promotion");
  lacks(r.out, "is cut from main");
  assert.equal(run.stub.mergeArgv, undefined);
});

test("a round into the branch that was the base when it was taken is not merged either", async (t) => {
  const dir = await staging(t);
  git(dir, "commit", "-q", "-m", "the task's work", "--", "ship.txt");
  round(dir, "main");
  rewriteState(dir, (x) => x.replace(/^base_commit:.*$/m, `base_commit: ${headOf(dir)}`));
  renamedSince(dir);
  writeFile(dir, "fix.txt", "the fix\n");
  git(dir, "add", "fix.txt");
  const { r, merged } = await shipAtMerge(t, dir, "main");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: on the staging flow a pull request into main is a promotion");
  assert.equal(merged, undefined);
});
