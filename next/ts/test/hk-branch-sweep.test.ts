// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK4: what the branch sweep of a housekeeping run
// does with origin and with the branches Jig made (adr-20261007-a-merged-branch-leaves-with-its-work): origin is written to only where
// a push right allows it, a branch another open pull request is stacked on stays, a user's `fetch.prune` does not take the upstream the
// local delete needs, and which branches are Jig's to delete follows the branch template and the task records. The port's own functions
// that bash tests called directly (`jig_branch_is_jigs`, `jig_branch_deletable`, `_hk_forge_state`) are asked here as the port has them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchDeletable, branchIsJigs, recordedBranches } from "../src/core/housekeeping/branches.ts";
import { forgeState } from "../src/core/housekeeping/remote.ts";
import type { RemoteWorld } from "../src/core/housekeeping/remote.ts";
import { ctxOf, recordBranch, setLocal } from "./hk-branch-helpers.ts";
import { fixtureTask, hkPlainProject, housekeeping, outOf, ghStub } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { branchOff, hasBranch, squashOrigin, tabs } from "./hk-tree-helpers.ts";
import { git } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const merged = (head: string, oid: string): string => tabs(head, "main", "MERGED", oid);
const tipOf = (dir: string, b: string): string => git(dir, "rev-parse", b).trim();

/** A plain project with a squash-merged branch task/sq on a bare origin, committed as the bash tests' `git add -A; git commit` did. */
function squashed(t: Parameters<typeof hkPlainProject>[0]): { dir: string; remote: string; c: Clock; tip: string } {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  return { dir, remote, c, tip: tipOf(dir, "task/sq") };
}

// --- a template with nothing before {id} -------------------------------------------------------------------------------------------

test("a merged branch a task recorded under a bare id template is deleted and one with no record is not", async (t) => {
  // Under a template with nothing before {id}, a merged branch goes only when a task record says Jig made it; the record of a task purged
  // in this run has just moved to trash and still counts.
  const dir = hkPlainProject(t);
  setConfig(dir, "git.branch_template", "{id}");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init snapshot");
  const c = new Clock();
  branchOff(c, dir, "T-9");
  branchOff(c, dir, "T-8");
  fixtureTask(dir, "T-9", "T-9", "consolidated");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch T-9"), outOf(r));
  assert.ok(!hasBranch(dir, "T-9"), "the recorded branch T-9 is still here");
  assert.ok(hasBranch(dir, "T-8"), "T-8 has no record and was deleted");
  assert.ok(hasBranch(dir, "main"), "main was deleted");
});

// --- which right lets a run write to origin --------------------------------------------------------------------------------------

test("below agent.git push a run never writes to origin and the local branch still goes", async (t) => {
  // origin is shared: below agent.git push housekeeping never writes to it, and the local branch still goes.
  const { dir, remote, tip } = squashed(t);
  setLocal(dir, "agent.git", "none");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch task/sq"), outOf(r));
  assert.ok(!outOf(r).includes("on origin"), outOf(r));
  assert.ok(hasBranch(remote, "task/sq"), "origin's branch was deleted below agent.git push");
});

test("an unattended run that may push under autopilot.git leaves no branch on origin", async (t) => {
  // autopilot.git is a push right of its own: an unattended run that pushed under it leaves a branch on origin that agent.git alone would
  // never sweep.
  const { dir, remote, tip } = squashed(t);
  setLocal(dir, "agent.git", "commit");
  setLocal(dir, "autopilot.git", "push");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("on origin"), outOf(r));
  assert.ok(!hasBranch(remote, "task/sq"), "origin's branch stayed with autopilot.git push");
});

test("a task shipped under agent.git_staging push leaves no branch on origin", async (t) => {
  // agent.git_staging is a push right as well: a task shipped under it leaves its branch on origin.
  const { dir, remote, tip } = squashed(t);
  setLocal(dir, "agent.git", "none");
  setLocal(dir, "agent.git_staging", "push");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("on origin"), outOf(r));
  assert.ok(!hasBranch(remote, "task/sq"), "origin's branch stayed with agent.git_staging push");
});

test("with neither git level at push a run leaves origin alone", async (t) => {
  const { dir, remote, tip } = squashed(t);
  setLocal(dir, "agent.git", "commit");
  setLocal(dir, "autopilot.git", "commit");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!outOf(r).includes("on origin"), outOf(r));
  assert.ok(hasBranch(remote, "task/sq"), "origin's branch was deleted below push");
});

// --- what keeps a branch -------------------------------------------------------------------------------------------------------

test("a branch another open pull request is stacked on is kept here and on origin", async (t) => {
  // A pull request stacked on the branch is open: the branch is its base, and stays.
  const { dir, remote, tip } = squashed(t);
  const { o } = ghStub(t, () => [tabs("task/next", "task/sq", "OPEN", "abc"), merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(hasBranch(dir, "task/sq"), "the base of an open pull request was deleted");
  assert.ok(hasBranch(remote, "task/sq"), "origin's branch was deleted");
});

test("a user's fetch.prune does not take the upstream the local delete needs", async (t) => {
  // A user's fetch.prune must not take the upstream `-d` needs before the sweep.
  const { dir, remote, tip } = squashed(t);
  git(dir, "config", "fetch.prune", "true");
  git(remote, "update-ref", "-d", "refs/heads/task/sq");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch task/sq"), outOf(r));
  assert.ok(!git(dir, "branch", "-r").includes("origin/task/sq"), "the stale origin/ ref was left behind");
});

test("the branch a kept task is based on is kept, merged or not", async (t) => {
  // A task cut from another task's branch (ADR-0026) keeps that branch as its base, merged or not.
  const dir = hkPlainProject(t);
  const c = new Clock();
  branchOff(c, dir, "task/a");
  branchOff(c, dir, "task/b", "none");
  fixtureTask(dir, "b", "task/b", "active", "base_branch:task/a");

  await housekeeping(dir);
  assert.ok(hasBranch(dir, "task/a"), "the base of a kept task was deleted");
});

test("a dry run names the origin deletion only where a run would make it", async (t) => {
  const { dir, remote, tip } = squashed(t);
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const first = await housekeeping(dir, ["--dry-run"], o);
  assert.ok(outOf(first).includes("would delete branch task/sq"), outOf(first));
  assert.ok(outOf(first).includes("would delete branch task/sq on origin"), outOf(first));
  assert.ok(hasBranch(remote, "task/sq"), "a dry run deleted origin's branch");

  setLocal(dir, "housekeeping.fetch", "false");
  const second = await housekeeping(dir, ["--dry-run"], o);
  assert.ok(outOf(second).includes("would delete branch task/sq"), outOf(second));
  assert.ok(!outOf(second).includes("on origin"), outOf(second));
});

// --- the port's own decisions: the functions bash tests called directly ----------------------------------------------------------

test("only the branches Jig makes are Jig's, by name and by the branch template", (t) => {
  const dir = hkPlainProject(t);
  const ctx = ctxOf(dir);
  for (const b of ["task/T-1", "jig/upgrade-0.23.0", "jig/upgrade-0.23.0-2", "finish/idea-x", "close/idea-x"]) assert.ok(branchIsJigs(ctx, b), `${b} should be Jig's`);
  for (const b of ["main", "epic/idea-x", "spec/idea-x", "feature/x", "task/", "task/a/b", "finish/", "close/", "jig/upgrade-", "T-1"]) assert.ok(!branchIsJigs(ctx, b), `${b} should not be Jig's`);
  // The template decides a task branch's name; one with nothing before {id} would call every id-shaped branch Jig's, so it names none.
  setConfig(dir, "git.branch_template", "work/{id}-x");
  assert.ok(branchIsJigs(ctx, "work/T-1-x"), "work/T-1-x should be Jig's under work/{id}-x");
  assert.ok(!branchIsJigs(ctx, "task/T-1"), "task/T-1 is not Jig's under work/{id}-x");
  setConfig(dir, "git.branch_template", "{id}");
  assert.ok(!branchIsJigs(ctx, "T-1"), "a template without a prefix names no branch as Jig's");
});

/** `jig_branch_deletable` with a fresh read of the task records, as the bash helper did. */
const deletable = (dir: string, b: string): boolean => branchDeletable(ctxOf(dir), b, () => recordedBranches(ctxOf(dir)));

test("under a bare id template a branch is deletable only when a task record names it by its own id", (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "git.branch_template", "{id}");
  assert.ok(!deletable(dir, "T-1"), "T-1 with no task record is not deletable");
  recordBranch(dir, "T-1", "T-1");
  assert.ok(deletable(dir, "T-1"), "T-1 recorded by its workspace should be deletable");
  recordBranch(dir, "T-2", "T-2", "trash");
  assert.ok(deletable(dir, "T-2"), "T-2 recorded only in trash should be deletable");
  // A trash directory's collision suffix is not part of the id.
  recordBranch(dir, "T-3-2", "T-3", "trash");
  assert.ok(deletable(dir, "T-3"), "T-3 recorded by trash dir T-3-2 should be deletable");
  // The record must name the branch the template gives its own id.
  recordBranch(dir, "T-4", "main");
  assert.ok(!deletable(dir, "main"), "the base branch is never deletable");
  recordBranch(dir, "T-5", "other-name");
  assert.ok(!deletable(dir, "other-name"), "a branch not named after its task is not deletable");
  recordBranch(dir, "T-6", "feature/x");
  assert.ok(!deletable(dir, "feature/x"), "feature/x recorded by T-6 is not deletable");
  recordBranch(dir, "main", "main");
  assert.ok(!deletable(dir, "main"), "main recorded under its own name is still not deletable");
  assert.ok(!deletable(dir, "T-7"), "T-7 has no record");
});

test("with git.branch_per_task off a task record never makes a branch deletable", (t) => {
  // A record then names the branch the person was on, not one Jig cut.
  const dir = hkPlainProject(t);
  setConfig(dir, "git.branch_template", "{id}");
  recordBranch(dir, "T-6", "T-6");
  setConfig(dir, "git.branch_per_task", "false");
  assert.ok(!deletable(dir, "T-6"), "T-6 is not deletable with git.branch_per_task false");
  setConfig(dir, "git.branch_per_task", "true");
  assert.ok(deletable(dir, "T-6"), "T-6 should be deletable with git.branch_per_task true");
});

test("under a prefixed template the name decides and a record does not widen it", (t) => {
  const dir = hkPlainProject(t);
  assert.ok(deletable(dir, "task/T-1"), "task/T-1 should be deletable without a record");
  assert.ok(deletable(dir, "jig/upgrade-1.0.0"), "an upgrade branch should be deletable");
  assert.ok(!deletable(dir, "T-1"), "T-1 is not deletable under task/{id}");
  // A record does not widen the rule when the template has a prefix.
  recordBranch(dir, "T-1", "T-1");
  assert.ok(!deletable(dir, "T-1"), "a record is not enough under task/{id}");
  assert.ok(!deletable(dir, "main"), "main is never deletable");
});

test("the forge's answer is read to its end and the newest row of a branch and base is the state", () => {
  // `_hk_forge_state` on a list far past the pipe buffer with the task's pull request first: the first row (the newest answer), not the
  // last one, is the state, and a branch the list does not hold is no answer. The port reads the rows in-process, with no pipe to break.
  const prs: string[][] = [["task/a", "main", "open"], ["task/a", "main", "merged"]];
  for (let i = 1; i <= 4000; i++) prs.push([`zz-filler-${String(i).padStart(4, "0")}-with-a-long-name-to-fill-the-pipe-buffer`, "main", "merged"]);
  const w: RemoteWorld = { defaultBase: "main", forgeKind: "github", prs, stagingBranch: "", baseLog: [] };
  for (let round = 0; round < 5; round++) assert.equal(forgeState(w, "task/a", "main"), "open");
  assert.equal(forgeState(w, "task/none", "main"), "");
  assert.equal(forgeState(w, "zz-filler-4000-with-a-long-name-to-fill-the-pipe-buffer", "main"), "merged");
});
