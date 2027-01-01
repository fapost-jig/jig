// What still stands in the way of merging an epic's final pull request (convention-test-layers, layer 2): `finalReady` over
// an epic whose removal is staged. Unchecked roadmap items, tasks of the epic not merged into it, and the base branch
// having moved; a whole ship that stops on the answer is spec-final-unfinished.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Forge } from "../src/core/forge/forge.ts";
import { finalReady } from "../src/core/spec/ship.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { Hist } from "./promote-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";

const plain = finalEpic();

/** What stands in the way of the epic of the project `dir`, asked in a run of its own. */
async function left(dir: string): Promise<string> {
  const ctx = coreCtx(forgeOf(dir).root);
  return finalReady(ctx, new Forge(ctx, { at: undefined }, () => undefined), () => undefined, "x", "epic/x", "main", "HEAD");
}

test("an unchecked item is counted and named; a task cut from the epic and not merged into it is named, unless set aside", async (t) => {
  assert.equal(await left(await finalEpic({ extra: "`t-2` — the item nobody finished" })(t)), "the epic is not finished: 1 roadmap item(s) unchecked, first: `t-2` — the item nobody finished");

  const dir = await plain(t);
  const work = git(dir, "commit-tree", "-p", "HEAD", "-m", "work", "HEAD^{tree}").trim();
  git(dir, "branch", "task/t-9", work);
  const task = (status: string): void => writeFile(dir, ".ai/workspace/tasks/t-9/state", `task_id: t-9\nstatus: ${status}\nbranch: task/t-9\nbase_branch: epic/x\n`);
  task("ready");
  assert.equal(await left(dir), "task(s) cut from epic/x not merged into it: t-9");
  for (const status of ["abandoned", "archived"]) {
    task(status);
    assert.equal(await left(dir), "", status);
  }
});

test("an epic that does not contain the latest base branch, as origin has it now, is not ready", async (t) => {
  const dir = await plain(t);
  assert.equal(await left(dir), "");
  new Hist("fixture").commit("main", "work merged since", { "later.txt": "later\n" }).unpushed("main").write(dir);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "update-ref", "refs/remotes/origin/main", "main~1");
  git(dir, "update-ref", "refs/heads/main", "main~1");
  assert.equal(await left(dir), "epic/x does not contain the latest main");
});
