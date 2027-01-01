// A write whose edit goes into another base than the one its branch waits for: refused while it waits, a new name once it is
// over, and the branch its record names is the one it keeps to.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, PR, ROADMAP, clone, roadmap, waiting } from "./writes-kit.ts";

const EPIC = "epic/idea-x";

test("a write that still waits for another base is refused and left as it was", async (t) => {
  const c = clone(t);
  const tip = waiting(c);
  const record = c.record();
  c.openEpic();

  const r = await c.opened(EPIC);

  assert.equal(r.code, "write-still-waits", r.message);
  assert.ok(r.message.includes(`${BRANCH} still waits to go into main (${PR}), and this edit goes into ${EPIC}`), r.message);
  assert.equal(c.rev(BRANCH), tip);
  assert.equal(c.originRev(BRANCH), tip);
  assert.deepEqual(c.record(), record);
  assert.ok(!c.branches().includes(`${BRANCH}-2`));
  c.gone();
});

test("after a squash merge and a new epic what landed is not sent again", async (t) => {
  const c = clone(t);
  waiting(c);
  c.baseGets({ [ROADMAP]: roadmap(["First", "Later"]) }, "squashed and changed");
  c.gh.over("MERGED");
  c.openEpic();

  const w = await c.opened(EPIC);
  assert.deepEqual([w.branch, w.isNew, w.head], [`${BRANCH}-2`, true, c.rev(EPIC)], w.message);
});
