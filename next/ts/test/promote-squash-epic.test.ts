// `jig task promote --all` and an epic's tasks (convention-test-layers, layer 2; `branchIds` through `leaveToEpics`): a task
// whose work an epic holds, by its commits or whole by content, reaches the base with the epic and is left out by name; a task
// that only shares something with one is taken. The epics here are branches cut by hand, with no spec: the ones `jig spec epic`
// makes are epic-staging-*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { allIds, has, Hist, lacks, PromoForge, promoteBase, rev, twoCommits } from "./promote-kit.ts";

const base = promoteBase("git");
const TWO = "first\nsecond\n";
const BELONGS = "task promote: skipped T-2: it carries work of epic/x, which reaches main with that branch; name the task to promote it alone";

test("a task merged into an epic is left to it, and another is taken", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "first").land("T-2").branch("epic/x", "main").mergeIn("epic/x", "task/T-2", "Merge T-2 into the epic").apply(dir);
  const { ids, p } = await allIds(dir, "", { env: { CI: "true" } });
  assert.deepEqual(ids, ["T-1"]);
  has(p.out(), BELONGS);
});

test("a task squashed into an epic and onto staging is left to the epic", async (t) => {
  const dir = await base(t);
  twoCommits().commit("staging", "T-2 (#2)", { "two.txt": TWO }).branch("epic/x", "main").commit("epic/x", "T-2 into the epic (#4)", { "two.txt": TWO }).apply(dir);
  const { ids, p } = await allIds(dir, "", { env: { CI: "true" } });
  assert.deepEqual(ids, []);
  has(p.out(), BELONGS);
});

test("a task squashed into an epic that then resolved a conflict with main is taken", async (t) => {
  const dir = await base(t);
  const resolved = { "two.txt": "first and other\n" };
  twoCommits()
    .branch("epic/x", "main")
    .commit("epic/x", "T-2 into the epic (#4)", { "two.txt": TWO })
    .colleague("main", "two.txt", "other")
    .mergeIn("task/T-2", "main", "Merge main, resolved", resolved)
    .land("T-2")
    .apply(dir);
  assert.deepEqual((await allIds(dir)).ids, ["T-2"]);
});

test("a task whose workspace records an epic as its base is left to the epic", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "first").land("T-2").apply(dir);
  writeFile(dir, ".ai/workspace/tasks/T-2/state", "id: T-2\nstatus: in_progress\nbranch: task/T-2\nbase_branch: epic/x\n");
  const { ids, p } = await allIds(dir);
  assert.deepEqual(ids, ["T-1"]);
  has(p.out(), "task promote: skipped T-2: it carries work of epic/x, which reaches main with that branch\n");
});

test("a task with one change equal to an epic's is taken", async (t) => {
  const dir = await base(t);
  new Hist()
    .mergeIn("main", "task/T-1", "Merge T-1")
    .branch("epic/x", "main")
    .task("T-2", "VERSION", "1.0.1")
    .commit("task/T-2", "Second of T-2", { "two.txt": "real work\n" })
    .land("T-2", "task/T-2", "Land T-2", { VERSION: "1.0.1\n" })
    .colleague("epic/x", "VERSION", "1.0.1")
    .apply(dir);
  assert.deepEqual((await allIds(dir)).ids, ["T-2"]);
});

// Its own pull request never merged: whether the other branch kept its work is not guessed.
test("a task is judged by itself when a squash to main brought a branch that undid its work", async (t) => {
  const dir = await base(t);
  new Hist()
    .mergeIn("main", "task/T-1", "Merge T-1")
    .task("T-3", "three.txt", "work of T-3")
    .land("T-3")
    .task("T-2", "two.txt", "work of T-2")
    .mergeIn("task/T-2", "task/T-3", "Merge T-3")
    .commit("task/T-2", "Without T-3", { "three.txt": null })
    .land("T-2", "task/T-2", "Land T-2", { "three.txt": null })
    .commit("main", "T-2 (#5)", { "two.txt": "work of T-2\n" })
    .apply(dir);
  const forge = new PromoForge();
  forge.mergedPr("T-2", rev(dir, "origin/task/T-2"));
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, ["T-3"]);
  lacks(p.out(), "skipped T-3");
});
