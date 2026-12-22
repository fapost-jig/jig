// The join of `jig task ship` and the landing (convention-test-layers, layer 2): `taskShip` through a context of the kit, from
// a task with its change staged. On the staging flow at agent.git merge the ship lands the pull request it opened and returns
// the landing's exit code (3: a person decides). The direct flow's words are land-ship-direct.test.ts. Moved from
// task-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskShip } from "../src/core/task/ship.ts";
import { Stub } from "./forge-stub.ts";
import { PR, landBase, landRun } from "./land-kit.ts";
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

test("at agent.git merge on the staging flow a ship lands the pull request it opened, and its exit code is the landing's: 3, a person decides", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const r = await ship(dir, stub);
  assert.equal(r.rc, 3, r.out + r.err);
  has(r.out, `pr ${PR}`);
  has(r.out, `task ship: ${PR} is not approved (no review). Ask the person: land without review — jig task land T-1 --without-review — or wait for review (the pull request stays open)`);
  lacks(r.out, "an unattended run waits");
  assert.equal(stub.mergeArgv, undefined);
});
