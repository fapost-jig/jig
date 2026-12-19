// `branchIds`, the ids of `jig task promote --commit <sha> --all` (convention-test-layers, layer 2): the branches on origin
// that git.branch_template names a task's, whose tip the tested commit holds and the base does not — a task fixed after the
// test said and left, a resolved merge of the base taken, a branch never landed left unmentioned. The template and the origin
// that cannot be listed are promote-all-template.test.ts; the loop over the ids is promote-merge.test.ts. Moved from
// task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchIds, testedCommit } from "../src/core/task/promote.ts";
import { git, writeFile } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";
import { gitTry, Hist, has, lacks, promoteBase, promoteRun, rev, short } from "./promote-kit.ts";
import type { PromoRun } from "./promote-kit.ts";

const base = promoteBase("git");

/** The ids `--all` takes against the tested commit `commit` (staging's tip when "") and what it said. */
async function allIds(dir: string, commit = "", wrapExec?: CoreCtxOpts["wrapExec"]): Promise<{ ids: string[]; p: PromoRun; csha: string }> {
  const p = promoteRun(dir, wrapExec === undefined ? {} : { wrapExec });
  const { csha, baseSha } = await testedCommit(p.ctx, commit, "main", "staging");
  return { ids: await branchIds(p.run, "main", "staging", csha, baseSha), p, csha };
}

// --all on a CI runner with no workspace: ids come from the branch names on origin, and only a branch whose tip the tested
// commit holds and the base does not is promoted. One tested and fixed after the test is named as skipped; one never tested
// is not mentioned.
test("all takes only tested branches that are not in the base", async (t) => {
  const dir = await base(t);
  new Hist()
    .task("T-2", "two.txt", "work of T-2")
    .land("T-2")
    .mergeIn("main", "task/T-2", "Merge T-2") // tested and already merged into main
    .task("T-3", "three.txt", "work of T-3") // pushed, never landed
    .task("T-4", "four.txt", "work of T-4")
    .land("T-4")
    .commit("feature/x", "Feature x", { "x.txt": "x\n" }, { from: "main" }) // not a task branch
    .apply(dir);
  const tested = rev(dir, "origin/staging");
  // T-4 was tested, then fixed.
  new Hist().exists("task/T-4", { "four.txt": "work of T-4\n" }).commit("task/T-4", "Fix of T-4 after the test", { "four.txt": "work of T-4\nfix\n" }).apply(dir);
  const { ids, p } = await allIds(dir, tested);
  assert.deepEqual(ids, ["T-1"]);
  has(p.out(), `task promote: skipped T-4: it has commits the tested commit ${short(dir, tested)} does not have; promote it after they are tested`);
  lacks(p.out(), "skipped T-3");
  lacks(p.out(), "skipped T-2");
});

// --all judges a resolved merge of the base as one task's promotion does: not untested work, so the task is promoted rather
// than skipped.
test("all takes a branch with a resolved merge of the base", async (t) => {
  const dir = await base(t);
  new Hist()
    .commit("main", "Main changes shared.txt", { "shared.txt": "main side\n" })
    .commit("task/T-1", "T-1 changes shared.txt", { "shared.txt": "task side\n" })
    .land("T-1", "task/T-1", "Land T-1 on staging", { "shared.txt": "task side\n" })
    .apply(dir);
  const tested = rev(dir, "origin/staging");
  gitTry(dir, "merge", "-q", "origin/main");
  writeFile(dir, "shared.txt", "resolved\n");
  git(dir, "add", "shared.txt");
  git(dir, "commit", "-q", "--no-edit");
  git(dir, "push", "-q", "origin", "task/T-1");
  const { ids, p } = await allIds(dir, tested);
  assert.deepEqual(ids, ["T-1"]);
  lacks(p.out(), "skipped T-1");
});

// A branch never landed stays unmentioned by --all, a merge of the base on it included: it has nothing in the tested commit.
test("all says nothing of a never landed branch with a merge of the base", async (t) => {
  const dir = await base(t);
  const tested = rev(dir, "origin/staging");
  new Hist().task("T-3", "three.txt", "work of T-3").commit("main", "Main moves", { "main.txt": "main moves\n" }).mergeIn("task/T-3", "main", "Merge main into task/T-3").apply(dir);
  const { ids, p } = await allIds(dir, tested);
  assert.deepEqual(ids, ["T-1"]);
  lacks(p.out(), "T-3");
});
