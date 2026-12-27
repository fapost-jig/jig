// What `jig task ship` does for a round taken on the branch of an open pull request (`task start --on-branch`; task
// review-round-on-open-pr, layer 2): it sends to that pull request's base and never redirects into the staging branch, its git
// level answers to where the pull request goes, and a branch already in its base is refused before anything is committed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { git } from "./kit.ts";
import { landBase, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto } from "./ship-adopted-kit.ts";
import { headOf, prepared, shipRun } from "./ship-kit.ts";

/** The staging flow's base project (T-1 started, `ship.txt` staged), turned into a round: the branch has a commit of the pull request already, and the task took it. */
const staging = landBase("unshipped");

function round(dir: string, prInto: string): void {
  // The pull request's own work, committed on the branch; `ship.txt` stays staged as the round's change.
  writeFile(dir, "pr.txt", "the pull request\n");
  git(dir, "add", "pr.txt");
  git(dir, "commit", "-q", "-m", "the pull request's work", "--", "pr.txt");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `branch_adopted: 2026-12-26T00:00:00Z\n${prInto === "" ? "" : `pr_into: ${prInto}\n`}$1`));
}

test("a round on the staging flow sends into the pull request's base, not into staging, and says so", async (t) => {
  const dir = await staging(t);
  round(dir, "main");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const { f } = await prepared(run);
  assert.equal(f.base, "main");
  assert.equal(f.staging, "");
  assert.equal(f.land, "");
  has(run.out(), "is a round on task/T-1; it ships into main");
  assert.ok(!run.out().includes("goes into staging"), run.out());
});

test("the git level of a round answers to where its pull request goes: agent.git into the base, agent.git_staging into staging", async (t) => {
  const dir = await staging(t);
  round(dir, "");
  localSet(dir, "agent.git", "pr");
  localSet(dir, "agent.git_staging", "push");
  // No recorded base: the task's own base (main) is where it goes, so agent.git decides, not the staging level.
  const first = shipRun(t, dir);
  openInto(first.stub, "main");
  const a = await prepared(first);
  assert.equal(a.f.level, "pr");
  assert.equal(a.f.key, "agent.git");
  // A round recorded to go into staging answers to the staging level, and still does not run the staging flow.
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `pr_into: staging\n$1`));
  const second = shipRun(t, dir);
  openInto(second.stub, "staging");
  const b = await prepared(second);
  assert.equal(b.f.level, "push");
  assert.equal(b.f.key, "agent.git_staging");
  assert.equal(b.f.staging, "");
  assert.equal(b.f.base, "staging");
});

test("a branch already in its base is refused before the commit: its pull request is merged, so there is no round", async (t) => {
  const dir = await staging(t);
  // No commit of the pull request: the branch is where main is, so everything it has is in the base.
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `branch_adopted: 2026-12-26T00:00:00Z\npr_into: main\n$1`));
  const before = headOf(dir);
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "is already in main");
  has(r.all, "Nothing was committed");
  assert.equal(headOf(dir), before);
});
