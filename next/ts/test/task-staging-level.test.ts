// agent.git_staging: the git level of a task whose pull request goes into the staging branch, and what it does and does not
// answer for (adr-20261114-landing-on-staging-has-its-own-git-level): a ship, an agent's land, a request for review, a run
// of autopilot (autopilot.git), a person's landing, and the route. Moved from tests/task.t.sh (task bash-tests-to-ts-2);
// the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { PR, SHIP, assertPrBase, cutFromEpic, head, humanLand, humanSetup, rewriteConfig } from "./task-staging-helpers.ts";

const APPROVED = "APPROVED|APPROVED";

/** A task that changes the flow itself: the staging branch it names is not the one the pull request went to. */
const changeTheFlow = (s: Ship): void => rewriteConfig(s, (x) => x.replace(/^git\.staging_branch:.*$/m, "git.staging_branch: stage"));

/** A run of autopilot on T-1 (a T1 task). */
async function startRun(s: Ship): Promise<void> {
  await s.ok("task", "set", "T-1", "class", "T1");
  await s.ok("task", "autopilot", "T-1", "start");
}

test("the staging level answers a ship into staging, raising agent.git none to a landing and lowering merge to the pull request", async (t) => {
  // At `agent.git: none` the ship goes on when the staging level allows it, and lands the task on the staging branch.
  let s = await shipSetup(t, "none");
  s.local("agent.git_staging", "merge");
  s.stub.review = APPROVED;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level merge (agent.git_staging)"), r.out);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  assertPrBase(s, "staging");
  assert.notEqual(s.stub.mergeArgv, undefined);

  // The staging level lowers as well as raises.
  s = await shipSetup(t, "merge");
  s.local("agent.git_staging", "pr");
  s.stub.review = APPROVED;
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git_staging)"), r.out);
  assertPrBase(s, "staging");
  assert.equal(s.stub.mergeArgv, undefined);
});

test("agent.git_staging none leaves the commit to the human, and an invalid level names its key and does not fall back", async (t) => {
  let s = await shipSetup(t, "merge");
  s.local("agent.git_staging", "none");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: agent.git_staging is none in this clone; the human commits"), r.all);

  s = await shipSetup(t, "merge");
  s.local("agent.git_staging", "yolo");
  const before = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: invalid agent.git_staging: yolo (expected none|commit|push|pr|merge)"), r.all);
  assert.equal(head(s), before);
});

test("a task that changes the flow itself goes into main at agent.git's level, and no landing merges that pull request, whoever asks", async (t) => {
  // Its level is agent.git's, read again before anything is committed.
  let s = await shipSetup(t, "pr");
  s.local("agent.git_staging", "merge");
  changeTheFlow(s);
  s.stub.review = APPROVED;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: T-1 changes the git flow; its pull request goes into main, as on the direct flow"), r.out);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);
  assertPrBase(s, "main");
  assert.equal(s.stub.mergeArgv, undefined);

  // The agent's land answers to agent.git, and a person's is refused for the branch the pull request went into.
  r = await s.run("task", "show", "T-1");
  assert.ok(r.out.includes("pr_into: main"), r.out);
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("needs agent.git: merge (git level pr (agent.git))"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  const h = await humanLand(s);
  assert.notEqual(h.code, 0, h.out);
  assert.equal(h.code_, "wrong-flow");
  assert.ok(h.message.includes("landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human"), h.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // At agent.git none the human commits, and nothing is committed or opened.
  s = await shipSetup(t, "none");
  s.local("agent.git_staging", "merge");
  changeTheFlow(s);
  const before = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: agent.git is none in this clone; the human commits"), r.all);
  assert.equal(head(s), before);
  assert.equal(s.stub.createArgv, undefined);
});

test("the staging level is not read where nothing goes into the staging branch: the direct flow, and a task cut from an epic", async (t) => {
  // On the direct flow nothing goes into a staging branch.
  let s = await shipSetup(t, "pr", "git.flow: direct");
  s.local("agent.git_staging", "merge");
  s.stub.review = APPROVED;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);
  assertPrBase(s, "main");
  assert.equal(s.stub.mergeArgv, undefined);

  // A task of an epic ships into its epic, which agent.git governs.
  s = await shipSetup(t, "pr");
  s.local("agent.git_staging", "merge");
  cutFromEpic(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);
  assertPrBase(s, "epic/x");
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a run answers autopilot.git for a ship and a landing as for anything, and without it goes by the staging level", async (t) => {
  // A run with autopilot.git answers it, whatever the staging level says.
  let s = await shipSetup(t, "none");
  s.local("agent.git_staging", "merge");
  s.local("autopilot.git", "pr");
  await startRun(s);
  s.stub.review = APPROVED;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (autopilot.git)"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // Without autopilot.git a run on a staging task goes by the staging level.
  s = await shipSetup(t, "pr");
  s.local("agent.git_staging", "merge");
  await startRun(s);
  s.stub.review = APPROVED;
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level merge (agent.git_staging)"), r.out);

  // The land of a run below merge is still the person's: the refusal names the level and the key it came from, and is still exit 3.
  s = await shipSetup(t, "pr");
  s.local("agent.git_staging", "merge");
  s.local("autopilot.git", "pr");
  await startRun(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task land: landing T-1 on staging needs agent.git: merge (git level pr (autopilot.git))"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("an agent's land reads the staging level, and below merge names that key", async (t) => {
  let s = await shipSetup(t, "pr");
  s.stub.review = APPROVED;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  s.local("agent.git_staging", "merge");
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging`), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);

  s = await shipSetup(t, "merge");
  s.local("agent.git_staging", "pr");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.ok(
    r.all.includes(
      `task land: landing T-1 on staging needs agent.git_staging: merge (git level pr (agent.git_staging)); ${PR} stays open. When the person asks you to land it, add --asked "<their words>"`,
    ),
    r.all,
  );
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a person's landing reads no staging level, even none", async (t) => {
  const s = await humanSetup(t);
  s.local("agent.git_staging", "none");
  s.stub.review = APPROVED;
  const r = await humanLand(s);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"outcome":"landed"'), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);
});

test("a staging task's pull request is the agent's to ask a review for at pr, not below it", async (t) => {
  const s = await shipSetup(t, "none");
  s.local("agent.git_staging", "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git_staging", "commit");
  r = await s.run("task", "request-review", "T-1", "--reviewer", "bob");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("this needs agent.git_staging: pr or merge (git level commit (agent.git_staging))"), r.all);
});

test("the route names the staging level when it differs from the run's own", async (t) => {
  const s = await shipSetup(t, "pr");
  s.local("agent.git_staging", "merge");
  await s.ok("task", "set", "T-1", "class", "T1");
  let r = await s.run("task", "route", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("autopilot git: pr (agent.git)"), r.out);
  assert.ok(r.out.includes("autopilot git on staging: merge (agent.git_staging)"), r.out);

  s.local("autopilot.git", "pr");
  r = await s.run("task", "route", "T-1");
  assert.ok(!r.out.includes("autopilot git on staging"), r.out);
});
