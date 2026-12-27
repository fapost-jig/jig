// `branchIds`, the ids of `jig task promote --all`, and the judgement of one task, where the work reached staging in a commit
// of its own, a squash (convention-test-layers, layer 2;
// adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent): it is on the tested commit by content, a fix made
// after it is not, and what is in the base is never told by content. A task the forge merged into main already is
// promote-squash-all.test.ts; a change made more than once and a branch this clone never fetched promote-squash-again.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allIds, has, Hist, judged, promoteBase, short, twoCommits } from "./promote-kit.ts";

const base = promoteBase("git");
const TWO = "first\nsecond\n";
const squashedOnStaging = (): Hist => twoCommits().commit("staging", "T-2 (#2)", { "two.txt": TWO });

test("a task squash-landed on staging is taken, and nothing keeps it back", async (t) => {
  const dir = await base(t);
  squashedOnStaging().apply(dir);
  const { ids } = await allIds(dir);
  assert.deepEqual(ids, ["T-2"]);
  assert.equal((await judged(dir, { id: "T-2" })).j.kind, "ok");
});

test("a task squash-landed on staging and fixed after the test is left out and named", async (t) => {
  const dir = await base(t);
  squashedOnStaging().commit("task/T-2", "Fix after the test", { "two.txt": `${TWO}fix\n` }).apply(dir);
  const { ids, p } = await allIds(dir);
  assert.deepEqual(ids, []);
  has(p.out(), `task promote: skipped T-2: it has commits the tested commit ${short(dir, "origin/staging")} does not have; promote it after they are tested`);
});

test("a task landed twice is taken when main has only its fix", async (t) => {
  const dir = await base(t);
  twoCommits().land("T-2").commit("task/T-2", "Hot fix of T-2", { "hot.txt": "hot fix\n" }).land("T-2").commit("main", "Hot fix of T-2", { "hot.txt": "hot fix\n" }).apply(dir);
  assert.deepEqual((await allIds(dir)).ids, ["T-2"]);
});

test("a task squashed into staging is taken when main has only the fix landed after", async (t) => {
  const dir = await base(t);
  squashedOnStaging().commit("task/T-2", "Hot fix of T-2", { "hot.txt": "hot fix\n" }).land("T-2").commit("main", "Hot fix of T-2", { "hot.txt": "hot fix\n" }).apply(dir);
  assert.deepEqual((await allIds(dir)).ids, ["T-2"]);
  assert.equal((await judged(dir, { id: "T-2" })).j.kind, "ok");
});
