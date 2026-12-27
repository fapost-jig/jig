// The final pull request of an epic on the direct flow (convention-test-layers, layer 2; `jig spec ship` whole over the audit of
// core/task/epic-audit.ts, adr-20261216-an-epic-is-finished-only-over-reviewed-work): a refusal comes before anything is cut,
// committed, pushed or opened, and `finish/<spec>`, where the first run went, is not audited again. An epic that goes through is
// epic-gaps-ship-again.test.ts, one shipped from its finishing task's branch epic-gaps-ship-task.test.ts; what the audit finds
// epic-gaps-items, -finishing and -staged. Moved from epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { cutEpics, DIRECT, finish, message, readyFin, removalStaged, specShipRun, taskShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { gitTry, has, head, lacks, promoteScene, rev } from "./promote-kit.ts";

/** epic/x with a commit made by hand, epic/y with none, task/FIN cut from epic/x, and finish/x as a ship that stopped after its commit left it. */
const scene = promoteScene("epic-ship", () =>
  finish(cutEpics(["x", "y"], DIRECT).commit("epic/x", "Hand-made change", { "hand.txt": "by hand\n" }))
    .branch("finish/x", "task/FIN")
    .branch("task/FIN", "epic/x")
    .unpushed("finish/x"),
);

const hasRef = (dir: string, ref: string): boolean => gitTry(dir, "rev-parse", "--verify", "--quiet", `refs/heads/${ref}`).code === 0;

test("a final ship over a gap is refused before it cuts, commits, pushes or opens anything", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  git(dir, "branch", "-q", "-D", "finish/x");
  removalStaged(dir);
  const before = rev(dir, "HEAD");
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 1, r.all);
  has(r.err, "Hand-made change");
  has(r.err, "Nothing was committed, pushed or opened.");
  assert.equal(head(dir), "epic/x");
  assert.equal(rev(dir, "HEAD"), before);
  assert.ok(!hasRef(dir, "finish/x"), "finish/<id> was cut");
  assert.ok(!hasRef(path.join(dir, "origin.git"), "finish/x"), "finish/<id> was pushed");
  assert.equal(stub.createArgv, undefined);
});

// The first run asked it, before finish/<id> was cut: what is added there is the final pull request's own review.
test("on finish/<id> the audit is not asked again", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "finish/x");
  message(dir);
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  lacks(r.all, "Hand-made change");
  has(r.out, "pushed finish/x");
  assert.ok(hasRef(path.join(dir, "origin.git"), "finish/x"));
});

test("with no default branch here or on origin the final ship is refused", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/y");
  removalStaged(dir, "y");
  git(dir, "remote", "remove", "origin");
  git(dir, "branch", "-m", "main", "trunk");
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub, "y");
  assert.equal(r.rc, 1);
  has(r.err, "exists neither here nor on origin");
  assert.ok(!hasRef(dir, "finish/y"), "finish/<id> was cut");
  assert.equal(stub.createArgv, undefined);
});

test("on the direct flow a finishing task is not shipped by task ship: the epic ships with spec ship", async (t) => {
  const dir = await scene(t);
  readyFin(dir, "T2");
  const before = rev(dir, "HEAD");
  const r = await taskShipRun(dir, new Stub(dir));
  assert.equal(r.rc, 1, r.all);
  has(r.err, "on the direct flow an epic ships with `jig spec ship x` from this branch");
  lacks(r.out, "committed");
  assert.equal(rev(dir, "HEAD"), before);
});
