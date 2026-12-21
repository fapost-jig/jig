// What a ship on the direct flow says of an autopilot run (convention-test-layers, layer 2): `taskShip` through a context of the
// kit, from a task with its change staged. A ship that did not merge says the run is still on and how to end it; one that merged
// says nothing of a run. Moved from task-land-human.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskShip } from "../src/core/task/ship.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { configSet, landBase, landRun, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";

const base = landBase("unshipped");
const SHIP = ["T-1", "--message-file", "msg.txt"];

/** `jig task ship T-1 --message-file msg.txt` in the project, its forge `stub`: the exit code and what it said. */
async function ship(dir: string, stub: Stub): Promise<{ rc: number; out: string; err: string }> {
  const r = landRun(dir, { stub });
  let out = "";
  let err = "";
  const rc = await taskShip(r.ctx, SHIP, dir, (s) => (out += s), (s) => (err += s));
  return { rc, out, err };
}

test("on the direct flow a ship that did not merge says its run is still on and how to end it; one that merged says nothing of a run", async (t) => {
  let dir = await base(t);
  configSet(dir, "git.flow", "direct");
  git(dir, "add", ".ai/config.yaml");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\n$1"));
  const stub = new Stub(dir);
  stub.checks = "fail";
  let r = await ship(dir, stub);
  assert.equal(r.rc, 0, r.out + r.err);
  has(r.out, "not merged: a check failed");
  has(r.out, 'autopilot: the run of T-1 is still on: ship again once it can merge, or end it: jig task autopilot T-1 end --reason "not merged: <why>"');

  dir = await base(t);
  configSet(dir, "git.flow", "direct");
  git(dir, "add", ".ai/config.yaml");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\n$1"));
  r = await ship(dir, new Stub(dir));
  assert.equal(r.rc, 0, r.out + r.err);
  has(r.out, "merged https://");
  lacks(r.out, "is still on");
});
