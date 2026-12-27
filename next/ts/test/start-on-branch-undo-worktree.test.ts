// A `--worktree` take that fails takes back the worktree and the branch it made, and leaves the workspace it linked (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { file, hasBranch, originRepo, quiet, stateText } from "./adopted-kit.ts";

const repo = originRepo("on-branch-undo");
const linkScene = { skip: process.platform === "win32" ? "makes symbolic links, which the Windows run is not held to" : false };

const blockState = (dir: string, id: string): void => {
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "tasks", id, `state.tmp.${process.pid}`));
};

test("--worktree: the worktree goes with the branch it made, and the workspace it linked stays", linkScene, async (t) => {
  // The task workspaces are ignored (one link of the whole directory) or not (a link of the task alone).
  for (const ignored of [true, false]) {
    const dir = repo(t);
    if (!ignored) {
      fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/runtime/\n.ai/config.local.yaml\norigin.git/\n");
      git(dir, "commit", "-q", "-m", "track the workspace", "--", ".gitignore");
      git(dir, "push", "-q", "origin", "main:finish/x", "-f");
      git(dir, "fetch", "-q", "origin");
    }
    git(dir, "branch", "-q", "-D", "finish/x");
    await file(dir, "R-3");
    const before = stateText(dir, "R-3");
    blockState(dir, "R-3");
    const root = path.join(path.dirname(dir), `${path.basename(dir)}.worktrees`);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    // Its base is a branch finish/x is not merged into.
    git(dir, "branch", "-q", "old", "HEAD~1");
    const ctx = coreCtx(dir);
    await assert.rejects(taskStart(ctx, ["R-3", "--on-branch", "finish/x", "--base", "old", "--worktree"], quiet), (e: Error) => !e.message.startsWith("task start:"));
    assert.ok(ctx.gitCalls.some((c) => c.includes("worktree add -q")), ctx.gitCalls.join("\n"));
    assert.ok(!fs.existsSync(path.join(root, "R-3")), "the worktree is removed");
    assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 1);
    assert.ok(!hasBranch(dir, "finish/x"));
    assert.equal(stateText(dir, "R-3"), before);
  }
});
