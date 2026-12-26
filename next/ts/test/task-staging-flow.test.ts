// `jig task ship` on the staging flow: the pull request goes into the staging branch, what stops a ship before anything is
// committed, and `git.staging_land: external`, where CI lands the branch and Jig opens no pull request
// (adr-20261111-in-the-staging-flow-a-task-ships-into-the-staging-branch). Moved from tests/task.t.sh (task
// bash-tests-to-ts-2); the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { routeDone, shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { PR, SHIP, STAGING, assertPrBase, configLine, cutFromEpic, head, rewriteConfig, triageFindings } from "./task-staging-helpers.ts";
import { state, taskDir } from "./task-helpers.ts";

const EXTERNAL = `${STAGING}\ngit.staging_land: external`;

test("a ship on the staging flow opens the pull request into staging, not main, and says it waits for the person's word", async (t) => {
  const s = await shipSetup(t, "pr");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes("task ship: git flow staging: the pull request goes into staging, not main"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(r.out.includes('task/T-1 is not on staging yet: the pull request waits for the person; when they ask you to land it: jig task land T-1 --asked "<their words>"'), r.out);
  assertPrBase(s, "staging");
  assert.ok(!(s.stub.createArgv ?? "").includes("--base\nmain"), s.stub.createArgv);
  assert.ok(state(s.dir, "T-1").includes(`pr_url: ${PR}`));

  // A draft is never landed, and in an unattended run nobody asks: neither ship names the command.
  for (const run of ["", "autopilot: on\nautopilot_mode: unattended\n"]) {
    const other = await shipSetup(t, "pr");
    const file = path.join(taskDir(other.dir, "T-1"), "state");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^(created_at:)/m, `${run}$1`));
    const said = await other.run(...SHIP, ...(run === "" ? ["--draft"] : []));
    assert.equal(said.code, 0, said.all);
    assert.ok(said.out.includes("task/T-1 is not on staging yet: landing the pull request is the human's"), said.out);
    assert.ok(!said.out.includes("--asked"), said.out);
  }
});

test("a draft at merge is never merged, and a raised version is no release when the pull request goes into staging", async (t) => {
  let s = await shipSetup(t, "merge");
  let r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assertPrBase(s, "staging");
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // A release is what reaches the base branch; a pull request into staging does not, so a raised version neither holds nor drafts it.
  s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.local("release.merge", "human");
  fs.writeFileSync(path.join(s.dir, "VERSION"), "2.0.0\n");
  s.git("add", "VERSION");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("raises the version"), r.all);
  assert.ok(!(s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assertPrBase(s, "staging");
});

test("a flow that cannot be shipped through is refused before anything is committed, pushed or asked of the forge", async (t) => {
  const refused = async (s: Ship, args: string[], message: string, extra: string[] = []): Promise<void> => {
    const before = head(s);
    const r = await s.run(...SHIP, ...args);
    assert.equal(r.code, 1, r.all);
    assert.ok(r.all.includes(message), r.all);
    for (const m of extra) assert.ok(r.all.includes(m), r.all);
    assert.equal(head(s), before);
    assert.equal(s.remoteRef("task/T-1"), "", "the branch must not be pushed");
    assert.equal(s.forge.calls.length, 0, `the forge must not be asked anything: ${s.calls()}`);
  };

  // A flow with no staging branch named.
  let s = await shipSetup(t, "merge");
  rewriteConfig(s, (x) => x.replace(/^git\.staging_branch:.*\n/m, ""));
  await refused(s, [], "task ship: the project's git flow cannot be shipped through:", [
    "git.staging_branch: the staging flow needs the name of the staging branch",
    "Nothing was committed.",
  ]);

  // A flow nobody knows is not read as `direct`: it would ship into the base branch what the team meant to send elsewhere. A draft is refused too.
  s = await shipSetup(t, "pr");
  rewriteConfig(s, (x) => x.replace(/^git\.flow:.*$/m, "git.flow: stagin"));
  await refused(s, ["--draft"], "git.flow: 'stagin' is not a flow: direct or staging");

  // The staging branch is neither here nor on origin.
  s = await shipSetup(t, "pr");
  s.git("branch", "-q", "-D", "staging");
  s.git("push", "-q", "origin", "--delete", "staging");
  await refused(s, [], "task ship: the staging branch staging is neither here nor on origin", ["Nothing was committed."]);
});

test("at commit nothing goes near the staging branch, so its absence stops nothing", async (t) => {
  const s = await shipSetup(t, "commit");
  s.git("branch", "-q", "-D", "staging");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("stopped at commit: push is the human's"), r.out);
});

test("under git.staging_land external Jig pushes the branch, opens no pull request, merges nothing and asks the forge nothing", async (t) => {
  const stopped = "stopped at push: git.staging_land is external, so CI lands task/T-1 on staging; no pull request opened";
  let s = await shipSetup(t, "merge");
  configLine(s, "git.staging_land: external");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes(stopped), r.out);
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.stub.mergeArgv, undefined);

  // Not even a question about a pull request into another branch, and no staging branch of its own is needed: CI owns the landing.
  s = await shipSetup(t, "pr");
  configLine(s, "git.staging_land: external");
  s.git("branch", "-q", "-D", "staging");
  const staging = s.remoteRef("refs/heads/staging");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pushed task/T-1"), r.out);
  assert.ok(r.out.includes(stopped), r.out);
  assert.ok(!r.out.includes("pr https://"), r.out);
  assert.equal(s.forge.calls.length, 0, `the forge must not be asked anything: ${s.calls()}`);
  assert.equal(s.remoteRef("refs/heads/staging"), staging, "nothing may be pushed to the staging branch");
});

test("under git.staging_land external a ship still judges the clean-branch rule, and needs the staging branch on origin to do it", async (t) => {
  // F11: a clone that never fetched staging does not read a branch carrying it as clean.
  let s = await shipSetup(t, "push", EXTERNAL);
  s.stagingCommit("staging.txt", "another task");
  s.git("fetch", "-q", "origin");
  s.git("reset", "-q");
  s.git("merge", "-q", "--no-ff", "--no-edit", "origin/staging");
  s.stageChange();
  s.git("branch", "-q", "-D", "staging");
  s.git("update-ref", "-d", "refs/remotes/origin/staging");
  let before = head(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("through a merge of staging into the branch"), r.all);
  assert.equal(head(s), before);
  assert.equal(s.remoteRef("task/T-1"), "", "nothing pushed");

  s = await shipSetup(t, "push", EXTERNAL);
  s.git("push", "-q", "origin", "--delete", "staging");
  s.git("update-ref", "-d", "refs/remotes/origin/staging");
  before = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: could not fetch staging from origin; whether task/T-1 carries staging cannot be told without it."), r.all);
  assert.ok(r.all.includes("Nothing was committed."), r.all);
  assert.equal(head(s), before);
});

test("under git.staging_land external a ship with open P2/P3 findings defers them and pushes the branch, handing nothing to a triage task", async (t) => {
  // The bash tests handed such findings to a triage task at once; since adr-20261217-only-p0-and-p1-block-a-ship a ship defers them.
  for (const level of ["merge", "push"]) {
    const s = await shipSetup(t, level);
    configLine(s, "git.staging_land: external");
    await triageFindings(s);
    await routeDone(s, "T-1");
    const r = await s.run(...SHIP);
    assert.equal(r.code, 0, r.all);
    assert.ok(r.out.includes("task ship: deferred F1 F3\n"), r.out);
    assert.notEqual(s.remoteRef("task/T-1"), "", "the branch is pushed");
    assert.ok(!fs.existsSync(taskDir(s.dir, "T-1-findings")), "no triage task is filed");
  }
});

test("under git.staging_land external a draft is committed and kept here, since CI lands whatever is pushed", async (t) => {
  const s = await shipSetup(t, "merge");
  configLine(s, "git.staging_land: external");
  const before = head(s);
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.out.includes("stopped at commit: a draft is not pushed, since git.staging_land is external and CI lands whatever is pushed to task/T-1"),
    r.out,
  );
  assert.notEqual(head(s), before, "the draft was not committed");
  assert.equal(s.git("log", "-1", "--format=%s").trim(), "Ship T-1");
  assert.equal(s.remoteRef("task/T-1"), "", "a draft must not be pushed");
  assert.equal(s.stub.createArgv, undefined);
  assert.ok(!r.out.includes("handed"), r.out);
});

test("a task cut from an epic ships into its epic on the staging flow, and the direct flow written out ships into the base", async (t) => {
  // Whether an epic's tasks pass through staging is an open question of the spec: until it is answered, an epic task ships into its epic.
  let s = await shipSetup(t, "pr");
  cutFromEpic(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.out.includes("task ship: T-1 is cut from epic/x, not the base branch; the staging flow does not apply to it, so it ships into epic/x"),
    r.out,
  );
  assertPrBase(s, "epic/x");
  assert.ok(!r.out.includes("is not on staging"), r.out);

  // `git.flow: direct` written out is the default, and ships as before.
  s = await shipSetup(t, "merge", "git.flow: direct");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("git flow staging"), r.out);
  assertPrBase(s, "main");
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
});
