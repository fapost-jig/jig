// The review of an epic's work at the ship of its finishing task on the staging flow (convention-test-layers, layer 2;
// adr-20261216-an-epic-is-finished-only-over-reviewed-work): `jig task ship` asks the audit of the epic
// (`epicFinishRefusal`) before anything is committed. What the audit finds is epic-gaps-*.test.ts. Moved from
// epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cutEpics, finish, readyFin, reviewed, taskShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { has, lacks, promoteBase, rev, stateOf } from "./promote-kit.ts";

const base = promoteBase("git");

test("a finishing task without a review in its route is refused over a hand-made commit, and with one it ships", async (t) => {
  const dir = await base(t);
  finish(cutEpics().colleague("epic/x", "hand.txt", "by hand", "Hand-made change")).apply(dir);
  readyFin(dir, "T1");
  const before = rev(dir, "HEAD");
  const refused = await taskShipRun(dir, new Stub(dir));
  assert.equal(refused.rc, 1, refused.all);
  has(refused.err, "Hand-made change");
  has(refused.err, "jig task set FIN class T2");
  has(refused.err, "Nothing was committed");
  assert.equal(rev(dir, "HEAD"), before);
  assert.doesNotMatch(stateOf(dir, "FIN"), /^shipped_head:/m);

  readyFin(dir, "T2");
  await reviewed(dir);
  const shipped = await taskShipRun(dir, new Stub(dir));
  assert.equal(shipped.rc, 0, shipped.all);
  lacks(shipped.all, "Hand-made change");
  assert.match(stateOf(dir, "FIN"), new RegExp(`^shipped_head: ${before}$`, "m"));
});
