// `jig spec ship` of an epic's final pull request run again from `finish/<id>` with a task of the epic not merged into it
// (convention-test-layers, layer 2), whole: the readiness is asked about the epic, not about the branch the ship is on, so the
// pull request is opened and not merged.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { PR } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { git, writeFile } from "./kit.ts";

const epic = finalEpic();

test("a task cut from the epic and not merged into it holds the merge of a ship run from finish/<id>", async (t) => {
  const dir = await epic(t);
  git(dir, "checkout", "-q", "-b", "finish/x");
  const work = git(dir, "commit-tree", "-p", "HEAD", "-m", "work", "HEAD^{tree}").trim();
  git(dir, "branch", "task/t-9", work);
  writeFile(dir, ".ai/workspace/tasks/t-9/state", "task_id: t-9\nstatus: ready\nbranch: task/t-9\nbase_branch: epic/x\n");
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR}`);
  has(r.out, "not merged: task(s) cut from epic/x not merged into it: t-9");
  assert.equal(stub.mergeArgv, undefined);
});
