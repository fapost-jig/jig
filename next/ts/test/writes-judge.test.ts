// What a write finds on its branch once the pull request is over, by the forge's word (`OwnTree.judge`,
// adr-20261104-a-write-goes-in-jigs-own-tree): merged without the last edit, and merged with it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, ROADMAP, clone, dropOnOrigin, mergedWithoutTheTip, roadmap, waiting } from "./writes-kit.ts";
import type { Clone } from "./writes-kit.ts";

/** The write's pull request merged by squash, and main changed the same file again: only the forge can say it landed. */
function squashedThenChanged(c: Clone): string {
  const tip = waiting(c);
  c.baseGets({ [ROADMAP]: roadmap(["First", "Later"]) }, "squashed and changed");
  c.gh.over("MERGED");
  return tip;
}

test("a merged pull request that did not hold the tip leaves the branch to go on", async (t) => {
  const c = clone(t);
  const { second } = mergedWithoutTheTip(c);
  const j = await c.judged();
  assert.deepEqual([j.j, j.tip, j.local], ["spent", second, second], j.message);
});

test("so does one whose branch origin has dropped since", async (t) => {
  const c = clone(t);
  const { second } = mergedWithoutTheTip(c);
  dropOnOrigin(c);
  const j = await c.judged();
  assert.deepEqual([j.j, j.tip], ["spent", second], j.message);
});

test("a merged pull request that held the tip ends the branch, also when origin and the tracking ref have lost it", async (t) => {
  for (const pruned of [false, true]) {
    const c = clone(t);
    const tip = squashedThenChanged(c);
    if (pruned) {
      dropOnOrigin(c);
      c.git("update-ref", "-d", `refs/remotes/origin/${BRANCH}`);
    }
    const j = await c.judged();
    assert.deepEqual([j.j, j.why, j.tip], ["gone", "merged", tip], `tracking ref pruned: ${pruned} ${j.message}`);
  }
});

test("a merged pull request is over when the edit goes to another base than it did", async (t) => {
  const c = clone(t);
  squashedThenChanged(c);
  c.openEpic();
  const j = await c.judged("epic/idea-x");
  assert.deepEqual([j.j, j.why], ["gone", "merged"], j.message);
});
