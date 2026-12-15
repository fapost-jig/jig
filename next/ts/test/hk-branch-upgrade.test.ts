// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK4: a superseded upgrade branch leaves without
// landing (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing): an upgrade branch Jig made, whose name, manifest and
// commits agree and which the base has overtaken, is deleted here, and on origin when the run may push and no pull request is stacked on
// it; its open pull request is closed first when the run may. `jig housekeeping` runs in-process on a project in a real git repository
// with a bare origin on disk and the forge answered from a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { branchVersion, notJigs, versionAt } from "../src/core/housekeeping/branches.ts";
import { ctxOf, commitOn, ghClose, glabClose, logText, prRow, setLocal, upgradeBase, upgradeBranch, upgradeOrigin, upgradeProject } from "./hk-branch-helpers.ts";
import { housekeeping, outOf } from "./hk-policy-helpers.ts";
import { branchOff, countPushes, hasBranch } from "./hk-tree-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { git } from "./task-helpers.ts";

const short = (dir: string, ref: string): string => git(dir, "rev-parse", "--short=7", ref).trim();
const full = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();
const URL = "https://github.com/example/example/pull/9";
const KEPT_ON_ORIGIN = "housekeeping: kept branch jig/upgrade-1.5.0 on origin:";
const PR_OPEN = `${KEPT_ON_ORIGIN} its pull request ${URL} is open; closing it needs agent.git pr or above`;

// --- the local branch -------------------------------------------------------------------------------------------------------------

test("a superseded upgrade branch is deleted and the log says so", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const tip = short(dir, "jig/upgrade-1.5.0");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(`housekeeping: deleted superseded branch jig/upgrade-1.5.0 (was ${tip}): main carries Jig 2.0.0`), outOf(r));
  assert.ok(!hasBranch(dir, "jig/upgrade-1.5.0"), "the superseded branch is still here");
  assert.ok(logText(dir).includes("branch=jig/upgrade-1.5.0 where=local action=delete"), logText(dir));
});

test("a superseded upgrade branch with a commit of a person is kept and named", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  commitOn(dir, "jig/upgrade-1.5.0", "mine.txt");
  upgradeBase(dir, "2.0.0");
  const foreign = short(dir, "jig/upgrade-1.5.0");

  const r = await housekeeping(dir);
  assert.ok(
    outOf(r).includes(
      `housekeeping: kept branch jig/upgrade-1.5.0: superseded by Jig 2.0.0 on main, but commit ${foreign} on it is not Jig's upgrade; delete it yourself once nothing on it is needed`,
    ),
    outOf(r),
  );
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a branch with a commit of a person's was deleted");
  assert.ok(logText(dir).includes("branch=jig/upgrade-1.5.0 where=local action=keep"), logText(dir));
});

test("a superseded upgrade branch with a merge commit is kept", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  branchOff(new Clock(), dir, "side", "none");
  git(dir, "checkout", "-q", "jig/upgrade-1.5.0");
  git(dir, "merge", "-q", "--no-ff", "-m", "Upgrade Jig 1.0.0 -> 1.5.0", "side");
  git(dir, "checkout", "-q", "main");
  upgradeBase(dir, "2.0.0");

  const r = await housekeeping(dir);
  assert.ok(outOf(r).includes("kept branch jig/upgrade-1.5.0: superseded by Jig 2.0.0 on main, but commit"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a branch with a merge commit was deleted");
});

test("a superseded upgrade branch whose commit touches a path outside the manifest is kept", async (t) => {
  const dir = upgradeProject(t);
  git(dir, "checkout", "-q", "-b", "jig/upgrade-1.5.0", "main");
  fs.writeFileSync(path.join(dir, ".ai", "manifest"), fs.readFileSync(path.join(dir, ".ai", "manifest"), "utf8").replace(/^jig\.version:.*$/m, "jig.version: 1.5.0"));
  fs.writeFileSync(path.join(dir, "stray.txt"), "x\n");
  git(dir, "add", ".ai/manifest", "stray.txt");
  git(dir, "commit", "-q", "-m", "Upgrade Jig 1.0.0 -> 1.5.0");
  git(dir, "checkout", "-q", "main");
  upgradeBase(dir, "2.0.0");

  const r = await housekeeping(dir);
  assert.ok(outOf(r).includes("kept branch jig/upgrade-1.5.0: superseded by Jig 2.0.0 on main, but commit"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a branch with a foreign path was deleted");
});

test("an upgrade branch the base has not overtaken is left alone and not named", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "1.5.0");

  const r = await housekeeping(dir);
  assert.ok(!outOf(r).includes("jig/upgrade-1.5.0"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "an upgrade branch not overtaken was deleted");
});

test("an upgrade branch whose name and manifest disagree is left alone and not named", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.6.0");
  upgradeBase(dir, "2.0.0");

  const r = await housekeeping(dir);
  assert.ok(!outOf(r).includes("jig/upgrade-1.5.0"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a branch whose name and manifest disagree was deleted");
});

test("a superseded upgrade branch checked out in a worktree is kept", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  git(dir, "worktree", "add", "-q", path.join(dir, "hk-wt-busy"), "jig/upgrade-1.5.0");
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "hk-wt-busy/\n");

  const r = await housekeeping(dir);
  assert.ok(!outOf(r).includes("deleted superseded branch"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a branch checked out in a worktree was deleted");
});

test("a superseded upgrade branch is kept when git.delete_merged_branches is off", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  setLocal(dir, "git.delete_merged_branches", "false");

  const r = await housekeeping(dir);
  assert.ok(!outOf(r).includes("jig/upgrade-1.5.0"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "the key was off and the branch was deleted");
});

test("a dry run names a superseded upgrade branch and the one it would keep, and deletes none", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  upgradeBranch(dir, "jig/upgrade-1.6.0", "1.6.0");
  commitOn(dir, "jig/upgrade-1.6.0", "mine.txt");

  const r = await housekeeping(dir, ["--dry-run"]);
  assert.ok(outOf(r).includes("would delete superseded branch jig/upgrade-1.5.0"), outOf(r));
  assert.ok(outOf(r).includes("kept branch jig/upgrade-1.6.0: superseded by Jig 2.0.0"), outOf(r));
  assert.ok(hasBranch(dir, "jig/upgrade-1.5.0"), "a dry run deleted a branch");
  assert.ok(hasBranch(dir, "jig/upgrade-1.6.0"), "a dry run deleted a branch");
});

// --- the port's own decision: a name, a manifest and a newer base that agree ------------------------------------------------------

test("only a branch whose name, manifest and base agree is named as superseded", async (t) => {
  // The port's decision (`superseded` of core/housekeeping/branches.ts), asked through a dry run on one branch of each kind: a name with a
  // collision suffix (-2) still names its version, a manifest of another version than the name disagrees, a name as new as the base is
  // not overtaken, and a branch that is not Jig's is not looked at.
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBranch(dir, "jig/upgrade-1.5.0-2", "1.5.0");
  upgradeBranch(dir, "jig/upgrade-1.6.0", "1.5.0");
  upgradeBranch(dir, "jig/upgrade-2.0.0", "1.5.0");
  upgradeBranch(dir, "feature/x", "1.5.0");
  upgradeBase(dir, "2.0.0");

  const r = await housekeeping(dir, ["--dry-run"]);
  const named = outOf(r).split("\n").filter((l) => l.includes("would delete superseded branch"));
  assert.deepEqual(named, ["would delete superseded branch jig/upgrade-1.5.0", "would delete superseded branch jig/upgrade-1.5.0-2"]);
  assert.ok(!outOf(r).includes("feature/x"), outOf(r));
  for (const b of ["jig/upgrade-1.5.0", "jig/upgrade-1.5.0-2", "jig/upgrade-1.6.0", "jig/upgrade-2.0.0", "feature/x"]) assert.ok(hasBranch(dir, b), `${b} was deleted by a dry run`);
});

test("the version of an upgrade branch comes from its name, with or without the collision suffix", async (t) => {
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  assert.equal(branchVersion("jig/upgrade-1.5.0"), "1.5.0");
  assert.equal(branchVersion("jig/upgrade-1.5.0-2"), "1.5.0");
  assert.equal(branchVersion("jig/upgrade-0.51.2+abc1234"), "0.51.2");
  assert.equal(branchVersion("jig/upgrade-0.51.2+abc1234.dirty"), "0.51.2");
  assert.equal(branchVersion("jig/upgrade-0.51.2+abc1234-2"), "0.51.2");
  assert.equal(branchVersion("jig/upgrade-+abc1234"), "");
  assert.equal(branchVersion("jig/upgrade-"), "");
  assert.equal(branchVersion("feature/x"), "");
  assert.equal(await versionAt(ctxOf(dir), "refs/heads/jig/upgrade-1.5.0"), "1.5.0");
  assert.equal(await versionAt(ctxOf(dir), "refs/heads/main"), "1.0.0");
  assert.equal(await versionAt(ctxOf(dir), "refs/heads/none"), "");
});

test("the commits of an upgrade branch are Jig's until the first one that is not, named whole", async (t) => {
  // The port's own reader (`notJigs`, the decision of `jig_upgrade_commits_are_jigs`): the first commit that is not Jig's upgrade is
  // named; Jig's own commit passes; a range with no commit is not Jig's either, and names none.
  const dir = upgradeProject(t);
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  commitOn(dir, "jig/upgrade-1.5.0", "mine.txt");
  const foreign = full(dir, "jig/upgrade-1.5.0");
  const ctx = ctxOf(dir);

  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/jig/upgrade-1.5.0", "1.5.0"), { ok: false, first: foreign });
  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/jig/upgrade-1.5.0~1", "1.5.0"), { ok: true, first: "" });
  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/main", "1.5.0"), { ok: false, first: "" });
});

// --- origin's copy ----------------------------------------------------------------------------------------------------------------

test("at agent.git push a superseded upgrade branch is deleted on origin in one push, with no pull request touched", async (t) => {
  const dir = upgradeProject(t, "push");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o, closes } = ghClose(t, []);
  const { log: pushes, o: counted } = countPushes();

  const r = await housekeeping(dir, [], { ...o, ...counted });
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted superseded branch jig/upgrade-1.5.0"), outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch jig/upgrade-1.5.0 on origin"), outOf(r));
  assert.ok(!hasBranch(dir, "jig/upgrade-1.5.0"), "the local branch is still here");
  assert.ok(!hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch is still there");
  assert.equal(pushes.pushes, 1);
  assert.deepEqual(closes(), []);
  assert.ok(logText(dir).includes("branch=jig/upgrade-1.5.0 where=origin action=delete"), logText(dir));
});

test("at agent.git pr the open pull request of a superseded upgrade branch is closed with a comment and the branch deleted by the push", async (t) => {
  const dir = upgradeProject(t, "pr");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o, closes } = ghClose(t, [prRow("jig/upgrade-1.5.0", "main", "OPEN", full(dir, "jig/upgrade-1.5.0"), URL)]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(`housekeeping: closed pull request ${URL}: superseded by Jig 2.0.0`), outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch jig/upgrade-1.5.0 on origin"), outOf(r));
  const calls = closes();
  assert.equal(calls.length, 1, calls.join("\n"));
  assert.ok(calls[0]?.startsWith(`gh pr close ${URL} --comment Superseded: main already carries Jig 2.0.0, newer than this upgrade (1.5.0).`), calls[0]);
  assert.ok(!calls[0]?.includes("--delete-branch"), "the pull request was closed with --delete-branch");
  assert.ok(!hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch is still there");
  assert.ok(logText(dir).includes("branch=jig/upgrade-1.5.0 where=origin action=close-pr"), logText(dir));
});

test("at agent.git push the open pull request of a superseded upgrade branch keeps origin's branch", async (t) => {
  const dir = upgradeProject(t, "push");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o, closes } = ghClose(t, [prRow("jig/upgrade-1.5.0", "main", "OPEN", full(dir, "jig/upgrade-1.5.0"), URL)]);

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes(PR_OPEN), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
  assert.deepEqual(closes(), []);
});

test("origin's upgrade branch is kept when its pull request cannot be closed", async (t) => {
  const dir = upgradeProject(t, "pr");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o } = ghClose(t, [prRow("jig/upgrade-1.5.0", "main", "OPEN", full(dir, "jig/upgrade-1.5.0"), URL)], { closeCode: 1 });

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes(`${KEPT_ON_ORIGIN} its pull request ${URL} could not be closed`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("origin's upgrade branch is kept when the forge does not answer, though the local one goes", async (t) => {
  const dir = upgradeProject(t, "pr");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  // `gh pr list` fails: whether a pull request is open is unknown.
  const { o } = ghClose(t, [], { failing: true });

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes("housekeeping: deleted superseded branch jig/upgrade-1.5.0"), outOf(r));
  assert.ok(outOf(r).includes(`${KEPT_ON_ORIGIN} the forge did not say whether a pull request is open on it`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("an old upgrade pull request the run's list does not hold is asked of the forge for the branch itself", async (t) => {
  const dir = upgradeProject(t, "push");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  // The run's list of the newest pull requests no longer holds it.
  const { o } = ghClose(t, [prRow("jig/upgrade-1.5.0", "main", "OPEN", full(dir, "jig/upgrade-1.5.0"), URL)], { all: [] });

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes(PR_OPEN), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("without a forge origin's upgrade branch is kept and the local one goes", async (t) => {
  const dir = upgradeProject(t, "push");
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8").replace(/^forge:.*$/m, "forge: none"));
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);

  const r = await housekeeping(dir);
  assert.ok(outOf(r).includes("housekeeping: deleted superseded branch jig/upgrade-1.5.0"), outOf(r));
  assert.ok(outOf(r).includes(`${KEPT_ON_ORIGIN} the forge did not say whether a pull request is open on it`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("a dry run at agent.git push with an open pull request deletes nothing on origin and writes no log", async (t) => {
  const dir = upgradeProject(t, "push");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  commitOn(dir, "jig/upgrade-1.5.0", "mine.txt");
  upgradeBranch(dir, "jig/upgrade-1.6.0", "1.6.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  git(dir, "push", "-q", "-u", "origin", "jig/upgrade-1.6.0");
  const { o } = ghClose(t, [prRow("jig/upgrade-1.6.0", "main", "OPEN", full(dir, "jig/upgrade-1.6.0"), URL)]);
  const before = logText(dir);

  const r = await housekeeping(dir, ["--dry-run"], o);
  assert.ok(outOf(r).includes("would delete superseded branch jig/upgrade-1.6.0"), outOf(r));
  assert.ok(outOf(r).includes(`kept branch jig/upgrade-1.6.0 on origin: its pull request ${URL} is open; closing it needs agent.git pr or above`), outOf(r));
  assert.ok(outOf(r).includes("kept branch jig/upgrade-1.5.0: superseded by Jig 2.0.0 on main, but commit"), outOf(r));
  assert.ok(!outOf(r).includes("would delete superseded branch jig/upgrade-1.6.0 on origin"), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.6.0"), "a dry run deleted origin's branch");
  assert.equal(logText(dir), before);
});

test("origin's upgrade branch with a pull request stacked on it is kept", async (t) => {
  const dir = upgradeProject(t, "pr");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o } = ghClose(t, [prRow("task/next", "jig/upgrade-1.5.0", "OPEN", "abc", "https://github.com/example/example/pull/10")]);

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes(`${KEPT_ON_ORIGIN} a pull request is stacked on it`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("on GitLab the merge request of a superseded upgrade branch is noted and closed, and the branch deleted by the push", async (t) => {
  const dir = upgradeProject(t, "pr");
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8").replace(/^forge:.*$/m, "forge: gitlab"));
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const url = "https://gitlab.com/example/example/-/merge_requests/9";
  const remote = upgradeOrigin(dir);
  const { o, f, closes } = glabClose(t, [["jig/upgrade-1.5.0", "main", full(dir, "jig/upgrade-1.5.0"), url].join("\t")]);

  const r = await housekeeping(dir, [], o);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(`housekeeping: closed pull request ${url}: superseded by Jig 2.0.0`), outOf(r));
  assert.ok(outOf(r).includes("housekeeping: deleted branch jig/upgrade-1.5.0 on origin"), outOf(r));
  const calls = closes();
  assert.ok(calls.some((c) => c.startsWith("glab mr note jig/upgrade-1.5.0 -m Superseded: main already carries Jig 2.0.0, newer than this upgrade (1.5.0).")), calls.join("\n"));
  assert.ok(calls.includes("glab mr close jig/upgrade-1.5.0"), calls.join("\n"));
  assert.ok(f.calls.some((c) => c.startsWith("glab mr list --source-branch jig/upgrade-1.5.0")), f.calls.join("\n"));
  assert.ok(f.calls.some((c) => c.startsWith("glab mr list --target-branch jig/upgrade-1.5.0")), f.calls.join("\n"));
  assert.ok(!hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch is still there");
});

test("on GitLab origin's upgrade branch with a merge request stacked on it is kept", async (t) => {
  const dir = upgradeProject(t, "pr");
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8").replace(/^forge:.*$/m, "forge: gitlab"));
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o, closes } = glabClose(t, [["task/next", "jig/upgrade-1.5.0", "abc", "https://gitlab.com/example/example/-/merge_requests/10"].join("\t")]);

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes(`${KEPT_ON_ORIGIN} a pull request is stacked on it`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
  assert.deepEqual(closes(), []);
});

test("origin's upgrade branch with a commit of a person only there is kept", async (t) => {
  const dir = upgradeProject(t, "push");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  // The person's commit is on origin's copy alone, fetched here.
  commitOn(dir, "jig/upgrade-1.5.0", "mine.txt");
  git(dir, "push", "-q", "origin", "jig/upgrade-1.5.0");
  git(dir, "branch", "-q", "-f", "jig/upgrade-1.5.0", full(dir, "jig/upgrade-1.5.0~1"));
  git(dir, "fetch", "-q", "origin");
  const { o } = ghClose(t, []);

  const r = await housekeeping(dir, [], o);
  assert.ok(outOf(r).includes("kept branch jig/upgrade-1.5.0 on origin: superseded by Jig 2.0.0 on main, but commit"), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "origin's branch was deleted");
});

test("a dry run names a superseded upgrade branch on origin and its pull request, and writes nothing", async (t) => {
  const dir = upgradeProject(t, "pr");
  upgradeBranch(dir, "jig/upgrade-1.5.0", "1.5.0");
  upgradeBase(dir, "2.0.0");
  const remote = upgradeOrigin(dir);
  const { o, closes } = ghClose(t, [prRow("jig/upgrade-1.5.0", "main", "OPEN", full(dir, "jig/upgrade-1.5.0"), URL)]);

  const r = await housekeeping(dir, ["--dry-run"], o);
  assert.ok(outOf(r).includes("would delete superseded branch jig/upgrade-1.5.0 on origin, if it is still at the checked commit"), outOf(r));
  assert.ok(outOf(r).includes(`would close pull request ${URL}`), outOf(r));
  assert.ok(hasBranch(remote, "jig/upgrade-1.5.0"), "a dry run deleted origin's branch");
  assert.deepEqual(closes(), []);
});
