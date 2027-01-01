// `jig spec item add` whole over a branch whose merged pull request did not hold its tip: the same name goes on, the list
// counts both edits that wait, and origin gets them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writesList } from "../src/core/owntree/writes.ts";
import { BRANCH, clone, mergedWithoutTheTip } from "./writes-kit.ts";

test("a write keeps what a merged pull request did not hold on the same branch", async (t) => {
  const c = clone(t);
  const { second } = mergedWithoutTheTip(c);

  const w = await c.added("Third");

  assert.equal(w.branch, BRANCH);
  assert.equal(c.rev(`${BRANCH}^`), second);
  assert.ok(!c.branches().includes(`${BRANCH}-2`));
  const ctx = c.ctx();
  const list = await writesList(async () => ctx, [], false, () => {});
  assert.ok(list.includes(`spec:idea-x  ${BRANCH} -> main  2 commit(s)`), list);
  assert.equal(c.originRev(BRANCH), c.rev(BRANCH));
});
