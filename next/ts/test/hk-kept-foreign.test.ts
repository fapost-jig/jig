// A worktree Jig did not make for a finished task is kept for its lock or its changes as one of Jig's is, with a step that promises to
// settle the task and never to remove the worktree (core/housekeeping/worktree.ts, core/status/kept.ts; convention-test-layers,
// layer 2). The reasons in a worktree Jig made are hk-kept-reason.test.ts and the files it names.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CARRY, NOTE, clone, dryRun, items, keptAs, keptOnce, looked, run } from "./hk-kept-kit.ts";
import { git, writeFile } from "./kit.ts";

test("a worktree Jig did not make is kept with words that do not promise to remove it, and the step settles its task alone", async (t) => {
  const c = clone(t, ["T-1"], "foreign");
  git(c.dir, "worktree", "lock", "--reason", "claude agent agent-1 (pid 42)", c.wt("T-1"));
  assert.match(await looked(c), /reason=locked said=claude%20agent%20agent-1%20\(pid%2042\)$/);
  // A lock that gives no reason is a lock, and a dry run says the same.
  git(c.dir, "worktree", "unlock", c.wt("T-1"));
  git(c.dir, "worktree", "lock", c.wt("T-1"));
  const locked = await dryRun(c);
  assert.ok(locked.includes(`worktree kept, it is locked, a session may still be using it (${c.wt("T-1")}): T-1`), locked);
  assert.ok(locked.includes(`worktree ${c.wt("T-1")} kept (locked)`), locked);
  git(c.dir, "worktree", "unlock", c.wt("T-1"));

  writeFile(c.wt("T-1"), "draft.txt", "not reviewed yet\n");
  const { item } = await keptOnce(c);
  assert.equal(item.title, "A worktree was kept: it has uncommitted changes");
  assert.equal(item.todo, `${CARRY} The next housekeeping then settles the task; a worktree Jig did not make is never removed.`);
  assert.deepEqual(item.kept, keptAs(c, "uncommitted-changes", { holds: "draft.txt" }));
  assert.equal(item.detail, `../manual-T-1: draft.txt; ${NOTE}`);

  fs.rmSync(path.join(c.wt("T-1"), "draft.txt"));
  assert.match(await dryRun(c), /left in place \(outside-worktree-root\)/);
  assert.equal((await run(c.dir)).code, 0);
  assert.ok(fs.existsSync(c.wt("T-1")), "a worktree jig did not make was removed");
  assert.deepEqual(items(c.dir), []);
  assert.ok(!fs.existsSync(path.join(c.dir, ".ai/workspace/tasks/T-1")), "the task was not settled");
});
