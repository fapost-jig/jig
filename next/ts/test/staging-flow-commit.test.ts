// `jig task ship` on the staging flow at git level `commit` (convention-test-layers, layer 2), whole: it commits and stops,
// and since nothing goes near the staging branch, a clone without its own ref of it is not stopped.

import assert from "node:assert/strict";
import { test } from "node:test";
import { landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, originHas, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

test("at commit the ship commits and stops, with no local staging branch", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "commit");
  git(dir, "branch", "-q", "-D", "staging");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "stopped at commit: push is the human's");
  assert.notEqual(headOf(dir), before);
  assert.ok(!originHas(dir, "task/T-1"), "nothing pushed");
  assert.deepEqual(run.ctx.forge.calls, []);
});
