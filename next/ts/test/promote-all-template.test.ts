// `branchIds` and the template and the origin it reads (convention-test-layers, layer 2): nothing tested that is not in the base,
// the ids following git.branch_template, a template with nothing before {id} refused, and origin that cannot be listed
// refused. What a tested branch is judged by is promote-all.test.ts. Moved from task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchIds, testedCommit } from "../src/core/task/promote.ts";
import type { CoreCtxOpts } from "./kit.ts";
import { configSet, gitFailsOn, Hist, has, lacks, promoteBase, promoteRun, refusal } from "./promote-kit.ts";
import type { PromoRun } from "./promote-kit.ts";

const base = promoteBase("git");

/** The ids `--all` takes against the tested commit `commit` (staging's tip when "") and what it said. */
async function allIds(dir: string, commit = "", wrapExec?: CoreCtxOpts["wrapExec"]): Promise<{ ids: string[]; p: PromoRun; csha: string }> {
  const p = promoteRun(dir, wrapExec === undefined ? {} : { wrapExec });
  const { csha, baseSha } = await testedCommit(p.ctx, commit, "main", "staging");
  return { ids: await branchIds(p.run, "main", "staging", csha, baseSha), p, csha };
}

test("all with nothing tested that is not in the base is nothing to do", async (t) => {
  const dir = await base(t);
  new Hist().mergeIn("main", "task/T-1", "Merge T-1").apply(dir);
  const { ids } = await allIds(dir);
  assert.deepEqual(ids, []);
});

// The ids --all reads follow git.branch_template.
test("all follows the branch template", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.branch_template", "work/{id}-x");
  new Hist().mergeIn("main", "task/T-1", "Merge T-1").commit("work/T-5-x", "Work of T-5", { "five.txt": "five\n" }, { from: "main" }).mergeIn("staging", "work/T-5-x", "Land T-5 on staging").apply(dir);
  const { ids } = await allIds(dir);
  assert.deepEqual(ids, ["T-5"]);
});

// A template with nothing before {id} would make every branch whose name is a valid id a task's, staging and main included:
// --all refuses it.
test("all refuses a template with no prefix", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.branch_template", "{id}");
  const p = promoteRun(dir);
  const { csha, baseSha } = await testedCommit(p.ctx, "", "main", "staging");
  const r = await refusal(branchIds(p.run, "main", "staging", csha, baseSha));
  assert.equal(r.code, "usage");
  has(r.message, "task promote: --all cannot tell a task branch by git.branch_template {id}");
  lacks(p.out(), "promoting");
});

// Origin's branches that cannot be listed refuse the run: --all cannot tell what the tested commit holds.
test("all refuses when origin cannot be listed", async (t) => {
  const dir = await base(t);
  const r = await refusal(allIds(dir, "", gitFailsOn("ls-remote")));
  assert.equal(r.code, "failed");
  has(r.message, "task promote: could not list the branches on origin, so --all cannot tell which tasks the tested commit holds.");
  has(r.message, "could not read from remote repository");
});

