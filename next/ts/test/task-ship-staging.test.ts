// `jig task ship` and `jig task land` on the staging flow keep a task branch clean of staging: a merge of staging into it is
// refused at every level (before the commit by the ship, and by the land), a merge of the base or of a clean task branch is
// not, and a branch cut from or rebased onto staging, a feature branch another task merged and a dependency nested too deep
// are each named (adr-20261111-in-the-staging-flow-a-task-ships-into-the-staging-branch). Moved from tests/task.t.sh (task
// bash-tests-to-ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];

/** The pull request was opened into `branch`. */
const assertPrBase = (s: Ship, branch: string): void => assert.ok(s.stub.createArgv?.includes(`--base\n${branch}\n`), s.stub.createArgv);

/** Another task landed on staging by a merge commit, fetched. */
function stagingWithALanding(s: Ship): void {
  s.depBranch("task/T-9", "nine.txt");
  s.landOnStaging("task/T-9");
}

/** A commit on main that the task's branch then merges (`main: released work`). */
function releasedWork(s: Ship): void {
  s.git("reset", "-q");
  s.git("checkout", "-q", "main");
  fs.writeFileSync(path.join(s.dir, "base.txt"), "base\n");
  s.git("add", "base.txt");
  s.git("commit", "-q", "-m", "main: released work");
  s.git("push", "-q", "origin", "main");
  s.git("checkout", "-q", "task/T-1");
}

const head = (s: Ship): string => s.git("rev-parse", "HEAD").trim();

test("a merge of staging into the task branch is refused by the ship before the commit, and by the land", async (t) => {
  let s = await shipSetup(t, "commit");
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "origin/staging");
  s.stageChange();
  const merge = head(s);

  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(
    r.all.includes(
      `task ship: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch (${merge}). A task branch stays clean until it reaches main: only main and clean task branches may be merged into it. Rebuild it without that merge (its own commits on main) and ship again; a conflict with staging is resolved on staging when the task lands`,
    ),
    r.all,
  );
  assert.equal(head(s), merge);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "nothing pushed");

  s = await shipSetup(t, "pr");
  s.stub.review = "APPROVED|APPROVED";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git", "merge");
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.git("merge", "-q", "--no-ff", "--no-edit", "origin/staging");
  s.git("push", "-q", "origin", "task/T-1");
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task land: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a merge of the base, in progress or committed, and of a clean task branch already on staging are taken", async (t) => {
  let s = await shipSetup(t, "pr");
  releasedWork(s);
  s.git("merge", "-q", "--no-ff", "--no-edit", "main");
  s.stageChange();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("carries"), r.all);
  assertPrBase(s, "staging");

  s = await shipSetup(t, "pr");
  releasedWork(s);
  s.git("merge", "-q", "--no-ff", "--no-commit", "main");
  s.git("add", "ship.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("carries"), r.all);
  assert.ok(r.out.includes("committed "), r.out);
  assertPrBase(s, "staging");

  // A clean task branch may be merged into a task branch, even when its commits are on staging already.
  s = await shipSetup(t, "pr");
  s.depBranch("task/T-2", "dep.txt");
  s.landOnStaging("task/T-2");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/T-2");
  s.stageChange();
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("carries"), r.all);
  assertPrBase(s, "staging");
});

test("a dependency is judged at the commit that was merged, and the task's own commits already on staging stay its own", async (t) => {
  let s = await shipSetup(t, "pr");
  s.depBranch("task/T-2", "dep.txt");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/T-2");
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.onBranch("task/T-2", (wt) => git(wt, "merge", "-q", "--no-ff", "--no-edit", "origin/staging"));
  s.git("push", "-q", "origin", "task/T-2");
  s.stageChange();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("carries"), r.all);

  // The shared walk: a branch whose own commits already landed on staging carries nothing of it.
  s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.git("commit", "-q", "-m", "T-1: work");
  s.git("push", "-q", "origin", "task/T-1");
  s.landOnStaging("task/T-1");
  fs.writeFileSync(path.join(s.dir, "fix.txt"), "fix\n");
  s.git("add", "fix.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("carries"), r.all);
});

test("a merged feature branch, and a task branch that carries or is cut from staging or a feature branch, are refused naming what was merged", async (t) => {
  // A merged feature branch.
  let s = await shipSetup(t, "pr");
  s.depBranch("feature/x", "feature.txt");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "feature/x");
  s.stageChange();
  const merge = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`task ship: task/T-1 carries 1 commit(s) that main does not have, through a merge of feature/x into the branch (${merge}).`), r.all);
  assert.equal(head(s), merge);

  // A task branch that itself carries staging.
  s = await shipSetup(t, "pr");
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.depBranch("task/T-3", "dep.txt");
  s.onBranch("task/T-3", (wt) => git(wt, "merge", "-q", "--no-ff", "--no-edit", "origin/staging"));
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/T-3");
  s.stageChange();
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of task/T-3, which itself carries staging into the branch"), r.all);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "nothing pushed");

  // A task branch cut from a feature branch.
  s = await shipSetup(t, "pr");
  s.depBranch("feature/x", "feature.txt");
  s.withWorktree({ from: "feature/x", newBranch: "task/T-4" }, (wt) => {
    fs.writeFileSync(path.join(wt, "four.txt"), "four\n");
    git(wt, "add", "four.txt");
    git(wt, "commit", "-q", "-m", "T-4");
  });
  s.git("push", "-q", "origin", "task/T-4");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/T-4");
  s.stageChange();
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of task/T-4, which itself is cut from feature/x into the branch"), r.all);

  // A dependency nested too deep.
  s = await shipSetup(t, "pr");
  let prev = "";
  for (let i = 1; i <= 6; i++) {
    s.depBranch(`task/n${i}`, `n${i}.txt`);
    if (prev !== "") {
      s.onBranch(`task/n${i}`, (wt) => git(wt, "merge", "-q", "--no-ff", "--no-edit", prev));
      s.git("push", "-q", "origin", `task/n${i}`);
    }
    prev = `task/n${i}`;
  }
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/n6");
  s.stageChange();
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of task/n6, which itself is nested too deep to judge into the branch"), r.all);
});

test("a branch cut from or rebased onto staging is not clean, and staging held by a miscut task branch is refused for what it is", async (t) => {
  let s = await shipSetup(t, "pr");
  stagingWithALanding(s);
  s.git("reset", "-q");
  s.git("reset", "-q", "--hard", "origin/staging");
  s.stageChange();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: task/T-1 is cut from staging, not main:"), r.all);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "nothing pushed");

  s = await shipSetup(t, "pr");
  s.git("commit", "-q", "-m", "T-1: ship.txt");
  stagingWithALanding(s);
  s.git("rebase", "-q", "origin/staging");
  fs.writeFileSync(path.join(s.dir, "more.txt"), "more\n");
  s.git("add", "more.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: task/T-1 is cut from staging, not main:"), r.all);

  // The reviewer's probe: a task branch cut from staging on origin does not make staging a clean dependency.
  s = await shipSetup(t, "pr");
  s.git("commit", "-q", "-m", "T-1: ship.txt");
  stagingWithALanding(s);
  s.withWorktree({ from: "origin/staging", newBranch: "task/miscut" }, (wt) => {
    fs.writeFileSync(path.join(wt, "miscut.txt"), "miscut\n");
    git(wt, "add", "miscut.txt");
    git(wt, "commit", "-q", "-m", "miscut");
  });
  s.git("push", "-q", "origin", "task/miscut");
  s.git("merge", "-q", "--no-ff", "--no-commit", "origin/staging");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of staging into the branch (the merge in progress, not committed yet)"), r.all);
  s.git("merge", "--abort");
  s.git("merge", "-q", "--no-ff", "--no-edit", "task/miscut");
  fs.writeFileSync(path.join(s.dir, "more.txt"), "more\n");
  s.git("add", "more.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of task/miscut, which itself is cut from staging into the branch"), r.all);
});

test("a feature branch another task merged stays a feature branch, whatever it did since, or whether origin still has it", async (t) => {
  let s = await shipSetup(t, "pr");
  s.depBranch("feature/x", "feature.txt");
  const old = s.git("rev-parse", "feature/x").trim();
  s.taskMerging("task/T-5", "feature/x");
  s.onBranch("feature/x", (wt) => {
    fs.writeFileSync(path.join(wt, "later.txt"), "later\n");
    git(wt, "add", "later.txt");
    git(wt, "commit", "-q", "-m", "feature/x: later");
  });
  s.git("push", "-q", "origin", "feature/x");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", old);
  s.stageChange();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of feature/x into the branch"), r.all);
  assert.ok(!r.all.includes("T-5"), r.all);

  s = await shipSetup(t, "pr");
  s.depBranch("feature/x", "feature.txt");
  s.taskMerging("task/T-5", "feature/x");
  s.git("push", "-q", "origin", "--delete", "feature/x");
  try {
    s.git("branch", "-q", "-d", "-r", "origin/feature/x"); // newer git has removed it with the push
  } catch {
    // nothing left to remove
  }
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "feature/x");
  s.stageChange();
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of feature/x into the branch"), r.all);
  assert.ok(!r.all.includes("T-5"), r.all);
});

test("a merge of staging in progress, committed or not, even a resolved one, is refused with nothing committed, pushed or opened", async (t) => {
  let s = await shipSetup(t, "pr");
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-commit", "origin/staging");
  s.git("add", "ship.txt");
  let before = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(
    r.all.includes("task ship: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch (the merge in progress, not committed yet)"),
    r.all,
  );
  assert.equal(head(s), before);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "nothing pushed");
  assert.equal(s.stub.createArgv, undefined);

  s = await shipSetup(t, "pr");
  s.git("commit", "-q", "-m", "T-1: ship.txt");
  s.stagingCommit("ship.txt", "staging change");
  s.git("fetch", "-q", "origin");
  try {
    s.git("merge", "-q", "--no-ff", "origin/staging");
  } catch {
    // the conflict is the point
  }
  fs.writeFileSync(path.join(s.dir, "ship.txt"), "ship change\nstaging change\n");
  s.git("add", "ship.txt");
  before = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(
    r.all.includes("task ship: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch (the merge in progress, not committed yet)"),
    r.all,
  );
  assert.equal(head(s), before);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "nothing pushed");
  assert.equal(s.stub.createArgv, undefined);
});
