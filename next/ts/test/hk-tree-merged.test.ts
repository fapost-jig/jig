// Moved from tests/housekeeping.t.sh (v0.51.2), task bash-tests-to-ts-5, block HK3: merged branches leave with their work
// (adr-20261007-a-merged-branch-leaves-with-its-work): the branches of Jig's own kinds that are merged and unused go, local first and
// then origin's in one push, and a branch the forge reports merged goes only while git sees every commit of it in the merged head
// (adr-20261010-a-gone-upstream-defers-to-the-merged-head). `jig housekeeping` runs in-process on a project in a real git repository
// with a bare origin on disk, the forge answered from a table; the clock the refs move by is hk-run-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, hkPlainProject, housekeeping, outOf, runtimePath, ghStub } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { branchOff, countPushes, hasBranch, squashAnother, squashOrigin, tabs } from "./hk-tree-helpers.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { git, gitEnv } from "./task-helpers.ts";

const log = (dir: string): string => fs.readFileSync(runtimePath(dir, "housekeeping.log"), "utf8");
const hasRemoteBranch = (remote: string, name: string): boolean => {
  try {
    git(remote, "show-ref", "--verify", "--quiet", `refs/heads/${name}`);
    return true;
  } catch {
    return false;
  }
};
const merged = (head: string, oid: string): string => tabs(head, "main", "MERGED", oid);
const KEPT = "housekeeping: kept branch task/sq: git does not see all of its commits merged";

test("a run deletes merged branches of jig's own kinds and nothing else", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  branchOff(c, dir, "jig/upgrade-1.0.0");
  branchOff(c, dir, "finish/rel");
  branchOff(c, dir, "task/old-1");
  branchOff(c, dir, "task/live");
  fixtureTask(dir, "live", "task/live", "active");
  branchOff(c, dir, "task/unmerged", "none");
  branchOff(c, dir, "feature/x");
  branchOff(c, dir, "epic/e");
  branchOff(c, dir, "spec/s");
  branchOff(c, dir, "jig/upgrade-2.0.0");
  git(dir, "worktree", "add", "-q", path.join(dir, "hk-wt-busy"), "jig/upgrade-2.0.0");
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "hk-wt-busy/\n");

  const r = await housekeeping(dir);
  const out = outOf(r);
  // 3: task `live` is merged and not consolidated, which is exactly why its branch has to stay.
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("housekeeping: deleted branch jig/upgrade-1.0.0"), out);
  assert.ok(out.includes("housekeeping: deleted branch finish/rel"), out);
  assert.ok(out.includes("housekeeping: deleted branch task/old-1"), out);
  for (const b of ["jig/upgrade-1.0.0", "finish/rel", "task/old-1"]) assert.ok(!hasBranch(dir, b), `${b} is still here`);
  // A task still here, work not merged, a branch that is not Jig's, an epic, a spec, the base, and a branch checked out in a worktree
  // all stay.
  for (const b of ["task/live", "task/unmerged", "feature/x", "epic/e", "spec/s", "main", "jig/upgrade-2.0.0"]) assert.ok(hasBranch(dir, b), `${b} was deleted`);
});

test("a dry run names the branches it would delete and deletes none", async (t) => {
  const dir = hkPlainProject(t);
  branchOff(new Clock(), dir, "jig/upgrade-1.0.0");

  const r = await housekeeping(dir, ["--dry-run"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("would delete branch jig/upgrade-1.0.0"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.0.0"), "a dry run deleted a branch");
});

// --- squash-merged: only the forge can say so ---------------------------------------------------------------------------------
// The local branch goes first, against its upstream, then origin's at the merged head.

test("a squash-merged branch the forge reports merged is deleted here and on origin", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("housekeeping: deleted branch task/sq"), out);
  assert.ok(out.includes("housekeeping: deleted branch task/sq on origin"), out);
  assert.ok(!hasBranch(dir, "task/sq"), "the local branch is still here");
  assert.ok(!hasRemoteBranch(remote, "task/sq"), "origin's branch is still there");
  assert.ok(log(dir).includes("branch=task/sq where=origin action=delete"), log(dir));
});

test("a squash-merged branch whose upstream is gone is deleted when its tip is the merged head", async (t) => {
  // The forge deleted the head branch and somebody else's `fetch --prune` took origin/<b> with it, so `-d` compares with HEAD and
  // refuses. The tip is the merged head, so the branch goes anyway (adr-20261010-a-gone-upstream-defers-to-the-merged-head).
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  git(remote, "branch", "-q", "-D", "task/sq");
  git(dir, "fetch", "-q", "--prune", "origin");
  assert.ok(!git(dir, "branch", "-r").includes("origin/task/sq"), "fixture: origin/task/sq survived the prune");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch task/sq"), outOf(r));
  assert.ok(!hasBranch(dir, "task/sq"), "the local branch is still here");
  const section = proc("git", ["config", "--get-regexp", "^branch\\.task/sq\\."], { cwd: dir, env: cleanEnv(gitEnv(dir)) });
  assert.equal(section.stdout, "", "the branch's config section is still here");
  assert.ok(log(dir).includes("branch=task/sq where=local action=delete"), log(dir));
});

test("a gone-upstream branch with work past the merged head is kept", async (t) => {
  // A commit past the merged head is in no pull request, so the branch stays.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  git(remote, "branch", "-q", "-D", "task/sq");
  git(dir, "fetch", "-q", "--prune", "origin");
  c.tick();
  c.git(dir, "checkout", "-q", "task/sq");
  fs.appendFileSync(path.join(dir, "sq.txt"), "more\n");
  c.git(dir, "commit", "-q", "-am", "after the merge");
  c.git(dir, "checkout", "-q", "main");
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(KEPT), outOf(r));
  assert.ok(hasBranch(dir, "task/sq"), "a branch with unmerged work was deleted");
});

test("a gone-upstream branch behind the merged head is deleted", async (t) => {
  // The merged head is past the local tip (the last push never reached this clone's branch): every local commit is in it.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const head = git(dir, "rev-parse", "task/sq").trim();
  git(dir, "branch", "-q", "-f", "task/sq", `${head}~1`);
  git(remote, "branch", "-q", "-D", "task/sq");
  git(dir, "fetch", "-q", "--prune", "origin");
  const { o } = ghStub(t, () => [merged("task/sq", head)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch task/sq"), outOf(r));
  assert.ok(!hasBranch(dir, "task/sq"), "the local branch is still here");
});

test("a gone-upstream branch outside the merged head is kept, whether the head is another commit or one this clone never saw", async (t) => {
  // A merged head the branch is not in vouches for nothing.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const other = git(dir, "rev-parse", "main").trim();
  git(remote, "branch", "-q", "-D", "task/sq");
  git(dir, "fetch", "-q", "--prune", "origin");
  let head = other;
  const { o } = ghStub(t, () => [merged("task/sq", head)]);

  const first = await housekeeping(dir, [], o);
  assert.ok(outOf(first).includes(KEPT), outOf(first));
  assert.ok(hasBranch(dir, "task/sq"), "a branch outside the merged head was deleted");

  head = "0123456789abcdef0123456789abcdef01234567";
  const second = await housekeeping(dir, [], o);
  assert.ok(outOf(second).includes(KEPT), outOf(second));
  assert.ok(hasBranch(dir, "task/sq"), "a branch was deleted on a head this clone lacks");
});

test("origin's branch that moved after the merge is kept", async (t) => {
  // Pushed to after the merge: origin's branch is no longer at the merged head, so it stays; nothing local is lost either, since `-d`
  // saw it in upstream.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);
  c.tick();
  c.git(dir, "checkout", "-q", "task/sq");
  fs.appendFileSync(path.join(dir, "sq.txt"), "more\n");
  c.git(dir, "commit", "-q", "-am", "after the merge");
  c.git(dir, "push", "-q", "origin", "task/sq");
  c.git(dir, "checkout", "-q", "main");
  git(dir, "reset", "-q", "--hard");
  git(dir, "branch", "-q", "-f", "task/sq", tip);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(hasRemoteBranch(remote, "task/sq"), "origin's moved branch was deleted");
  assert.ok(!outOf(r).includes("deleted branch task/sq on origin"), outOf(r));
});

// --- origin's branches go in one push -------------------------------------------------------------------------------------------

test("the branches deleted on origin go in one push", async (t) => {
  // Every branch the sweep deletes on origin goes in one push, not one each (issue #317): over HTTPS each network call may cost the
  // person a dialog.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const tip2 = squashAnother(c, dir, "task/sq2");
  const { o } = ghStub(t, () => [merged("task/sq", tip), merged("task/sq2", tip2)]);
  const { log: pushes, o: counted } = countPushes();

  const r = await housekeeping(dir, [], { ...o, ...counted });
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("housekeeping: deleted branch task/sq on origin"), out);
  assert.ok(out.includes("housekeeping: deleted branch task/sq2 on origin"), out);
  assert.ok(!hasRemoteBranch(remote, "task/sq"), "origin's task/sq is still there");
  assert.ok(!hasRemoteBranch(remote, "task/sq2"), "origin's task/sq2 is still there");
  assert.ok(!git(dir, "branch", "-r").includes("origin/task/sq2"), "origin/task/sq2 is still here");
  assert.equal(pushes.pushes, 1);
  assert.ok(log(dir).includes("branch=task/sq where=origin action=delete"), log(dir));
  assert.ok(log(dir).includes("branch=task/sq2 where=origin action=delete"), log(dir));
});

test("one failed lease holds back no other branch on origin", async (t) => {
  // Pushed to between the sweep's ls-remote and its push: that lease fails, and the other branch is deleted all the same (no
  // --atomic).
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const tip2 = squashAnother(c, dir, "task/sq2");
  const { o } = ghStub(t, () => [merged("task/sq", tip), merged("task/sq2", tip2)]);
  const main = git(dir, "rev-parse", "main").trim();
  const { o: counted } = countPushes(() => void git(remote, "update-ref", "refs/heads/task/sq2", main));

  const r = await housekeeping(dir, [], { ...o, ...counted });
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("housekeeping: deleted branch task/sq on origin"), out);
  assert.ok(out.includes("housekeeping: kept branch task/sq2 on origin: it is no longer at the merged commit, or origin refused"), out);
  assert.ok(!hasRemoteBranch(remote, "task/sq"), "origin's task/sq is still there");
  assert.ok(hasRemoteBranch(remote, "task/sq2"), "origin's moved task/sq2 was deleted");
  assert.ok(log(dir).includes("branch=task/sq2 where=origin action=keep"), log(dir));
});

test("origin's branch is kept when the local one is kept", async (t) => {
  // A local branch `-d` refuses keeps origin's copy too, though origin's is at the merged head: the local commit past it is nowhere
  // else.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const { o } = ghStub(t, () => [merged("task/sq", tip)]);
  c.tick();
  c.git(dir, "checkout", "-q", "task/sq");
  fs.appendFileSync(path.join(dir, "sq.txt"), "more\n");
  c.git(dir, "commit", "-q", "-am", "local only");
  c.git(dir, "checkout", "-q", "main");
  const { log: pushes, o: counted } = countPushes();

  const r = await housekeeping(dir, [], { ...o, ...counted });
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(KEPT), outOf(r));
  assert.ok(hasBranch(dir, "task/sq"), "a branch with local work was deleted");
  assert.ok(hasRemoteBranch(remote, "task/sq"), "origin's branch went with the local one kept");
  assert.equal(pushes.pushes, 0);
});

test("a branch with an open pull request is kept whatever an earlier merged one says", async (t) => {
  // An open pull request from the same branch means it is in use.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const remote = squashOrigin(c, dir, "task/sq");
  const tip = git(dir, "rev-parse", "task/sq").trim();
  const { o } = ghStub(t, () => [tabs("task/sq", "main", "OPEN", tip), merged("task/sq", tip)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(hasBranch(dir, "task/sq"), "a branch with an open pull request was deleted");
  assert.ok(hasRemoteBranch(remote, "task/sq"), "origin's branch was deleted");
});
