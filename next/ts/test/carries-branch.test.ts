// The clean-branch rule of the staging flow (`cleanBranchRefusal` in core/task/land.ts, over core/git/carries.ts) under git.branch_template: a task
// branch is one the template names for a task, or the branch a task records, not only one under `task/`. Against a real
// repository with a bare origin; bash knows only `task/`, so these cases have no bash recording to replay.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { cleanBranchRefusal } from "../src/core/task/land.ts";
import { commitAll, gitIn } from "./knowledge-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";

function ctxOf(root: string): JigCtx {
  return { root, exec, clock: { epoch: () => 0 }, env: {}, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
}

/** A project on the staging flow with a bare origin holding main and staging, under <template>. */
function project(t: { after(fn: () => void): void }, template: string, extra = ""): string {
  const dir = tmpDir(t);
  makeProject(dir, `git.base_branch: main\ngit.flow: staging\ngit.staging_branch: staging\ngit.branch_template: ${template}\n${extra}`);
  fs.appendFileSync(path.join(dir, ".git/info/exclude"), "origin.git/\n.ai/\n");
  gitIn(dir, ["clone", "-q", "--bare", ".", "origin.git"]);
  gitIn(dir, ["remote", "add", "origin", path.join(dir, "origin.git")]);
  gitIn(dir, ["branch", "staging", "main"]);
  gitIn(dir, ["push", "-q", "origin", "main", "staging"]);
  gitIn(dir, ["fetch", "-q", "origin"]);
  return dir;
}

/** A task <id> recorded here on <branch>. */
function task(dir: string, id: string, branch: string): void {
  const d = path.join(dir, ".ai/workspace/tasks", id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "state"), `task_id: ${id}\nclass: T1\nstatus: active\nbase: main\nbranch: ${branch}\n`);
}

/** <branch> cut from <from> with one commit of its own, pushed. */
function branch(dir: string, name: string, from = "main"): void {
  gitIn(dir, ["switch", "-q", "-c", name, from]);
  fs.writeFileSync(path.join(dir, `${name.replace(/\//g, "_")}.txt`), `${name}\n`);
  commitAll(dir, `work on ${name}`);
  gitIn(dir, ["push", "-q", "origin", name]);
}

/** Merge <what> into <into> with a merge commit, and push <into>. */
function merge(dir: string, into: string, what: string): void {
  gitIn(dir, ["switch", "-q", into]);
  gitIn(dir, ["merge", "-q", "--no-ff", "--no-edit", what]);
  gitIn(dir, ["push", "-q", "origin", into]);
  gitIn(dir, ["fetch", "-q", "origin"]);
}

async function refusal(dir: string, id: string, tip: string): Promise<string> {
  try {
    await cleanBranchRefusal(ctxOf(dir), "task ship", id, tip, "main", "staging");
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}

const DEP = "SRD-2669-auctane-rate-ship-date";
const TOP = "SRD-2700-next";

test("under git.branch_template {id}, a clean task branch already on staging may be merged into a task branch", async (t) => {
  const dir = project(t, "{id}");
  task(dir, DEP, DEP);
  task(dir, TOP, TOP);
  branch(dir, DEP);
  merge(dir, "staging", DEP);
  branch(dir, TOP);
  merge(dir, TOP, DEP);
  assert.equal(await refusal(dir, TOP, TOP), "");
});

test("under git.branch_template {id}, a task branch with staging merged into it is still refused", async (t) => {
  const dir = project(t, "{id}");
  task(dir, DEP, DEP);
  task(dir, TOP, TOP);
  branch(dir, DEP);
  merge(dir, "staging", DEP);
  branch(dir, TOP);
  merge(dir, TOP, "origin/staging");
  assert.match(await refusal(dir, TOP, TOP), /through a merge of staging into the branch/);
});

test("under git.branch_template {id}, a branch no task here records is not taken for a task's", async (t) => {
  const dir = project(t, "{id}");
  task(dir, TOP, TOP);
  branch(dir, "colleague-wip");
  branch(dir, TOP);
  merge(dir, TOP, "colleague-wip");
  assert.match(await refusal(dir, TOP, TOP), /through a merge of colleague-wip into the branch/);
});

test("under a template with a prefix, a branch it names is a task's though no task here records it", async (t) => {
  const dir = project(t, "work/{id}-x");
  task(dir, "top", "work/top-x");
  branch(dir, "work/other-x");
  merge(dir, "staging", "work/other-x");
  branch(dir, "work/top-x");
  merge(dir, "work/top-x", "work/other-x");
  assert.equal(await refusal(dir, "top", "work/top-x"), "");
});

test("under the default template, task/ branches are task branches and others are not, as before", async (t) => {
  const dir = project(t, "task/{id}");
  task(dir, "top", "task/top");
  branch(dir, "task/dep");
  merge(dir, "staging", "task/dep");
  branch(dir, "feature-x");
  branch(dir, "task/top");
  merge(dir, "task/top", "task/dep");
  assert.equal(await refusal(dir, "top", "task/top"), "");
  merge(dir, "task/top", "feature-x");
  assert.match(await refusal(dir, "top", "task/top"), /through a merge of feature-x into the branch/);
});

test("a branch a task records is a task's though the template names another for it", async (t) => {
  const dir = project(t, "{id}");
  task(dir, "dep-1", "SRD-old-name");
  task(dir, TOP, TOP);
  branch(dir, "SRD-old-name");
  merge(dir, "staging", "SRD-old-name");
  branch(dir, TOP);
  merge(dir, TOP, "SRD-old-name");
  assert.equal(await refusal(dir, TOP, TOP), "");
});

test("without git.branch_per_task, the branch a task was started on is not taken for a task branch", async (t) => {
  const dir = project(t, "task/{id}", "git.branch_per_task: false\n");
  task(dir, "shared", "develop");
  task(dir, "top", "task/top");
  branch(dir, "develop");
  merge(dir, "staging", "develop");
  branch(dir, "task/top");
  merge(dir, "task/top", "develop");
  assert.match(await refusal(dir, "top", "task/top"), /through a merge of staging into the branch/);
});
