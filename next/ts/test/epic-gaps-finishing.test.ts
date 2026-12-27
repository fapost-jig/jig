// What stands in the way of finishing an epic (convention-test-layers, layer 2; `epicFinishRefusal`,
// adr-20261216-an-epic-is-finished-only-over-reviewed-work): over commits no reviewed route covers only a task whose class has a
// code review, or that has a receipt of one, finishes it; and `jig spec epic --finish`, which removes the spec only then.
// Which commits those are is epic-gaps-items.test.ts, the final pull request epic-gaps-ship.test.ts. Moved from
// epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { epicFinishRefusal, epicReviewGaps, REVIEW_STAYS } from "../src/core/task/epic-audit.ts";
import { cutEpics, DIRECT, receipt, roadmapPath, specEpicRun, workspace } from "./epic-kit.ts";
import { coreCtx, git } from "./kit.ts";
import { configSet, has, promoteScene, rev } from "./promote-kit.ts";

const HAND = "Hand-made change";

/** epic/x with a commit made by hand, and task/FIN, which took it in by a fast-forward and has one of its own; epic/y with nothing. */
const scene = promoteScene("epic-finishing", () =>
  cutEpics(["x", "y"], DIRECT)
    .commit("epic/x", HAND, { "hand.txt": "by hand\n" })
    .branch("task/FIN", "epic/x")
    .commit("task/FIN", "Work of FIN", { "fin.txt": "fin\n" }),
);

/** FIN as `jig task start --finish-epic` left it, cut from the epic at main's tip. */
const fin = (dir: string, state: Record<string, string>): void => workspace(dir, "FIN", { base_branch: "main", base_commit: rev(dir, "origin/main"), finishes_epic: "epic/x", ...state });
const refusal = (dir: string, here: string): Promise<string> => epicFinishRefusal(coreCtx(dir), { spec: "x", epic: "epic/x", head: here, baseRef: "origin/main", here, step: "finish" });

test("with no finishing task the refusal names the commit and the way out", async (t) => {
  const dir = await scene(t);
  configSet(dir, "git.flow", "direct");
  const text = await refusal(dir, "epic/x");
  has(text, "epic/x carries 1 commit that no task's reviewed route covers:");
  has(text, HAND);
  has(text, "Turning down human reviewers for each item does not turn down Jig's review: an item reaches the epic by `jig task ship`");
  has(text, "jig task start <id> --finish-epic");
  has(text, "jig spec epic x --finish");
  has(text, "then `jig spec ship x` from that branch");
  configSet(dir, "git.flow", "staging");
  has(await refusal(dir, "epic/x"), "then `jig task ship <id>`");
});

test("a finishing task finishes an epic with gaps when its route has a code review or it has a receipt of one", async (t) => {
  const dir = await scene(t);
  fin(dir, { class: "T2" });
  assert.equal(await refusal(dir, "task/FIN"), "");
  const without: [Record<string, string>, string][] = [
    [{ class: "T1" }, "its class T1 has no code review in its route"],
    [{ class: "T3" }, "its class T3 has no code review in its route"],
    [{ class: "T2", route_depth: "hotfix" }, "its class T2 has no code review in its route"],
    [{}, "it has no class, so no code review in its route"],
  ];
  for (const [state, says] of without) {
    fin(dir, state);
    const text = await refusal(dir, "task/FIN");
    has(text, REVIEW_STAYS);
    has(text, says);
    has(text, "`jig task set FIN class T2`");
  }
  for (const [state] of without.slice(1, 3)) {
    fin(dir, state);
    receipt(dir, "FIN", "architecture-review,review");
    assert.equal(await refusal(dir, "task/FIN"), "", state["class"]);
  }
  receipt(dir, "FIN", "architecture-review");
  fin(dir, { class: "T3" });
  has(await refusal(dir, "task/FIN"), "no code review");
});

test("a finishing task claims its own commits, and not one made by hand on the epic, here or on origin", async (t) => {
  const dir = await scene(t);
  fin(dir, { class: "T1" });
  const gaps = async (): Promise<string[]> => (await epicReviewGaps(coreCtx(dir), "epic/x", "task/FIN", "origin/main", "FIN")).commits.map((c) => c.subject);
  assert.deepEqual(await gaps(), [HAND]);
  // Not pushed yet: only the local epic has it. Then only origin's.
  const [main, epic] = [rev(dir, "origin/main"), rev(dir, "epic/x")];
  git(dir, "update-ref", "refs/remotes/origin/epic/x", main);
  assert.deepEqual(await gaps(), [HAND]);
  git(dir, "update-ref", "refs/remotes/origin/epic/x", epic);
  git(dir, "update-ref", "refs/heads/epic/x", main);
  assert.deepEqual(await gaps(), [HAND]);
});

test("jig spec epic --finish removes the spec of an epic with no gap, and of no other", async (t) => {
  const dir = await scene(t);
  const spec = (id: string): boolean => fs.existsSync(path.join(dir, roadmapPath(id)));
  git(dir, "checkout", "-q", "epic/x");
  const refused = await specEpicRun(dir, "x", "--finish");
  assert.equal(refused.rc, 1);
  has(refused.err, HAND);
  assert.ok(spec("x"), "the spec was removed by a refused finish");

  git(dir, "checkout", "-q", "epic/y");
  const done = await specEpicRun(dir, "y", "--finish");
  assert.equal(done.rc, 0, done.all);
  assert.ok(!spec("y"));
});

test("with no default branch here or on origin the finish is refused", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/y");
  git(dir, "remote", "remove", "origin");
  git(dir, "branch", "-m", "main", "trunk");
  const r = await specEpicRun(dir, "y", "--finish");
  assert.equal(r.rc, 1);
  has(r.err, "exists neither here nor on origin");
  assert.ok(fs.existsSync(path.join(dir, roadmapPath("y"))));
});
