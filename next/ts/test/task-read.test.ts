// The commands that read the task workspace and the plumbing around `jig task`: `task list`, `task show`, `task current`
// (its exit codes and the streams it uses), usage and help. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The
// behaviour rests on ADR-0005 and the design of `task current` (a task of the branch, never an abandoned, closed or paused one;
// several candidates are an exit 2 with the ids on stderr).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, ok, started, state, taskProject } from "./task-helpers.ts";

/** A project that takes two started tasks onto one branch: branch-per-task off is the only way to have them. */
const sharing = (t: { after(fn: () => void): void }): string => taskProject(t, "git.base_branch: main\ngit.branch_per_task: false\n");

// --- list, show -------------------------------------------------------------------------------------------------------------

test("task list with no tasks says so", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /no tasks/);
});

test("task list sorts by id and prints the class, the status and the branch of each task, whichever branch it belongs to", async (t) => {
  const dir = taskProject(t, "git.base_branch: main\ngit.branch_per_task: false\n");
  // Branch-per-task is off, so each task records the branch it was started on: main, then `other`.
  await started(dir, "T-2");
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  await started(dir, "T-1", "--class", "T1");
  git(dir, "checkout", "-q", "-b", "other");
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  await started(dir, "T-3");

  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.trim().split("\n");
  assert.deepEqual(
    lines.map((l) => l.split(" ")[0]),
    ["T-1", "T-2", "T-3"],
  );
  assert.match(lines[0] as string, /^T-1 class=T1 status=active branch=main/);
  assert.match(lines[1] as string, /^T-2 class=- status=active branch=main/);
  assert.match(lines[2] as string, /^T-3 class=- status=active branch=other/);
});

test("task list names each task's own branch when branch-per-task is on", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-2");
  await ok(dir, ["task", "new", "T-1", "--class", "T1"]);
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  await ok(dir, ["task", "start", "T-1"]);
  const out = await ok(dir, ["task", "list"]);
  assert.match(out, /^T-1 class=T1 status=active branch=task\/T-1/m);
  assert.match(out, /^T-2 class=- status=active branch=task\/T-2/m);
});

test("task show prints the state file verbatim, and refuses an unknown task", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  const r = await jigTask(dir, ["show", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.replace(/\n$/, ""), state(dir, "T-1").replace(/\n$/, ""));

  const unknown = await jigTask(dir, ["show", "NOPE"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown task/);
});

// --- current ----------------------------------------------------------------------------------------------------------------

test("task current prints the task of the branch", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const r = await jigTask(dir, ["current"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), "T-1");
});

test("task current exits 1 with a message on stderr when no task is the branch's: none, a task of another branch", async (t) => {
  const none = taskProject(t);
  let r = await jigTask(none, ["current"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, /no current task for branch: main/);

  const other = taskProject(t);
  await ok(other, ["task", "new", "T-1"]);
  git(other, "checkout", "-q", "-b", "other");
  r = await jigTask(other, ["current"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
});

test("task current leaves out an abandoned task, a closed one and a paused one", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "abandon", "T-1"]);
  assert.equal((await jigTask(dir, ["current"])).code, 1);

  const closed = taskProject(t);
  await ok(closed, ["task", "new", "T-1"]);
  await ok(closed, ["task", "set", "T-1", "class", "T0"]);
  await ok(closed, ["task", "set", "T-1", "status", "ready"]);
  await ok(closed, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  await ok(closed, ["task", "set", "T-1", "status", "consolidated"]);
  assert.equal((await jigTask(closed, ["current"])).code, 1);

  // With T-2 paused, T-1 is the only candidate left: deterministic, not ambiguous, though both share the branch.
  const shared = sharing(t);
  await started(shared, "T-1");
  await started(shared, "T-2");
  await ok(shared, ["task", "pause", "T-2"]);
  const r = await jigTask(shared, ["current"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), "T-1");
});

test("task current with several candidates exits 2, lists them on stderr and prints nothing on stdout", async (t) => {
  const dir = sharing(t);
  await started(dir, "T-1");
  await started(dir, "T-2");
  const r = await jigTask(dir, ["current"]);
  assert.equal(r.code, 2);
  assert.equal(r.out, "", "stdout must be empty on an ambiguous current");
  assert.match(r.err, /T-1/);
  assert.match(r.err, /T-2/);
});

// --- plumbing ---------------------------------------------------------------------------------------------------------------

test("task with no subcommand, or an unknown one, dies with the usage", async (t) => {
  const dir = taskProject(t);
  for (const args of [[], ["bogus"]]) {
    const r = await jigTask(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, /usage: jig task/);
  }
  const r = await jigTask(dir, ["bogus", "--help"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /usage: jig task new\|start/);
});

test("task help, -h and --help print the usage on stdout and nothing on stderr", async (t) => {
  const dir = taskProject(t);
  for (const arg of ["help", "-h", "--help"]) {
    const r = await jigTask(dir, [arg]);
    assert.equal(r.code, 0, `task ${arg}`);
    assert.match(r.out, /usage: jig task new\|start/);
    assert.equal(r.err, "", `task ${arg}`);
  }
});

test("a subcommand's -h and --help print its usage and change nothing", async (t) => {
  const dir = taskProject(t);
  for (const sub of ["new", "start", "set", "abandon", "pause", "resume", "list", "show", "current", "changes", "artifacts"]) {
    for (const arg of ["-h", "--help"]) {
      const r = await jigTask(dir, [sub, arg]);
      assert.equal(r.code, 0, `task ${sub} ${arg}: ${r.err}`);
      assert.match(r.out, new RegExp(`usage: jig task ${sub}`), `task ${sub} ${arg}`);
      assert.equal(r.err, "", `task ${sub} ${arg}`);
    }
  }
  assert.equal(fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "--help")), false);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "-h")), false);
  assert.match((await jigTask(dir, ["list"])).out, /no tasks/);
});

test("task start with branch-per-task off on a detached HEAD records the branch as detached", async (t) => {
  const dir = sharing(t);
  await ok(dir, ["task", "new", "T-1"]);
  git(dir, "checkout", "-q", "--detach", "main");
  const r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.match(state(dir, "T-1"), /^branch: detached$/m);
});
