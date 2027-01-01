// A task branch that carries the staging branch, or is cut from it, is not clean and is named for what it is
// (convention-test-layers, layer 2; adr-20261111-a-task-lands-on-staging-through-its-pull-request): `cleanBranchRefusal`
// over one history, a branch for each case. The base has T-1 landed on staging, so staging has two commits main has not.
// Feature branches are ship-clean-feature.test.ts, what is clean ship-clean-branches.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { cleanBranchRefusal } from "../src/core/task/land.ts";
import { Hist, has, promoteScene, refusal, rev } from "./promote-kit.ts";
import { coreCtx, git } from "./kit.ts";

const scene = promoteScene("clean-refused", () =>
  new Hist()
    .commit("task/c1", "c1", { "c1.txt": "c1\n" }, { from: "main" })
    .mergeIn("task/c1", "staging", "Merge staging")
    .task("T-3", "dep.txt", "dep")
    .mergeIn("task/T-3", "staging", "Merge staging into T-3")
    .commit("task/c2", "c2", { "c2.txt": "c2\n" }, { from: "main" })
    .mergeIn("task/c2", "task/T-3", "Merge T-3")
    // Cut from staging, and what a rebase onto it leaves: staging's line, then a commit of the task's own.
    .task("c3", "c3.txt", "c3", "staging")
    .task("miscut", "miscut.txt", "miscut", "staging")
    .commit("task/c4", "c4", { "c4.txt": "c4\n" }, { from: "main" })
    .commit("task/c5", "c5", { "c5.txt": "c5\n" }, { from: "main" })
    .mergeIn("task/c5", "task/miscut", "Merge miscut"),
);

const judged = (dir: string, id: string, tip = `refs/heads/task/${id}`): Promise<{ message: string }> =>
  refusal(cleanBranchRefusal(coreCtx(paths.fromOs(dir)), "task ship", id, tip, "main", "staging"));

test("staging merged in, a task that took it, a branch cut from it and a merge of it still in progress are each refused for what they are", async (t) => {
  const dir = await scene(t);
  assert.equal(
    (await judged(dir, "c1")).message,
    `task ship: task/c1 carries 2 commit(s) that main does not have, through a merge of staging into the branch (${rev(dir, "task/c1")}). A task branch stays clean until it reaches main: only main and clean task branches may be merged into it. Rebuild it without that merge (its own commits on main) and ship again; a conflict with staging is resolved on staging when the task lands`,
  );
  has((await judged(dir, "c2")).message, "through a merge of task/T-3, which itself carries staging into the branch");
  has((await judged(dir, "c3")).message, "task ship: task/c3 is cut from staging, not main:");
  has((await judged(dir, "c5")).message, "through a merge of task/miscut, which itself is cut from staging into the branch");

  // The merge in progress is staging's, not that of the task branch cut from it.
  git(dir, "checkout", "-q", "task/c4");
  fs.writeFileSync(path.join(dir, ".git", "MERGE_HEAD"), `${rev(dir, "staging")}\n`);
  has((await judged(dir, "c4", "HEAD")).message, "through a merge of staging into the branch (the merge in progress, not committed yet)");
});
