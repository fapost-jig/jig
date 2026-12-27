// Why housekeeping keeps the worktree of a finished task, and that the step `jig status` names for the reason lets the next run take
// it (core/housekeeping/worktree.ts, core/status/kept.ts; convention-test-layers, layer 2). Here: notes of its own and uncommitted
// changes. The other reasons are hk-kept-locked (a lock, ignored files git would not list), -nested and -unpushed (a repository in
// an ignored folder), -refused and -leftover (the removal itself); hk-kept-place and -foreign hold where the checkout stands,
// hk-kept-whole many tasks at once; the words from a log alone are status-kept.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AFTER, CARRY, NOTE, clone, keptAs, keptOnce, looked, noLinks, settles } from "./hk-kept-kit.ts";
import { git, writeFile } from "./kit.ts";

test("task notes of the worktree's own keep it, and moving them out lets it go", noLinks, async (t) => {
  const c = clone(t);
  const tasks = path.join(c.wt("T-1"), ".ai/workspace/tasks");
  fs.unlinkSync(tasks);
  writeFile(tasks, "filed-there/state", "task_id: filed-there\n");
  fs.symlinkSync(path.join(c.dir, ".ai/workspace/tasks/T-1"), path.join(tasks, "T-1"), "dir");

  const { item } = await keptOnce(c);
  assert.equal(item.title, "A worktree was kept: it holds task notes of its own");
  assert.equal(item.todo, `Move the task folders you still need from .ai/workspace/tasks/ there into .ai/workspace/tasks/ of this checkout, and delete the rest.${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "own-workspace", { holds: ".ai/workspace/tasks/filed-there" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: .ai/workspace/tasks/filed-there; ${NOTE}`);

  fs.renameSync(path.join(tasks, "filed-there"), path.join(c.dir, ".ai/workspace/tasks/filed-there"));
  await settles(c);
});

test("uncommitted changes keep the worktree under the first changed file, a rename's new name, and discarding them lets it go", noLinks, async (t) => {
  const c = clone(t);
  writeFile(c.wt("T-1"), "draft.txt", "not reviewed yet\n");
  const { item } = await keptOnce(c);
  assert.equal(item.title, "A worktree was kept: it has uncommitted changes");
  assert.equal(item.todo, `${CARRY}${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "uncommitted-changes", { holds: "draft.txt" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: draft.txt; ${NOTE}`);

  // `status --porcelain -z` writes a rename as `R  new\0old\0`: the second field is a path, not a record.
  fs.rmSync(path.join(c.wt("T-1"), "draft.txt"));
  git(c.wt("T-1"), "mv", "T-1.txt", "moved.txt");
  assert.match(await looked(c), /reason=uncommitted-changes holds=moved\.txt$/);

  git(c.wt("T-1"), "mv", "moved.txt", "T-1.txt");
  await settles(c);
});
