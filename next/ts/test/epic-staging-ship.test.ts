// How an epic is started on its way to main and what is refused before it is sent (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): `jig task start --finish-epic`,
// `jig spec epic --finish` and `jig spec ship`, which on the staging flow leave the epic to its finishing task, and `jig task
// ship` of that task: with the spec still there, or with the git flow changed on the way. What it carries of staging is
// epic-staging-carries.test.ts, work no route reviewed epic-staging-review.test.ts, the path that goes through
// epic-staging-whole.test.ts. Moved from epic-through-staging.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cutEpics, finish, message, readyFin, roadmapPath, specEpicRun, specShipRun, startFinishing, taskShipRun, workspace } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { configSet, has, promoteBase, stateOf } from "./promote-kit.ts";

const base = promoteBase("git");

test("start --finish-epic needs the spec, and says how the epic goes on by the project's flow", async (t) => {
  const dir = await base(t);
  cutEpics().apply(dir);
  git(dir, "checkout", "-q", "-B", "main", "origin/main");
  workspace(dir, "FIN", { branch: "" });
  const md = path.join(dir, ".ai/workspace/tasks/FIN/task.md");
  const linked = fs.readFileSync(md, "utf8");
  fs.writeFileSync(md, "# FIN\n\n## Goal\n\nFinish.\n");
  const noSpec = await startFinishing(dir);
  assert.equal(noSpec.rc, 1);
  has(noSpec.err, "--finish-epic needs the spec whose epic FIN finishes");

  // On the direct flow the task holds the review of the whole epic, and `jig spec ship` ships the epic from its branch.
  fs.writeFileSync(md, linked);
  configSet(dir, "git.flow", "direct");
  git(dir, "commit", "-q", "-am", "The direct flow");
  const direct = await startFinishing(dir);
  assert.equal(direct.rc, 0, direct.all);
  has(direct.err, "jig spec ship x");
  assert.match(stateOf(dir, "FIN"), /^finishes_epic: epic\/x$/m);
});

test("on the staging flow the epic itself is neither finished nor shipped, and its finishing task ships only without the spec", async (t) => {
  const dir = await base(t);
  finish(cutEpics().task("T-2", "T-2.txt", "work of T-2", "epic/x").mergeIn("epic/x", "task/T-2", "Merge T-2 into the epic")).branch("task/EARLY", "epic/x").apply(dir);
  git(dir, "checkout", "-q", "epic/x");
  const onEpic = await specEpicRun(dir, "x", "--finish");
  assert.equal(onEpic.rc, 1);
  has(onEpic.err, "on the staging flow epic/x reaches main through staging, as a task");
  assert.ok(fs.existsSync(path.join(dir, roadmapPath())), "the spec stays");

  readyFin(dir, "T0", "EARLY");
  const early = await taskShipRun(dir, new Stub(dir), "EARLY");
  assert.equal(early.rc, 1, early.all);
  has(early.err, "task/EARLY carries work of epic/x and does not finish it");

  readyFin(dir, "T0");
  const specShip = await specShipRun(dir, new Stub(dir));
  assert.equal(specShip.rc, 1, specShip.all);
  has(specShip.err, "ship this branch with `jig task ship FIN --message-file <file>`");
});

test("an epic that changes the git flow does not go to main past staging", async (t) => {
  const dir = await base(t);
  const h = cutEpics(["x", "y"]);
  const config = (flow: string, staging: string): string => `git.base_branch: main\nforge: github\ngit.branch_template: task/{id}\ngit.flow: ${flow}\ngit.staging_branch: ${staging}\n`;
  h.commit("epic/x", "Change the flow", { ".ai/config.yaml": config("direct", "staging") });
  h.commit("epic/y", "Change the staging branch", { ".ai/config.yaml": config("staging", "qa") });
  finish(h, "y").apply(dir);

  git(dir, "checkout", "-q", "epic/x");
  const direct = await specEpicRun(dir, "x", "--finish");
  assert.equal(direct.rc, 1, direct.all);
  has(direct.err, "epic/x has git.flow: direct, and main has staging. Change the git flow in a task of its own");
  git(dir, "rm", "-rq", ".ai/specs/x");
  message(dir);
  const shipped = await specShipRun(dir, new Stub(dir));
  assert.equal(shipped.rc, 1, shipped.all);
  has(shipped.err, "epic/x has git.flow: direct, and main has staging");
  git(dir, "reset", "-q", "--hard");

  readyFin(dir, "T0", "FIN", "y");
  const other = await taskShipRun(dir, new Stub(dir));
  assert.equal(other.rc, 1, other.all);
  has(other.err, "FIN carries epic/y and changes the git flow, which would take the epic past staging");
});
