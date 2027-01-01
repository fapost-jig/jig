// The name a write takes once what it wrote has landed: the next free one, and the old branch is left as it was, here and
// on origin.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, ROADMAP, clone, roadmap, waiting } from "./writes-kit.ts";

test("after a squash merge a new name is cut, the old branch here and on origin is left alone, and the record follows", async (t) => {
  const c = clone(t);
  const old = waiting(c);
  c.baseGets({ [ROADMAP]: roadmap(["First"]) }, "squashed");
  assert.equal(await c.tree((ot) => ot.waiting("spec:idea-x")), false, "a write whose text is on the base still waits");

  const second = await c.added("Second");
  assert.equal(second.branch, `${BRANCH}-2`);
  assert.equal(second.commits, 1);
  assert.equal(c.rev(BRANCH), old);
  assert.equal(c.originRev(BRANCH), old);

  const next = await c.opened();
  assert.deepEqual([next.branch, next.isNew, next.head], [`${BRANCH}-2`, false, second.commit], next.message);
});
