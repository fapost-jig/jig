// `jig upgrade --branches` and a worktree in which a `jig verify` that skipped the queue runs: it holds no record of the clone, and
// its mark is asked before a branch's checks and again right before the merge. The other refusals of the command are
// test/upgrade-branches.test.ts. adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass, amendment 2027-01-01.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { cmdUpgradeBranches } from "../src/core/install/upgrade-branches.ts";
import { paths } from "../src/core/os/paths.ts";
import { addWorktree, branchOn, bumpManifest, LABEL, tiny } from "./upgrade-kit.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";
import type { CoreCtxOpts, TestCtx } from "./kit.ts";

const repo = tiny();

/** Two branches of tasks, each behind the release `main` carries; `a` is checked out in a worktree of its own. */
function behind(t: TestCtx): { dir: string; wt: string } {
  const dir = repo(t);
  for (const id of ["a", "b"]) {
    branchOn(dir, `task/${id}`, { message: `work ${id}`, files: { [`${id}.txt`]: `${id}\n` }, local: true });
    writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T1\nstatus: active\nbranch: task/${id}\n`);
  }
  bumpManifest(dir, LABEL);
  commitAll(dir, "fixture: main is upgraded");
  git(dir, "push", "-q", "origin", "main");
  const wt = addWorktree(t, dir, "task/a");
  // Only a worktree under the folder Jig keeps them in is merged into.
  writeFile(dir, ".ai/config.local.yaml", `agent.git: pr\ngit.worktree_root: ${paths.fromOs(path.dirname(wt))}\n`);
  return { dir, wt };
}

/** The mark of a live run that skipped the queue in `wt`: its step file, which every checkout of the clone keeps in `dir`. */
function mark(dir: string, wt: string): void {
  writeFile(dir, `.ai/runtime/steps/${process.ppid}`, `command: jig verify\ntask: \ncheckout: ${paths.fromOs(wt)}\npid: ${process.ppid}\nbegan: ${Math.floor(Date.now() / 1000)}\nskips: clone\nstep: \nwaits: \n`);
}

async function upgraded(dir: string, opts: CoreCtxOpts = {}): Promise<Array<[string, string, string | null]>> {
  const data = JSON.parse(await cmdUpgradeBranches(coreCtx(paths.fromOs(dir), opts), { out: () => undefined, err: () => undefined }, { dryRun: false, quiet: true, byHuman: true })) as {
    branches: Array<{ branch: string; action: string; code: string | null }>;
  };
  return data.branches.map((b) => [b.branch, b.action, b.code]);
}

test("a branch in whose worktree a run skipped the queue is left as busy, and the next one is merged", async (t) => {
  const { dir, wt } = behind(t);
  mark(dir, wt);
  const before = git(dir, "rev-parse", "task/a");
  assert.deepEqual(await upgraded(dir), [["task/a", "skipped", "busy"], ["task/b", "merged", null]]);
  assert.equal(git(dir, "rev-parse", "task/a"), before);
});

test("a run that began after the branch's checks is asked about once more before the merge", async (t) => {
  const { dir, wt } = behind(t);
  const before = git(dir, "rev-parse", "task/a");
  let asked = false;
  const got = await upgraded(dir, {
    wrapExec: (inner) => (cmd, args, o) => {
      if (!asked && args.includes("merge-tree")) {
        asked = true;
        mark(dir, wt);
      }
      return inner(cmd, args, o);
    },
  });
  assert.deepEqual(got, [["task/a", "skipped", "busy"], ["task/b", "merged", null]]);
  assert.equal(git(dir, "rev-parse", "task/a"), before);
});
