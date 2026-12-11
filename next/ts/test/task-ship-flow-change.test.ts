// Where a ship goes when the task touches the git flow itself, and what the staging ship refuses before it commits: a task
// that turns the staging flow off or on, renames the staging branch or fixes a broken flow goes into main as on the direct
// flow; a task cut before main turned staging on is refused; a base known nowhere leaves the checkout to decide; an open pull
// request into another branch is not the task's staging pull request, its own is found. Moved from tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on adr-0039 (the staging flow) and adr-20260925-a-ship-refuses-before-it-sends;
// the project is the one of task-prdo-helpers.ts (a bare origin and a fake forge).

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import { SHIP, assertPrBase, head, rewriteConfig, stateFile } from "./task-staging-helpers.ts";
import fs from "node:fs";

const MAIN = "task ship: T-1 changes the git flow; its pull request goes into main, as on the direct flow";

test("a task that turns the staging flow off goes into main as on the direct flow, and at merge merges there like any direct-flow task", async (t) => {
  const s = await shipSetup(t, "merge");
  rewriteConfig(s, (x) => x.replace(/^git\.flow:.*$/m, "git.flow: direct").replace(/^git\.staging_branch:.*\n/m, ""));
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(MAIN), r.out);
  assert.ok(!r.out.includes("is not the one"), r.out);
  assert.ok(!r.out.includes("the pull request goes into staging"), r.out);
  assertPrBase(s, "main");
  assert.ok(!(s.stub.createArgv ?? "").includes("--base\nstaging"));
  assert.notEqual(s.stub.mergeArgv, undefined, "the pull request was merged");
  assert.ok(r.out.includes("merged https://github.com/example/example/pull/99"), r.out);
});

test("renaming the staging branch, fixing a broken flow on main and turning the staging flow on all go into main", async (t) => {
  // Renaming the staging branch changes the flow too: into main, not into either staging branch.
  let s = await shipSetup(t, "pr");
  rewriteConfig(s, (x) => x.replace(/^git\.staging_branch:.*$/m, "git.staging_branch: stage"));
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(MAIN), r.out);
  assertPrBase(s, "main");

  // A base whose flow is broken does not decide a flow-changing task's way, and does not hold back the task that fixes it.
  s = await shipSetup(t, "pr", "git.flow: stagin");
  rewriteConfig(s, (x) => `${x.replace(/^git\.flow:.*$/m, "git.flow: staging")}git.staging_branch: staging\n`);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(MAIN), r.out);
  assertPrBase(s, "main");

  // The task that turns the staging flow on goes into main, as every task did before it.
  s = await shipSetup(t, "pr", "git.flow: direct");
  rewriteConfig(s, (x) => `${x.replace(/^git\.flow:.*$/m, "git.flow: staging")}git.staging_branch: staging\n`);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(MAIN), r.out);
  assert.ok(!r.out.includes("git flow staging: the pull request goes into staging"), r.out);
  assertPrBase(s, "main");
  assert.ok(s.git("show", "HEAD:.ai/config.yaml").includes("git.staging_branch: staging"));
});

test("a task cut before the team switched to staging is refused when main has turned it on: nothing is pushed or opened", async (t) => {
  const s = await shipSetup(t, "merge", "git.flow: direct");
  s.git("checkout", "-q", "main");
  const file = `${s.dir}/.ai/config.yaml`;
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8").replace(/^git\.flow: direct\n/m, "")}git.flow: staging\ngit.staging_branch: staging\n`);
  s.git("commit", "-q", "-m", "turn the staging flow on", ".ai/config.yaml");
  // Pushed behind this checkout's back: origin/main still says direct here, so only a ship that fetches sees the change.
  s.git("push", "-q", "origin", "main:main");
  s.git("update-ref", "refs/remotes/origin/main", s.git("rev-parse", "HEAD~1").trim());
  s.git("checkout", "-q", "task/T-1");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("here: git.flow: direct"), r.all);
  assert.ok(r.all.includes("main: git.flow: staging, git.staging_branch: staging"), r.all);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "the branch must not be pushed");
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("with no base known here at all the flow check leaves the checkout to decide, and the ship stops where it always did", async (t) => {
  const s = await shipSetup(t, "pr");
  s.git("branch", "-q", "-m", "main", "old-main");
  s.git("branch", "-q", "-d", "-r", "origin/main");
  s.originGit("symbolic-ref", "HEAD", "refs/heads/staging");
  s.originGit("branch", "-q", "-D", "main");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: could not fetch main from origin; using the refs this checkout has"), r.all);
  assert.ok(!r.all.includes("is not the one"), r.all);
  assert.ok(r.all.includes("committed "), r.all);
  assert.ok(r.all.includes("no branch main here or on origin"), r.all);
});

test("an open pull request from the task's branch into another branch is not its staging pull request, and its own into staging is found as before", async (t) => {
  let s = await shipSetup(t, "pr");
  s.stub.heads = "main\thttps://github.com/example/example/pull/7";
  s.stub.existing = "https://github.com/example/example/pull/7";
  const before = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: task/T-1 already has an open pull request into another branch than staging:"), r.all);
  assert.ok(r.all.includes("https://github.com/example/example/pull/7 (into main)"), r.all);
  assert.ok(r.all.includes("Close that pull request, or retarget it to staging"), r.all);
  assert.equal(head(s), before, "nothing may be committed");
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "", "the branch must not be pushed");
  assert.ok(s.git("diff", "--cached", "--name-only").includes("ship.txt"));
  assert.equal(s.stub.createArgv, undefined);
  assert.ok(!fs.readFileSync(stateFile(s), "utf8").includes("pr_url:"));

  s = await shipSetup(t, "pr");
  s.stub.heads = "staging\thttps://github.com/example/example/pull/8";
  s.stub.existing = "https://github.com/example/example/pull/8";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pr https://github.com/example/example/pull/8 (already open)"), r.out);
  assert.equal(s.stub.createArgv, undefined);
});
