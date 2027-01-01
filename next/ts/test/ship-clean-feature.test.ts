// A task branch that carries a feature branch, directly or through another task branch, is refused and the feature branch is
// named (convention-test-layers, layer 2; adr-20261111-a-task-lands-on-staging-through-its-pull-request):
// `cleanBranchRefusal` over one history, a feature branch for each case. What is clean is ship-clean-branches.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { cleanBranchRefusal } from "../src/core/task/land.ts";
import { Hist, has, lacks, promoteScene, refusal, rev } from "./promote-kit.ts";
import { coreCtx } from "./kit.ts";

/** task/<id>: a commit of its own on main, then <merged> merged in. */
const took = (h: Hist, id: string, merged: string): Hist => h.commit(`task/${id}`, id, { [`${id}.txt`]: `${id}\n` }, { from: "main" }).mergeIn(`task/${id}`, merged, `Merge ${merged}`);

const scene = promoteScene("clean-feature", () => {
  const h = new Hist().commit("feature/x", "feature", { "x.txt": "x\n" }, { from: "main" });
  took(h, "c1", "feature/x");
  // T-4 is cut from a feature branch and then merged.
  h.commit("feature/y", "feature", { "y.txt": "y\n" }, { from: "main" }).task("T-4", "four.txt", "four", "feature/y");
  took(h, "c2", "task/T-4");
  // Another task merged a feature branch which has gone on since; what was merged is what is judged.
  h.commit("feature/z", "feature", { "z.txt": "z\n" }, { from: "main" });
  took(h, "T-5", "feature/z");
  took(h, "c3", "feature/z");
  h.commit("feature/z", "feature: later", { "later.txt": "later\n" });
  // One origin no longer has.
  h.commit("feature/w", "feature", { "w.txt": "w\n" }, { from: "main" }).unpushed("feature/w");
  took(h, "T-6", "feature/w");
  took(h, "c4", "feature/w");
  return h;
});

const judged = async (dir: string, id: string): Promise<string> =>
  (await refusal(cleanBranchRefusal(coreCtx(paths.fromOs(dir)), "task ship", id, `refs/heads/task/${id}`, "main", "staging"))).message;

test("a merged feature branch is named with the merge, through a task cut from one too, and stays named when it went on or left origin", async (t) => {
  const dir = await scene(t);
  has(await judged(dir, "c1"), `task ship: task/c1 carries 1 commit(s) that main does not have, through a merge of feature/x into the branch (${rev(dir, "task/c1")}).`);
  has(await judged(dir, "c2"), "through a merge of task/T-4, which itself is cut from feature/y into the branch");
  for (const [id, name] of [["c3", "feature/z"], ["c4", "feature/w"]] as const) {
    const said = await judged(dir, id);
    has(said, `through a merge of ${name} into the branch`);
    lacks(said, "T-5");
    lacks(said, "T-6");
  }
  assert.equal(rev(dir, "task/c3^2"), rev(dir, "feature/z~1"));
});
