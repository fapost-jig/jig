// What a task branch may carry on the staging flow (convention-test-layers, layer 2;
// adr-20261111-a-task-lands-on-staging-through-its-pull-request): `cleanBranchRefusal` over one history, a branch for each
// case. The base branch and clean task branches, each judged at the commit that was merged, four deep; and the task's own
// commits, on staging already or not. What is refused is ship-clean-refused and ship-clean-feature (.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { cleanBranchRefusal } from "../src/core/task/land.ts";
import { Hist, has, promoteScene, refusal } from "./promote-kit.ts";
import { coreCtx } from "./kit.ts";

const own = (h: Hist, branch: string, from = "main"): Hist => h.commit(branch, branch, { [`${branch.replace("/", "-")}.txt`]: "own\n" }, { from });

const scene = promoteScene("clean-branches", () => {
  const h = new Hist();
  own(h, "task/c1");
  // Released work on main, merged in.
  h.commit("main", "main: released work", { "base.txt": "base\n" }).mergeIn("task/c1", "main", "Merge main");
  // A clean task branch already landed on staging.
  own(h, "task/T-2").land("T-2");
  own(h, "task/c2").mergeIn("task/c2", "task/T-2", "Merge T-2");
  // A dependency that took staging after it was merged.
  own(h, "task/T-7");
  own(h, "task/c3").mergeIn("task/c3", "task/T-7", "Merge T-7").mergeIn("task/T-7", "staging", "Merge staging into T-7");
  // T-1's own commit is on staging already, and one more follows.
  h.commit("task/T-1", "T-1: a fix", { "fix.txt": "fix\n" });
  // Five task branches, each merged into the next.
  for (let i = 1; i <= 5; i++) {
    own(h, `task/n${i}`);
    if (i > 1) h.mergeIn(`task/n${i}`, `task/n${i - 1}`, `Merge n${i - 1}`);
  }
  own(h, "task/c4").mergeIn("task/c4", "task/n5", "Merge n5");
  return h;
});

const judged = (dir: string, id: string): Promise<unknown> => cleanBranchRefusal(coreCtx(paths.fromOs(dir)), "task ship", id, `refs/heads/task/${id}`, "main", "staging");

test("the base branch and a clean task branch already on staging may be merged in", async (t) => {
  const dir = await scene(t);
  assert.deepEqual(await judged(dir, "c1"), []);
  assert.deepEqual(await judged(dir, "c2"), []);
});

test("a dependency is judged at the commit that was merged, and the task's own commits already on staging stay its own", async (t) => {
  const dir = await scene(t);
  assert.deepEqual(await judged(dir, "c3"), []);
  assert.deepEqual(await judged(dir, "T-1"), []);
});

test("a dependency nested more than four deep is refused as too deep to judge", async (t) => {
  const dir = await scene(t);
  has((await refusal(judged(dir, "c4"))).message, "through a merge of task/n5, which itself is nested too deep to judge into the branch");
});
