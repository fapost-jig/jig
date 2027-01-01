// agent.git_staging: which setting the git level of a task comes from, and the words that name it
// (convention-test-layers, layer 2; adr-20261114-landing-on-staging-has-its-own-git-level). `shipGit` as a table over one
// shipped project: a task that goes into the staging branch reads the staging level; the base branch, an epic, the direct
// flow and a run with `autopilot.git` do not. Then the refusals of a ship, a landing and a request for review, and the
// route's lines. The commands that act on the level are staging-level-land, -ship and -flow-change (.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { landCommandRefusal, shipLevelRefusal } from "../src/core/task/actions.ts";
import { taskRequestReview } from "../src/core/task/prdo.ts";
import { shipGit, taskRoute } from "../src/core/task/route.ts";
import { configSet, landBase, refusal, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { coreCtx, writeFile } from "./kit.ts";

const base = landBase("shipped");

/** The clone's own settings, whole: what a row does not name is unset. */
const settings = (dir: string, ...lines: string[]): void => writeFile(dir, ".ai/config.local.yaml", `${lines.join("\n")}\nagent.ci_timeout: 0\n`);

/** T-1's run on autopilot. */
const running = (dir: string): void => rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\nautopilot_mode: attended\n$1"));

test("the level of a task that goes into the staging branch is agent.git_staging, lower or higher, and autopilot.git in a run that has it", async (t) => {
  const dir = await base(t);
  const level = async (scope: "task" | "base" = "task"): Promise<string> => {
    const g = await shipGit(coreCtx(dir), "T-1", scope);
    return `${g.level} ${g.key} ${g.ok}`;
  };
  settings(dir, "agent.git: merge", "agent.git_staging: pr");
  assert.equal(await level(), "pr agent.git_staging true");
  settings(dir, "agent.git: none", "agent.git_staging: merge");
  assert.equal(await level(), "merge agent.git_staging true");
  // A pull request into the base branch is agent.git's.
  assert.equal(await level("base"), "none agent.git true");
  settings(dir, "agent.git: merge", "agent.git_staging: yolo");
  assert.equal(await level(), "yolo agent.git_staging false");
  // autopilot.git speaks for a run only.
  settings(dir, "agent.git: none", "agent.git_staging: merge", "autopilot.git: push");
  assert.equal(await level(), "merge agent.git_staging true");
  running(dir);
  assert.equal(await level(), "push autopilot.git true");
  settings(dir, "agent.git: pr", "agent.git_staging: merge");
  assert.equal(await level(), "merge agent.git_staging true");
});

test("a pull request into the base branch, a task of an epic and the direct flow never read the staging level", async (t) => {
  const dir = await base(t);
  settings(dir, "agent.git: pr", "agent.git_staging: merge");
  const level = async (): Promise<string> => {
    const g = await shipGit(coreCtx(dir), "T-1");
    return `${g.level} ${g.key}`;
  };
  // A task that changed the flow: its pull request is recorded into main.
  rewriteState(dir, (x) => x.replace("pr_into: staging", "pr_into: main"));
  assert.equal(await level(), "pr agent.git");
  rewriteState(dir, (x) => x.replace("pr_into: main", "pr_into: staging").replace(/^base_branch: .*$/m, "base_branch: epic/x"));
  assert.equal(await level(), "pr agent.git");
  rewriteState(dir, (x) => x.replace("base_branch: epic/x", "base_branch: main"));
  assert.equal(await level(), "merge agent.git_staging");
  configSet(dir, "git.flow", "direct");
  assert.equal(await level(), "pr agent.git");
});

test("the refusals of a ship, a run's landing and a request for review name the key the level came from, and the route shows the staging level", async (t) => {
  const dir = await base(t);
  settings(dir, "agent.git: merge", "agent.git_staging: none");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: agent.git_staging is none in this clone; the human commits");
  settings(dir, "agent.git: merge", "agent.git_staging: yolo");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: invalid agent.git_staging: yolo (expected none|commit|push|pr|merge)");

  settings(dir, "agent.git: merge", "agent.git_staging: commit");
  const asked = coreCtx(dir);
  const said = await refusal(taskRequestReview(asked, ["T-1", "--reviewer", "bob"], false, () => undefined, () => undefined));
  has(said.message, "this needs agent.git_staging: pr or merge (git level commit (agent.git_staging))");
  assert.deepEqual(asked.forge.calls, []);

  const route = async (): Promise<string> => taskRoute(coreCtx(dir), ["T-1"], () => undefined);
  settings(dir, "agent.git: pr", "agent.git_staging: merge");
  const out = await route();
  has(out, "autopilot git: pr (agent.git)\nautopilot git on staging: merge (agent.git_staging)\n");
  settings(dir, "agent.git: pr", "agent.git_staging: merge", "autopilot.git: pr");
  lacks(await route(), "autopilot git on staging");

  running(dir);
  assert.equal(await landCommandRefusal(coreCtx(dir), "T-1", false), "task land: landing T-1 on staging needs agent.git: merge (git level pr (autopilot.git))");
});
