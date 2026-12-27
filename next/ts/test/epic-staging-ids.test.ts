// A task of an open epic does not go to main apart from it (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): told by git from a branch that carries
// the epic, else by the forge's pull request into it, on a CI runner with no workspace as well. `judgePromotion` of the named
// task and `branchIds` of `--all`. The tasks an epic does not hold are epic-staging-others.test.ts, the finishing task
// epic-staging-judge.test.ts, epics with no spec promote-squash-epic.test.ts. Moved from epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { builtEpic, cutEpics, workspace } from "./epic-kit.ts";
import { allIds, has, judgedRefusal, PromoForge, promoteBase } from "./promote-kit.ts";

const base = promoteBase("git");

/** The forge lists a merged pull request from <branch> into the epic. */
function intoEpic(branch: string): PromoForge {
  const f = new PromoForge();
  const gh = f.gh.bind(f);
  f.gh = (args) => (args.join(" ").startsWith(`pr list --head ${branch} --state merged --json url,baseRefName`) ? { code: 0, stdout: "epic/x\thttps://github.com/example/example/pull/9\t2026-12-01T00:00:00Z\n" } : gh(args));
  return f;
}

// As a pipeline that lands every task branch would: cut from the epic's latest commit, so it has all of the epic.
test("a task cut from the epic that staging got on its own is not promoted alone", async (t) => {
  const dir = await base(t);
  builtEpic().task("T-4", "T-4.txt", "work of T-4", "epic/x").land("T-4").apply(dir);
  const r = await judgedRefusal(dir, { id: "T-4" });
  assert.equal(r.code, "wrong-flow");
  has(r.message, "task/T-4 carries work of epic/x and does not finish it");
  const { ids, p } = await allIds(dir);
  assert.deepEqual(ids, []);
  has(p.out(), "skipped T-4: it carries work of epic/x, which reaches main with that branch\n");
});

test("an ordinary task that merged a task of the epic does not take part of the epic along", async (t) => {
  const dir = await base(t);
  cutEpics()
    .colleague("epic/x", "e1.txt", "the epic's own")
    .task("T-2", "T-2.txt", "work of T-2", "epic/x")
    .colleague("epic/x", "e2.txt", "the epic moves on")
    .task("T-6", "six.txt", "work of T-6")
    .mergeIn("task/T-6", "task/T-2", "Merge T-2")
    .land("T-6")
    .apply(dir);
  const r = await judgedRefusal(dir, { id: "T-6" });
  assert.equal(r.code, "wrong-flow");
  has(r.message, "task/T-6 carries work of epic/x and does not finish it");
  const { ids, p } = await allIds(dir);
  assert.deepEqual(ids, []);
  has(p.out(), "skipped T-6: it carries work of epic/x");
});

// T-3 was cut while the epic stood at main, so git cannot tell; its workspace was filed here and started elsewhere.
test("a task of the epic that git cannot tell is told by its pull request into the epic", async (t) => {
  const dir = await base(t);
  cutEpics().task("T-3", "T-3.txt", "work of T-3", "epic/x").commit("epic/x", "T-3 into the epic (#9)", { "T-3.txt": "work of T-3\n" }).land("T-3").apply(dir);
  workspace(dir, "T-3", { branch: "" });
  const r = await judgedRefusal(dir, { id: "T-3", haveWs: true, forge: intoEpic("task/T-3") });
  assert.equal(r.code, "wrong-flow");
  has(r.message, "task/T-3 is a task of epic/x: its pull request goes there");
  const { ids, p } = await allIds(dir, "", { forge: intoEpic("task/T-3") });
  assert.deepEqual(ids, []);
  has(p.out(), "skipped T-3: its pull request goes into epic/x, which reaches main with its finishing task\n");
});
