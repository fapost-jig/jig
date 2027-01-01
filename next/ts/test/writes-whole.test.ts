// Two `jig spec item add`s whole, after the branch was merged and the base went on: the same name goes on from the new base,
// with nothing of the base undone, the merged pull request is left behind and the next edit shares the branch.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone, mergedAndMovedOn } from "./writes-kit.ts";

test("after a merge the next writes go on the same name from the new base", async (t) => {
  const c = clone(t);
  mergedAndMovedOn(c);
  c.level("push");
  const base = c.rev("main");

  const second = await c.added("Second");
  assert.deepEqual([second.branch, second.commits, second.pushed, second.pr], [BRANCH, 1, true, null]);
  assert.equal(c.rev(`${BRANCH}^`), base);
  assert.equal(c.git("show", `${BRANCH}:later.txt`), "later");

  const third = await c.added("Third");
  assert.deepEqual([third.branch, third.commits], [BRANCH, 2]);
  c.gone();
});
