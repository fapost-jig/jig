// What `jig task promote` refuses before it judges the branch (convention-test-layers, layer 2): the rights (a runner's
// pipeline, a checkout's `agent.git`, a person's own promotion, autopilot, a task of an epic), the project that is not on the
// staging flow, and the key `task set` refuses. The base project has T-1 filed and started by the core, so the rights see a
// workspace; a task with no workspace is a runner's. What needs origin — a clone too shallow to judge, a branch origin lacks
// or cannot be fetched, the tested commit named — is promote-gates-fetch.test.ts. Moved from task-promote.test.ts and
// task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { NeedsPerson, promoteRights } from "../src/core/task/promote.ts";
import { taskSet } from "../src/core/task/set.ts";
import { configSet, has, localSet, promoteBase, promoteCall, promoteRun, refusal, rewriteState, stateOf } from "./promote-kit.ts";

const base = promoteBase("workspace");

test("promote_url is refused by task set, and not written", async (t) => {
  const dir = await base(t);
  let said = "";
  await assert.rejects(taskSet(promoteRun(dir).ctx, ["T-1", "promote_url", "https://example.invalid/1"], (s) => (said += s)), JigError);
  assert.ok(!/promote_url: https:\/\/example.invalid/.test(stateOf(dir, "T-1")), `the refused key must not be written ${said}`);
});

// A clone of origin with no workspace, no queue and no agent.git is a runner's: its pipeline's rights are the team's decision.
test("a runner with no workspace needs no agent.git", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const p = promoteRun(dir, { env: { CI: "true" } });
  assert.deepEqual(await promoteRights(p.run, "T-2", "main"), { haveWs: false, branch: "task/T-2", runner: true, level: "" });
});

test("a checkout with no workspace needs agent.git pr, whatever CI says of it", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const p = promoteRun(dir);
  await assert.rejects(promoteRights(p.run, "T-2", "main"), NeedsPerson);
  has(p.err(), "task promote: agent.git is none in this clone; opening the pull request into main is the person's. Nothing was pushed.");
  const off = promoteRun(dir, { env: { CI: "false" } });
  await assert.rejects(promoteRights(off.run, "T-2", "main"), NeedsPerson);
  assert.equal((await promoteRights(promoteRun(dir, { byHuman: true }).run, "T-2", "main")).level, "", "a person's promotion does not read it");
});

// CI set in a person's checkout (some tools export it) is no runner where the task's workspace is: the person's agent.git
// still decides.
test("CI set in a checkout with the workspace still needs agent.git", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const p = promoteRun(dir, { env: { CI: "1" } });
  await assert.rejects(promoteRights(p.run, "T-1", "main"), NeedsPerson);
  has(p.err(), "task promote: agent.git is none in this clone; opening the pull request into main is the person's. Nothing was pushed.");
  const levels = await promoteRights(promoteRun(dir, { env: { CI: "1" }, byHuman: true }).run, "T-1", "main");
  assert.deepEqual([levels.haveWs, levels.runner, levels.level], [true, false, ""]);
});

test("under --json a level below pr is a coded refusal, not a person's exit", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const r = await refusal(promoteRights(promoteRun(dir, { json: true }).run, "T-1", "main"));
  assert.equal(r.code, "git-level");
  has(r.message, "agent.git is none in this clone");
});

test("a task of an epic is refused: the staging flow does not apply to it", async (t) => {
  const dir = await base(t);
  rewriteState(dir, "T-1", (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const r = await refusal(promoteRights(promoteRun(dir).run, "T-1", "main"));
  has(r.message, "task promote: T-1 is cut from epic/x, not main; the staging flow does not apply to it");
});

test("a task on autopilot is refused, on a runner too", async (t) => {
  const dir = await base(t);
  rewriteState(dir, "T-1", (x) => `${x}autopilot: on\n`);
  for (const env of [{} as Record<string, string>, { CI: "true" }]) {
    const r = await refusal(promoteRights(promoteRun(dir, { env }).run, "T-1", "main"));
    assert.equal(r.code, "autopilot-running");
    has(r.message, "runs on autopilot, which never promotes");
  }
});

test("a person's promotion is refused as the actions table says: an epic's task, autopilot, a task not waiting at staging", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  rewriteState(dir, "T-1", (x) => x.replace(/^status: .*$/m, "status: active"));
  const waiting = await promoteCall(dir, ["T-1", "--by", "human"], { json: true });
  assert.equal(waiting.refused?.code, "failed");
  has(waiting.refused?.message ?? "", "is not waiting at the staging branch for a test signal");
  rewriteState(dir, "T-1", (x) => x.replace(/^status: .*$/m, "status: ready"));
  rewriteState(dir, "T-1", (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const epic = await promoteCall(dir, ["T-1", "--by", "human"], { json: true });
  assert.equal(epic.refused?.code, "wrong-flow");
  has(epic.refused?.message ?? "", "is cut from epic/x");
  rewriteState(dir, "T-1", (x) => x.replace(/^base_branch:.*$/m, "base_branch: main"));
  rewriteState(dir, "T-1", (x) => `${x}autopilot: on\n`);
  const auto = await promoteCall(dir, ["T-1", "--by", "human"], { json: true });
  assert.equal(auto.refused?.code, "autopilot-running");
  assert.equal(auto.forge.createArgv, undefined);
});

test("a project off the staging flow is refused", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.flow", "direct");
  const r = await promoteCall(dir, ["T-1"]);
  has(r.refused?.message ?? "", "task promote: the git flow is direct, not staging; a task reaches main by jig task ship");
  assert.equal(r.forge.createArgv, undefined);
});
