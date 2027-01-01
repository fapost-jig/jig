// The way out that the refusal of a renaming task with an epic prints, walked to the end: the epic reaches staging with
// its finishing task and never main or the old base by a ship (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, message, specEpicRun, startFinishing, taskShipRun, workspace } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { configSet, has, promoteScene, rev, rewriteState } from "./promote-kit.ts";
import { taskNew } from "../src/core/task/new.ts";

/** epic/x with its spec and the work of T-2, and T-9 cut from main with the epic merged into it. */
const scene = promoteScene("renamed-road", () =>
  cutEpics()
    .commit("epic/x", "Spec of x", { [specPath()]: SPEC })
    .task("T-2", "epic.txt", "work of the epic", "epic/x")
    .mergeIn("epic/x", "task/T-2", "Merge T-2 into the epic")
    .task("T-9", "nine.txt", "work of T-9", "main")
    .mergeIn("task/T-9", "epic/x", "merge the epic"),
);

const inOrigin = (dir: string, branch: string, file: string): boolean => {
  git(dir, "fetch", "-q", "origin");
  return git(dir, "ls-tree", "--name-only", `origin/${branch}`, file).trim() !== "";
};

test("a renaming task with an epic is refused, and the steps it prints bring the epic to staging", async (t) => {
  const dir = await scene(t);
  workspace(dir, "T-2", { class: "T1", status: "consolidated", base_branch: "epic/x", knowledge_consolidated: "true", shipped_head: rev(dir, "origin/task/T-2"), base_commit: rev(dir, "origin/task/T-2~1") });
  git(dir, "checkout", "-q", "task/T-9");
  workspace(dir, "T-9", { class: "T1", status: "ready", base_branch: "main", base_commit: rev(dir, "origin/main"), knowledge_consolidated: "true" });
  message(dir);
  configSet(dir, "git.base_branch", "develop");
  git(dir, "add", ".ai/config.yaml");
  const first = await taskShipRun(dir, new Stub(dir), "T-9");
  assert.equal(first.rc, 1, first.all);
  has(first.all, "task ship: T-9 carries epic/x and changes git.base_branch, which would take the epic past staging.");
  has(first.all, "Change git.base_branch in a task of its own, cut from the base branch. The epic reaches the new base branch with its finishing task, through staging, not with T-9:");
  has(first.all, "jig task start <new-id> --finish-epic");
  has(first.all, "jig spec epic x --finish");

  // The rename lands by itself, develop is the base branch from then on, and it is merged into the epic and the task.
  git(dir, "reset", "-q", "--hard");
  git(dir, "checkout", "-q", "main");
  configSet(dir, "git.base_branch", "develop");
  git(dir, "commit", "-q", "-am", "the base branch is develop");
  git(dir, "checkout", "-q", "-b", "develop");
  git(dir, "push", "-q", "origin", "main", "develop");
  git(dir, "checkout", "-q", "epic/x");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge develop", "develop");
  git(dir, "push", "-q", "origin", "epic/x");
  git(dir, "checkout", "-q", "task/T-9");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge develop", "develop");
  const before = rev(dir, "HEAD");
  const again = await taskShipRun(dir, new Stub(dir), "T-9");
  assert.equal(again.rc, 1, again.all);
  has(again.all, "task ship: T-9 carries epic/x and was started when main was the base branch, which would take the epic past staging.");
  has(again.all, "The epic reaches the new base branch with its finishing task");
  assert.equal(rev(dir, "HEAD"), before);

  // The steps as printed.
  git(dir, "checkout", "-q", "develop");
  await taskNew(coreCtx(dir), ["FIN"], async () => "", () => undefined);
  writeFile(dir, ".ai/workspace/tasks/FIN/task.md", "# FIN\n\nSpec: .ai/specs/x/\n\n## Goal\n\nFinish x.\n");
  const started = await startFinishing(dir);
  assert.equal(started.rc, 0, started.all);
  const finished = await specEpicRun(dir, "x", "--finish");
  assert.equal(finished.rc, 0, finished.all);
  rewriteState(dir, "FIN", (x) => x.replace(/^status: .*$/m, "status: ready\nclass: T1\nknowledge_consolidated: true"));
  message(dir);
  const stub = new Stub(dir);
  const shipped = await taskShipRun(dir, stub);
  assert.equal(shipped.rc, 0, shipped.all);
  has(stub.createArgv ?? "", "--base\nstaging\n");
  // From its pull request into staging on it is a finishing task like any other (epic-staging-whole.test.ts).
  assert.ok(inOrigin(dir, "task/FIN", "epic.txt"), "the pull request into staging has the epic");
  assert.ok(!inOrigin(dir, "main", "epic.txt") && !inOrigin(dir, "develop", "epic.txt"), "and nothing past staging has it");
});
