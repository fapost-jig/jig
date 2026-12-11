// A task brief with no goal at `jig task start` (core/task/start.ts `goalRefusal`): a T3/T4 task whose `## Goal` is only the
// template's comment is refused, a T2 task is warned, one with a goal is not, and the actions table withholds the start in the
// refusal's own words. Also: filing a task leaves the checkout alone, and a plain start is cut from the base branch, not from
// the branch checked out. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-0029 and
// adr-20261015-one-table-of-what-a-person-may-do (a row is withheld in the words its command refuses with).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { agree } from "./task-archive-helpers.ts";
import { git, jigTask, ok, state, taskProject } from "./task-helpers.ts";
import { proc } from "./helpers.ts";

const branchOf = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
const both = (r: { out: string; err: string }): string => r.out + r.err;
const WRITE_GOAL = "jig task artifact write T-1 task --from <file>";

test("the actions table withholds start from a T3 task with no goal, in the words `task start` refuses with", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "big", "--class", "T3"]);
  await agree(t, dir, "big", "pause set-class abandon archive");

  const l = JSON.parse((await jigTask(dir, ["list", "--json"])).out) as { data: { tasks: Array<{ id: string; actions: Array<{ id: string; offered: boolean; reason: string | null }> }> } };
  const start = l.data.tasks.find((x) => x.id === "big")?.actions.find((a) => a.id === "start");
  assert.equal(start?.offered, false);
  assert.ok(start?.reason?.includes("is T3 and has no goal"), String(start?.reason));
});

test("filing a task begins nothing: no branch, no fork point, the checkout where it was, and the task is not a candidate of `task current`", async (t) => {
  const dir = taskProject(t);
  const r = await jigTask(dir, ["new", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "main");
  assert.ok(!/^(branch|base_commit):/m.test(state(dir, "T-1")), "task new recorded a branch or a fork point");

  assert.ok((await jigTask(dir, ["list"])).out.includes("T-1 class=- status=active not-started"));
  assert.equal((await jigTask(dir, ["current"])).code, 1, "a filed task must not be a candidate");
});

test("a start warns of a T2 task with no goal, names the way to write one, and still starts it", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  const r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("warning: task start: T-1 has no goal"), both(r));
  assert.ok(both(r).includes(WRITE_GOAL), both(r));
  assert.equal(branchOf(dir), "task/T-1");
});

test("a start is quiet about a task that has a goal", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2", "--goal", "The widget renders."]);
  const r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!both(r).includes("has no goal"), both(r));
});

test("a start refuses a T3 task whose goal is only the template's comment, starts nothing, and goes through once the goal is written", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T3"]);
  let r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: T-1 is T3 and has no goal"), both(r));
  assert.ok(both(r).includes(WRITE_GOAL), both(r));
  // Nothing was started: no branch, no fork point, the checkout where it was.
  assert.equal(branchOf(dir), "main");
  assert.ok(!state(dir, "T-1").includes("base_commit:"));

  await ok(dir, ["task", "artifact", "write", "T-1", "task", "--from", "-"], { stdin: "# T-1\n\n## Goal\n\nThe tenant can be decommissioned.\n" });
  r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!both(r).includes("has no goal"), both(r));
});

test("a worktree start refuses a T4 task with no goal and leaves no fork point and no branch", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T4"]);
  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: T-1 is T4 and has no goal"), both(r));
  assert.ok(!state(dir, "T-1").includes("base_commit:"));
  assert.equal(git(dir, "branch", "--list", "task/T-1").trim(), "");
});

test("a start is cut from the base branch, not from the branch the checkout happens to be on", async (t) => {
  const dir = taskProject(t);
  git(dir, "checkout", "-q", "-b", "unrelated");
  fs.writeFileSync(path.join(dir, "unrelated.txt"), "unrelated\n");
  git(dir, "add", "unrelated.txt");
  git(dir, "commit", "-q", "-m", "unrelated work");

  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  assert.equal(branchOf(dir), "task/T-1");
  // Starting it wherever the checkout was is how a task inherits an unrelated history.
  const r = proc("git", ["merge-base", "--is-ancestor", "unrelated", "HEAD"], { cwd: dir });
  assert.notEqual(r.code, 0, "the task branch was cut from HEAD, not from the base branch");
});
