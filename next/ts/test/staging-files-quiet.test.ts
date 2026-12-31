// What the `staging:` lines of `jig context` must not name (convention-test-layers, layer 2; core/staging/files.ts): work
// already in the base by content, a change only of the base, the base merged into staging, a revert on staging, and work the
// task's own branch holds. Each call also asks for `named.txt`, which staging did change, so silence is never the answer.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stagingFileLines } from "../src/core/staging/files.ts";
import { coreCtx, writeFile } from "./kit.ts";
import { has, Hist, lacks, promoteScene } from "./promote-kit.ts";

const scene = promoteScene("staging-files-quiet", () =>
  new Hist()
    // Main merged back into staging; what follows is cut from main here.
    .commit("main", "Merged back", { "merged.txt": "1\n" })
    .mergeIn("staging", "main", "Merge main into staging")
    .commit("task/P", "P work", { "promoted.txt": "one\n" }, { from: "main" })
    .commit("task/R", "R work", { "reverted.txt": "r\n" }, { from: "main" })
    // The task's own work, already on staging.
    .commit("task/T-9", "T-9 work", { "own.txt": "o\n" }, { from: "main" })
    .mergeIn("staging", "task/P", "Merge task/P into staging")
    .mergeIn("staging", "task/R", "Merge task/R into staging")
    .commit("staging", "Revert R", { "reverted.txt": null })
    .mergeIn("staging", "task/T-9", "Merge task/T-9 into staging")
    .commit("staging", "Named", { "named.txt": "n\n" })
    // Main goes on: P squashed and then changed, a hotfix of what staging reverted, a change of its own, the merged file.
    .commit("main", "P (#5)", { "promoted.txt": "one\n" })
    .commit("main", "P follow-up", { "promoted.txt": "two\n" })
    .commit("main", "Hotfix", { "reverted.txt": "fixed\n" })
    .commit("main", "Base only", { "base-only.txt": "b\n" })
    .commit("main", "Moves on", { "merged.txt": "2\n" }),
);

const ask = async (dir: string, file: string): Promise<string> => {
  writeFile(dir, ".ai/workspace/tasks/T-9/state", "task_id: T-9\nstatus: active\nbranch: task/T-9\nbase_branch: main\n");
  return stagingFileLines(coreCtx(dir), "T-9", [file, "named.txt"], "analyze");
};

for (const [what, file] of [
  ["work squashed into the base, which then moved on", "promoted.txt"],
  ["a revert on staging followed by a hotfix in the base", "reverted.txt"],
  ["a change only of the base", "base-only.txt"],
  ["the base merged into staging", "merged.txt"],
  ["work the task's own branch holds", "own.txt"],
] as const) {
  test(`${what} is not named`, async (t) => {
    const out = await ask(await scene(t), file);
    has(out, "staging:   named.txt  changed on staging");
    lacks(out, file);
    assert.ok(!out.includes("cannot tell"), out);
  });
}
