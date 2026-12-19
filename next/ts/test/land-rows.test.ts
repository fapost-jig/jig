// What a person is offered to land or promote, and what withholds it (convention-test-layers, layer 2): the `land` and
// `promote` rows of the actions table as `task list --json` writes them for one task, the refusal of `jig task land` while the
// agent is on the task or a ship waits for CI, the refusal of `jig task merge-pr` while autopilot runs, and what a ship that
// did not merge says of a run that is still on. Moved from task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { git } from "./kit.ts";
import { configSet, landBase, landRun, localSet, rewriteState, taskFile } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { landCommandRefusal, mergePrCommandRefusal, prdoRefusalCode, shippingSince } from "../src/core/task/actions.ts";
import { taskJsonOne } from "../src/core/task/json.ts";
import { stillOn } from "../src/core/task/shipsteps.ts";

const base = landBase("shipped");

const LAND = '"id":"land","command":"jig task land T-1 --by human","offered":';
const PROMOTE = '"id":"promote","command":"jig task promote T-1 --by human","offered":';

/** The actions table's row of T-1, as `task list --json` writes the task. */
async function rows(dir: string): Promise<string> {
  return taskJsonOne(landRun(dir).ctx, "T-1");
}

/** A record of the ship of T-1 that has been waiting for CI since 2026-11-13T10:00:00Z, of the process `pid`. */
function shippingRecord(dir: string, pid: number): void {
  fs.mkdirSync(path.join(dir, ".ai", "runtime", "shipping"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "runtime", "shipping", "T-1"), `pid: ${pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${Math.floor(Date.now() / 1000) + 3600}\n`);
}

/** A process id that is gone: a process that ran and ended. */
const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid;

const AUTOPILOT = (x: string): string => x.replace(/^(created_at:)/m, "autopilot: on\n$1");

test("the land row is a person's: offered after a ship at agent.git pr, and at merge: it reads no git level", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "pr");
  has(await rows(dir), `${LAND}true,"reason":null`);
  localSet(dir, "agent.git", "merge");
  has(await rows(dir), `${LAND}true,"reason":null`);
});

test("the land row is withheld in the direct flow, with the reason", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.flow", "direct");
  has(await rows(dir), `${LAND}false,"reason":"task land: T-1 is not on the staging flow; a task in this project lands with jig task ship"`);
});

test("the land row is withheld while the agent is on the task or a ship waits for CI, with the reason", async (t) => {
  const dir = await base(t);
  rewriteState(dir, AUTOPILOT);
  has(await rows(dir), `${LAND}false,"reason":"task land: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent`);

  rewriteState(dir, (x) => x.replace(/^autopilot:.*\n/m, ""));
  shippingRecord(dir, process.pid);
  has(await rows(dir), `${LAND}false,"reason":"task land: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z and lands the pull request itself"`);
});

test("a record of a ship that is gone is no ship", async (t) => {
  const dir = await base(t);
  const run = landRun(dir);
  shippingRecord(dir, process.pid);
  assert.equal(shippingSince(run.ctx, "T-1"), "2026-11-13T10:00:00Z");
  shippingRecord(dir, deadPid());
  assert.equal(shippingSince(run.ctx, "T-1"), "");
  assert.equal(await landCommandRefusal(run.ctx, "T-1", true), "");
  shippingRecord(dir, process.pid);
  has(await landCommandRefusal(run.ctx, "T-1", true), "task land: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z");
});

test("a person's landing is not refused for a run that has stopped, where the agent's own word is", async (t) => {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: stopped\nautopilot_mode: unattended\n$1"));
  const ctx = landRun(dir).ctx;
  assert.equal(await landCommandRefusal(ctx, "T-1", true), "");
  assert.equal(await landCommandRefusal(ctx, "T-1", false), "");
  rewriteState(dir, (x) => x.replace(/^autopilot: stopped$/m, "autopilot: on"));
  has(await landCommandRefusal(ctx, "T-1", true), "task land: T-1 runs on autopilot; the agent is on it, wait for it to stop");
});

test("the promote row waits for the test signal, is offered once parked, and is withheld while autopilot runs and in the direct flow", async (t) => {
  const dir = await base(t);
  has(await rows(dir), `${PROMOTE}false,"reason":"task promote: T-1 is not waiting at the staging branch for a test signal"`);

  // Its own work is on the staging branch, the task is ready: parked `signal`.
  git(dir, "push", "-q", "origin", "task/T-1:refs/heads/staging");
  git(dir, "fetch", "-q", "origin");
  has(await rows(dir), `${PROMOTE}true,"reason":null`);

  rewriteState(dir, AUTOPILOT);
  has(await rows(dir), `${PROMOTE}false,"reason":"task promote: T-1 runs on autopilot, which never promotes; stop it first"`);

  configSet(dir, "git.flow", "direct");
  has(await rows(dir), `${PROMOTE}false,"reason":"task promote: T-1 is not on the staging flow; a task in this project reaches main with jig task ship"`);
});

test("merge-pr is refused while autopilot runs, naming the run's last event and the road out; the code is autopilot-running", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.flow", "direct");
  rewriteState(dir, AUTOPILOT);
  fs.writeFileSync(taskFile(dir, "autopilot"), "2026-11-20T10:00:00Z\tstage\tanalyze\n2026-11-20T11:30:00Z\trepair\tcheck failed\n");
  const ctx = landRun(dir).ctx;

  const said = await mergePrCommandRefusal(ctx, "T-1");
  has(said, "T-1 runs on autopilot; the agent is on it, wait for it to stop");
  has(said, "its last event: repair at 2026-11-20T11:30:00Z");
  has(said, "if no agent is on it any more: jig task autopilot T-1 stop --reason <why>");
  lacks(said, "analyze");
  assert.equal(prdoRefusalCode(said), "autopilot-running");

  // No journal: only the road is named.
  fs.rmSync(taskFile(dir, "autopilot"), { force: true });
  const bare = await mergePrCommandRefusal(ctx, "T-1");
  has(bare, "T-1 runs on autopilot; the agent is on it, wait for it to stop");
  lacks(bare, "its last event");
  has(bare, "if no agent is on it any more: jig task autopilot T-1 stop --reason <why>");
});

test("a ship that did not merge says its run is still on and how to end it; one with no run says nothing", async (t) => {
  const dir = await base(t);
  let said = "";
  const out = (s: string): void => {
    said += s;
  };
  const ctx = landRun(dir).ctx;
  stillOn(ctx, "T-1", "a check failed", out);
  assert.equal(said, "", "no run of the task's own: nothing to say");

  rewriteState(dir, AUTOPILOT);
  stillOn(ctx, "T-1", "a check failed", out);
  assert.equal(said, 'autopilot: the run of T-1 is still on: ship again once it can merge, or end it: jig task autopilot T-1 end --reason "not merged: a check failed"\n');
  said = "";
  stillOn(ctx, "T-1", "", out);
  has(said, 'end --reason "not merged: <why>"');
});
