// Which checkout `status ready`'s context check judges (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds):
// the one that holds the task's branch — its own worktree when ready runs from the main checkout — and, for a task never
// started, the checkout ready runs in. Through the core (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { ack, addTest, buildProject, gate, project } from "./context-ready-kit.ts";

test("ready run from the main checkout judges the change in the task's worktree", async (t) => {
  // A linked worktree is not copied (its pointers are absolute), so the project is built here: one level below its directory,
  // so that the worktree made beside it goes with the test.
  const dir = path.join(tmpDir(t), "repo");
  fs.mkdirSync(dir);
  await buildProject(dir, { cls: "T1", started: false });
  await taskStart(coreCtx(dir), ["T-1", "--worktree"], () => undefined);
  const porcelain = git(dir, "worktree", "list", "--porcelain");
  const wt = /^worktree (.*)$/m.exec(porcelain.split("\n\n").find((b) => b.includes("branch refs/heads/task/T-1")) ?? "")?.[1];
  assert.ok(wt !== undefined && wt !== "", porcelain);

  addTest(wt, "a test in the worktree\n");
  const g = await gate(dir);
  assert.match(g.refused, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*\)$/m);
  assert.ok(g.refused.includes(`run in ${wt}`) || g.refused.includes(`run in ${fs.realpathSync(wt)}`), g.refused);
  await ack(wt);
  assert.deepEqual(await gate(dir), { refused: "", err: "" });
});

test("a task that was never started is judged in the checkout ready runs in", async (t) => {
  const dir = await project({ cls: "T1", started: false })(t);
  addTest(dir, "uncommitted here\n");
  assert.match((await gate(dir)).refused, /conventions\/tests\.md {2}\(paths: tests\/\*\*\)/);
});
