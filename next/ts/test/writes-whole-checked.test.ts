// A write refused in validation leaves the branch where it was, and the next one is checked against the new base.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, ROADMAP, clone, mergedAndMovedOn, roadmap } from "./writes-kit.ts";

test("a write refused in validation leaves the branch where it was, and the next sees the new base", async (t) => {
  const c = clone(t);
  const old = mergedAndMovedOn(c, { [ROADMAP]: `${roadmap(["First"])}\n## Phase 3 — Three\n` });
  c.level("commit");

  const refused = await c.add("Nowhere", { phase: "9" });
  assert.notEqual(refused.code, "");
  assert.equal(c.rev(BRANCH), old);
  c.gone();

  await c.added("Second", { phase: "3" });
  assert.equal(c.rev(`${BRANCH}^`), c.rev("main"));
  c.gone();
});
