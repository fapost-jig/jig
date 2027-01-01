// A branch only origin has: a write goes on from its tip, and one that commits nothing does not make it here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone } from "./writes-kit.ts";
import { Hist } from "./promote-kit.ts";

test("a branch only on origin is cut at the commit from its tip, and a write that commits nothing does not make it", async (t) => {
  const c = clone(t);
  new Hist("none").exists("main").commit(BRANCH, "theirs", { "theirs.txt": "theirs\n" }, { from: "main" }).apply(c.dir);
  const tip = c.rev(BRANCH);
  c.git("branch", "-q", "-D", BRANCH);
  c.git("update-ref", "-d", `refs/remotes/origin/${BRANCH}`);

  const looked = await c.opened();
  assert.equal(looked.head, tip, looked.message);
  assert.deepEqual(c.branches(), ["main"], "a write that committed nothing made the branch");

  const w = await c.added("Second");
  assert.equal(c.rev(`${BRANCH}^`), tip);
  assert.equal(w.pushed, true);
});
