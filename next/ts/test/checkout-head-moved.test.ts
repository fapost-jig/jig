// A command about to move HEAD sees another session's switch, made after its guards looked (core/git/read.ts `headNow`): the
// answer a run remembers (core/exec.ts runExec) is not asked again. Through the core (convention-test-layers, layer 2), the other
// session being a wrapper of git that switches between two of the command's own calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import { switchToBase } from "../src/core/checkout/leave.ts";
import { checkoutTask } from "../src/core/checkout/task.ts";
import { currentBranch } from "../src/core/git/read.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { has, head, refusal } from "./promote-kit.ts";

/** On `here`, with `main`, `theirs` and `C-1`, the branch of the started task C-1. */
const project = repoOnce("checkout-head-moved", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  commitAll(dir, "base");
  for (const b of ["C-1", "theirs"]) git(dir, "branch", b);
  git(dir, "switch", "-q", "-c", "here");
  writeFile(dir, ".ai/workspace/tasks/C-1/state", "task_id: C-1\nclass: T1\nstatus: active\nbranch: C-1\nbase_commit: 0000000000000000000000000000000000000000\ncreated_at: 2026-11-27\n");
  return dir;
});

/** A git under which another session switches to `theirs` right after the first `git status`. */
const switchedAfterStatus =
  (dir: string) =>
  (inner: ExecFn): ExecFn => {
    let done = false;
    return async (cmd, args, opts) => {
      const r = await inner(cmd, args, opts);
      if (!done && args.includes("status")) {
        done = true;
        git(dir, "switch", "-q", "theirs");
      }
      return r;
    };
  };

test("the return to a task's branch stops when HEAD moved after its guards looked", async (t) => {
  const dir = project(t);
  const e = await refusal(checkoutTask(async () => coreCtx(dir, { wrapExec: switchedAfterStatus(dir) }), ["C-1"], () => undefined));
  has(e.message, "this checkout is on theirs, not on here, any more");
  assert.equal(head(dir), "theirs");
});

test("the switch back to the base stops when HEAD moved after its guards looked", async (t) => {
  const dir = project(t);
  const ctx = coreCtx(dir);
  // What the guards ask first, and the run remembers.
  assert.equal(await currentBranch(ctx), "here");
  git(dir, "switch", "-q", "theirs");
  const r = await switchToBase(ctx, "main", undefined, "here");
  assert.deepEqual(r, { ok: false, error: "this checkout is on theirs, not here, any more", headMoved: true });
  assert.equal(head(dir), "theirs");
});
