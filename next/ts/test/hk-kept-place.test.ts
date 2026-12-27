// Where the kept checkout stands, and what became of the task, decide what its step promises: this checkout on a finished task's
// branch, and the worktree of an abandoned task, which housekeeping looks at once (core/housekeeping/housekeeping.ts,
// core/status/kept.ts; convention-test-layers, layer 2). A worktree Jig did not make is hk-kept-foreign.test.ts; why a worktree is
// kept is hk-kept-reason.test.ts and the files it names.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CARRY, clone, clockedGit, finished, items, keptAs, keptOnce, noLinks, run } from "./hk-kept-kit.ts";
import { git, readFile, writeFile } from "./kit.ts";

test("this checkout, kept with uncommitted changes on a finished task's branch, is not called a worktree", async (t) => {
  const c = clone(t, []);
  const at = clockedGit();
  const fork = at(c.dir, "rev-parse", "HEAD");
  at(c.dir, "checkout", "-q", "-b", "task/here");
  writeFile(c.dir, "own.txt", "own\n");
  at(c.dir, "add", "own.txt");
  at(c.dir, "commit", "-q", "-m", "own work");
  at(c.dir, "checkout", "-q", "main");
  at(c.dir, "merge", "-q", "--no-ff", "-m", "merge task/here", "task/here");
  at(c.dir, "checkout", "-q", "task/here");
  finished(c.dir, "T-1", "task/here", fork);
  writeFile(c.dir, "uncommitted.txt", "not reviewed yet\n");

  const { item } = await keptOnce(c);
  assert.equal(item.title, "This checkout was kept as it is: it has uncommitted changes on a finished task's branch");
  assert.equal(item.todo, `${CARRY} The next housekeeping then settles the task.`);
  assert.deepEqual(item.kept, { ...keptAs(c, "uncommitted-changes"), worktrees: [{ task: "T-1", path: c.dir, ignored: null, holds: "uncommitted.txt", said: null }] });
  assert.match(readFile(c.dir, ".ai/runtime/housekeeping.log"), /action=keep reason=uncommitted-changes holds=uncommitted\.txt$/m);

  fs.rmSync(path.join(c.dir, "uncommitted.txt"));
  assert.equal((await run(c.dir)).code, 0);
  assert.deepEqual(items(c.dir), []);
  assert.ok(!fs.existsSync(path.join(c.dir, ".ai/workspace/tasks/T-1")), "the task was not settled");
});

test("the worktree of an abandoned task is looked at once: the step ends with removing it by hand, and no later run comes back", noLinks, async (t) => {
  const c = clone(t);
  const state = ".ai/workspace/tasks/T-1/state";
  writeFile(c.dir, state, readFile(c.dir, state).replace(/^status: .*$/m, "status: abandoned").replace(/^updated_at: .*$/m, "updated_at: 2020-01-01"));
  writeFile(c.wt("T-1"), "draft.txt", "not reviewed yet\n");

  const { item } = await keptOnce(c);
  assert.match(readFile(c.dir, state), /^status: archived$/m);
  assert.equal(item.todo, `${CARRY} Housekeeping does not come back to it: remove the worktree yourself then, git worktree remove ${c.wt("T-1")}.`);

  fs.rmSync(path.join(c.wt("T-1"), "draft.txt"));
  assert.equal((await run(c.dir)).code, 0);
  assert.ok(fs.existsSync(c.wt("T-1")), "housekeeping came back to it");
  git(c.dir, "worktree", "remove", c.wt("T-1"));
  assert.equal((await run(c.dir)).code, 0);
  assert.deepEqual(items(c.dir), []);
});
