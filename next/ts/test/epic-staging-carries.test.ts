// What the task that finishes an epic takes to main with it (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): never a merge of staging, wherever in the
// epic it was made, at the ship (`cleanBranchRefusal`) as at the promotion (`judgePromotion`); a version raise with a warning
// when main outran its release notes (`sendPromotion`). A fix after the test is epic-staging-judge.test.ts. Moved from
// epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanBranchRefusal } from "../src/core/task/land.ts";
import { judgePromotion, testedCommit } from "../src/core/task/promote.ts";
import { builtEpic, cutEpics, finish } from "./epic-kit.ts";
import { git } from "./kit.ts";
import { has, Hist, lacks, promoteBase, promoteRun, refusal, rev, send, sendInput } from "./promote-kit.ts";

const base = promoteBase("git");

test("staging merged into the epic, a task of it or the finishing branch is refused at ship and at promote", async (t) => {
  const dir = await base(t);
  const h = cutEpics(["x", "y", "z"]).colleague("staging", "untested.txt", "another's work");
  // In x staging came into the epic itself, in y into a task of it, in z into the branch that finishes it.
  for (const id of ["x", "y", "z"]) {
    h.task(`W-${id}`, `${id}.txt`, `work of ${id}`, `epic/${id}`);
    if (id === "y") h.mergeIn("task/W-y", "staging", "Merge staging");
    h.mergeIn(`epic/${id}`, `task/W-${id}`, `Merge W-${id} into the epic`).drop(`task/W-${id}`);
    if (id === "x") h.mergeIn("epic/x", "staging", "Merge staging");
    finish(h, id, `F-${id}`);
    if (id === "z") h.mergeIn("task/F-z", "staging", "Merge staging");
  }
  for (const id of ["x", "y", "z"]) h.land(`F-${id}`);
  h.apply(dir);
  const { run, m, ctx } = promoteRun(dir);
  const { csha, baseSha } = await testedCommit(ctx, "", "main", "staging");
  for (const id of ["F-x", "F-y", "F-z"]) {
    const ship = await refusal(cleanBranchRefusal(ctx, "task ship", id, `task/${id}`, "main", "staging"));
    has(ship.message, "through a merge of staging into the branch");
    const r = await refusal(judgePromotion(run, m, { id, branch: `task/${id}`, base: "main", staging: "staging", haveWs: false, csha, baseSha }));
    assert.equal(r.code, "carries-staging", id);
    has(r.message, "a merge of staging");
  }
});

test("a release epic is promoted with a warning when its notes do not describe all of main", async (t) => {
  const dir = await base(t);
  finish(builtEpic()).apply(dir);
  git(dir, "checkout", "-q", "task/FIN");
  const through = rev(dir, "origin/main");
  new Hist()
    .exists("task/FIN")
    .commit("task/FIN", `Raise the version\n\nRelease-Notes-Through: ${through}`, { VERSION: "1.1.0\n" })
    .apply(dir);
  const finishes = [{ name: "epic/x", tip: rev(dir, "origin/epic/x"), how: "finishes" as const }];
  const clean = promoteRun(dir);
  const input = sendInput(dir, { id: "FIN", epics: finishes });
  await send(clean, input);
  has(clean.out(), "it is a release");
  lacks(clean.out(), "the release notes do not describe");
  new Hist().colleague("main", "other.txt", "another promotion").apply(dir);
  const late = promoteRun(dir);
  await send(late, { ...input, baseSha: rev(dir, "origin/main") });
  has(late.out(), "warning: the release notes do not describe all of main: 1 commit(s) reached the base after");
  has(late.forge.createBody ?? "", "The release notes do not describe all of main");
});
