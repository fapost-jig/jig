// A ship at `agent.git: merge` on a project with one branch to merge into: the pull request is merged only on green CI at
// the shipped commit, and a merged branch leaves with its work — the checkout is put back on the base, the local branch
// and origin's are deleted (unless `git.delete_merged_branches` is off, the merge did not happen, or the branch is checked
// out in a worktree). Every reason not to merge leaves the pull request open and the ship at exit 0.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261007-a-merged-branch-leaves-with-its-work and
// adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci; the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { rawCacheRows } from "./hk-tree-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { linkScene } from "./task-worktree-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";

type T = { after(fn: () => void): void };

/** `mship_setup github`: the base flow on GitHub, the route done, a change staged, shipping at merge. */
const setup = (t: T, flow = ""): Promise<Ship> => shipSetup(t, "merge", flow);

const branch = (s: Ship): string => s.git("symbolic-ref", "--short", "HEAD").trim();
const hasLocal = (s: Ship, name: string): boolean => s.git("branch", "--list", name).trim() !== "";
const hasRemote = (s: Ship, name: string): boolean => s.originGit("branch", "--list", name).trim() !== "";

test("a merge puts the checkout back on main and deletes the branch here and on origin", async (t) => {
  const s = await setup(t);
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
  assert.ok(r.out.includes("task ship: back on main"), r.out);
  assert.ok(r.out.includes("task ship: deleted branch task/T-1"), r.out);
  assert.ok(r.out.includes("task ship: deleted branch task/T-1 on origin"), r.out);
  assert.equal(branch(s), "main");
  assert.ok(!hasLocal(s, "task/T-1"), "the local branch is still there");
  assert.ok(!hasRemote(s, "task/T-1"), "origin's branch is still there");
  // The forge cache already says merged, whatever housekeeping has not yet read.
  const row = rawCacheRows(s.dir)[0] ?? [];
  assert.deepEqual([row[0], row[1], row[2], row[3], row[6]], ["task/T-1", "main", "merged", "-", PR]);
});

test("a branch recorded under a bare {id} template is deleted too", async (t) => {
  const s = await setup(t, "git.branch_template: {id}");
  assert.equal(branch(s), "T-1");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: deleted branch T-1"), r.out);
  assert.equal(branch(s), "main");
  assert.ok(!hasLocal(s, "T-1"));
});

test("a squash merge, as the repository allows only that, still deletes the branch", async (t) => {
  const s = await setup(t);
  s.stub.repo = "false true true";
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.mergeArgv ?? "").includes("--squash"), s.stub.mergeArgv);
  assert.ok(r.out.includes("task ship: deleted branch task/T-1 on origin"), r.out);
  assert.equal(branch(s), "main");
  assert.ok(!hasLocal(s, "task/T-1"));
});

test("on GitLab a merge deletes the branch on origin too", async (t) => {
  const s = await setup(t);
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(s.stub.glabMergeArgv !== undefined, s.calls());
  assert.ok(r.out.includes("task ship: deleted branch task/T-1 on origin"), r.out);
  assert.ok(!hasLocal(s, "task/T-1"));
  assert.ok(!hasRemote(s, "task/T-1"));
});

test("with git.delete_merged_branches off a merge keeps the branch here and on origin", async (t) => {
  const s = await setup(t);
  s.local("git.delete_merged_branches", "false");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("merged "), r.out);
  assert.ok(!r.out.includes("deleted branch"), r.out);
  assert.equal(branch(s), "task/T-1");
  assert.ok(hasLocal(s, "task/T-1"), "the local branch was deleted");
  assert.ok(hasRemote(s, "task/T-1"), "origin's branch was deleted");
});

test("without a merge the branch stays: a failed check leaves it here and on origin", async (t) => {
  const s = await setup(t);
  s.stub.checks = "fail";
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: a check failed"), r.out);
  assert.ok(!r.out.includes("deleted branch"), r.out);
  assert.equal(branch(s), "task/T-1");
  assert.ok(hasRemote(s, "task/T-1"), "origin's branch was deleted");
});

test("a merge from a worktree keeps the branch, which is checked out there", linkScene, async (t) => {
  const s = await setup(t);
  // The change shipsetup staged is taken back: the worktree makes its own.
  s.git("reset", "-q");
  fs.rmSync(path.join(s.dir, "ship.txt"), { force: true });
  const started = await s.run("task", "start", "T-1", "--worktree");
  assert.equal(started.code, 0, started.all);
  const wt = started.out.trim().split("\n").pop() as string;
  fs.writeFileSync(path.join(wt, "ship.txt"), "ship change\n");
  git(wt, "add", "ship.txt");
  // The fake forge reads the commit of the pull request in the project's checkout; the shipped one is the worktree's.
  Object.defineProperty(s.stub, "head", { get: () => git(wt, "rev-parse", "HEAD").trim() });

  const r = await jig(wt, [...SHIP.slice(0, 3), "--message-file", path.join(s.dir, "msg.txt")], { env: s.env, forge: s.forge });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("merged "), r.out);
  assert.ok(r.out.includes("task ship: kept branch task/T-1: it is checked out in this worktree"), r.out);
  assert.ok(hasLocal(s, "task/T-1"), "the local branch was deleted");
  assert.ok(hasRemote(s, "task/T-1"), "origin's branch was deleted");
});

/** Each way the merge level declines to merge: the forge's answers, and the reason printed. */
const NOT_MERGED: ReadonlyArray<[string, (s: Ship) => void, string]> = [
  ["CI checked nothing: no check at all", (s) => (s.stub.checks = ""), "not merged: CI checked nothing"],
  ["CI checked nothing: only skipped checks ran", (s) => (s.stub.checks = "skipping"), "not merged: CI checked nothing"],
  ["a red check, whatever else passes or waits", (s) => (s.stub.checks = "pass\nfail\npending"), "not merged: a check failed"],
  ["checks that outlast agent.ci_timeout", (s) => (s.stub.checks = "pass\npending"), "not merged: the checks did not finish within 0 minutes (agent.ci_timeout)"],
  ["a draft pull request", (s) => (s.stub.draft = "true"), "not merged: the pull request is a draft"],
  [
    "a pull request at another commit than the one shipped",
    (s) => (s.stub.head = "0123456789abcdef0123456789abcdef01234567"),
    "not merged: the pull request is at 0123456789abcdef0123456789abcdef01234567",
  ],
  ["a forge that refuses the merge", (s) => (s.stub.mergeRc = 1), "not merged: the forge refused: GraphQL: Base branch policy prohibits the merge"],
];

test("the merge level merges nothing it should not: each reason is printed, the ship exits 0, the pull request stays open", async (t) => {
  for (const [name, arrange, message] of NOT_MERGED) {
    const s = await setup(t);
    arrange(s);
    const r = await s.run(...SHIP);
    assert.equal(r.code, 0, `${name}: ${r.all}`);
    assert.ok(r.out.includes(message), `${name}: ${r.out}`);
    assert.ok(!r.out.includes("deleted branch"), `${name}: ${r.out}`);
    assert.equal(branch(s), "task/T-1", name);
    if (name === "a forge that refuses the merge") {
      assert.ok(s.stub.mergeArgv !== undefined, "the merge was asked for");
      // The refusal is never overridden: no admin merge, no auto-merge.
      const calls = s.calls();
      assert.ok(!calls.includes("--admin") && !calls.includes("--auto"), calls);
    } else assert.equal(s.stub.mergeArgv, undefined, name);
  }
});
