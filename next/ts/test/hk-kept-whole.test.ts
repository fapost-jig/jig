// One housekeeping run over many finished tasks, and what `jig status --json` then says of the worktrees it kept: the tasks kept for
// one reason are one item, another reason is another item, and a worktree that is gone leaves its group (core/status/json.ts,
// core/status/kept.ts; convention-test-layers, layer 2). The reasons one by one are the other hk-kept-*.test.ts files, the words of a
// group from a log alone status-kept.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { statusJson } from "../src/core/status/json.ts";
import { clone, noLinks, run } from "./hk-kept-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";

interface Kept {
  kind: string;
  subject: { type: string; id: string | null };
  tasks: string[];
  title: string;
  detail: string;
  todo: string;
  url: null;
  kept: unknown;
}

/** The items of `jig status --json` about kept worktrees. */
async function status(dir: string): Promise<Kept[]> {
  const items = (JSON.parse(await statusJson(coreCtx(dir))) as { attention: Kept[] }).attention;
  return items.filter((i) => i.kind.startsWith("worktree"));
}

test("tasks kept for one reason are one item, different reasons are two, and a worktree deleted by hand leaves the group", noLinks, async (t) => {
  const c = clone(t, ["T-1", "T-2", "T-3"]);
  for (const id of ["T-1", "T-2"]) writeFile(c.wt(id), "draft.txt", "x\n");
  git(c.dir, "worktree", "lock", "--reason", "busy", c.wt("T-3"));
  const r = await run(c.dir);
  assert.equal(r.code, 0, r.text);

  const [group, locked, ...more] = await status(c.dir);
  assert.ok(group !== undefined && locked !== undefined && more.length === 0, r.text);
  const { detail, ...rest } = group;
  assert.match(detail, /^T-1 \(\.\.\/repo\.worktrees\/T-1: draft\.txt\), T-2 \(\.\.\/repo\.worktrees\/T-2: draft\.txt\); housekeeping at /);
  assert.deepEqual(rest, {
    kind: "worktrees-kept",
    subject: { type: "project", id: null },
    tasks: ["T-1", "T-2"],
    title: "2 worktrees were kept: each has uncommitted changes",
    todo: "In each: Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere. The next housekeeping then removes the worktrees, or names what else keeps it.",
    url: null,
    kept: { reason: "uncommitted-changes", cause: null, worktrees: ["T-1", "T-2"].map((id) => ({ task: id, path: c.wt(id), ignored: null, holds: "draft.txt", said: null })) },
  });
  assert.deepEqual([locked.kind, locked.subject, locked.tasks, locked.title], ["worktree-kept", { type: "task", id: "T-3" }, ["T-3"], "A worktree was kept: it is locked"]);

  // The other of the two is a single worktree again, in the shape a lone one has.
  fs.rmSync(c.wt("T-2"), { recursive: true, force: true });
  const left = await status(c.dir);
  assert.deepEqual(left.map((i) => [i.kind, i.tasks, i.title]), [
    ["worktree-kept", ["T-1"], "A worktree was kept: it has uncommitted changes"],
    ["worktree-kept", ["T-3"], "A worktree was kept: it is locked"],
  ]);
  assert.deepEqual(left[0]?.subject, { type: "task", id: "T-1" });

  // The step in the one that is left: the next run takes it, and the locked one stays with its branch.
  fs.rmSync(path.join(c.wt("T-1"), "draft.txt"));
  await run(c.dir);
  assert.ok(!fs.existsSync(c.wt("T-1")));
  assert.deepEqual((await status(c.dir)).map((i) => i.tasks), [["T-3"]]);
  assert.equal(git(c.dir, "branch", "--list", "task/T-3").trim(), "+ task/T-3");
});
