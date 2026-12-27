// An epic from its last task into staging (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): the finishing task is started from the
// epic, removes the spec, is reviewed and ships into staging as one task: the joins no test of one part reaches. From staging
// on it is epic-staging-whole-promote.test.ts; what each part refuses is epic-staging-ship, -judge and -ids.test.ts. Moved
// from epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specDone } from "../src/core/spec/done.ts";
import { builtEpic, message, reviewed, specEpicRun, startFinishing, taskShipRun, workspace } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { coreCtx, git } from "./kit.ts";
import { has, promoteBase, rev, rewriteState, stateOf } from "./promote-kit.ts";

const base = promoteBase("git");

test("the finishing task takes an epic from its tasks into staging alone", async (t) => {
  const dir = await base(t);
  builtEpic().apply(dir);
  git(dir, "checkout", "-q", "-B", "main", "origin/main");
  workspace(dir, "T-3", { status: "consolidated", base_branch: "epic/x", base_commit: rev(dir, "task/T-3~1") });
  workspace(dir, "FIN", { branch: "", class: "T1" });
  const started = await startFinishing(dir);
  assert.equal(started.rc, 0, started.all);
  has(started.err, "FIN finishes epic/x and goes into main through staging");
  assert.equal(rev(dir, "task/FIN"), rev(dir, "origin/epic/x"));
  assert.match(stateOf(dir, "FIN"), /^base_branch: main$/m);
  assert.match(stateOf(dir, "FIN"), /^finishes_epic: epic\/x$/m);

  // Its items did not all come by their route (T-3 was squashed): the finishing task's class has a review.
  rewriteState(dir, "FIN", (x) => `${x.replace(/^status: .*$/m, "status: ready").replace(/^class: .*$/m, "class: T2")}knowledge_consolidated: true\n`);
  const fin = await specEpicRun(dir, "x", "--finish");
  assert.equal(fin.rc, 0, fin.all);
  has(fin.err, "jig task ship FIN --message-file <file>");
  message(dir);
  await reviewed(dir);
  let done = "";
  await specDone(async () => coreCtx(dir), ["FIN"], { out: (s) => (done += s), err: (s) => (done += s) });
  has(done, "is removed here; nothing to check for FIN");

  const stub = new Stub(dir);
  const shipped = await taskShipRun(dir, stub);
  assert.equal(shipped.rc, 0, shipped.all);
  has(shipped.out, "task ship: FIN finishes epic/x; it reaches main through staging, as one task");
  has(shipped.out, "task(s) cut from epic/x are not in it: T-3");
  has(stub.createArgv ?? "", "--base\nstaging\n--head\ntask/FIN\n");
});
