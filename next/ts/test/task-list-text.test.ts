// `jig task list`, the text form: what it hides (finished and abandoned tasks, counted at the foot), what `--all` and
// `--status` show, that a paused task stays visible, the first goal paragraph `--goals` prints under each task, and the
// line that says no task is live.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The listing's own fields, its JSON and its archive are tested in
// task-read.test.ts, task-list-json.test.ts and task-archive.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jigTask, ok, taskProject } from "./task-helpers.ts";

/** `task_route_done` and the close: the route is done, the knowledge decision recorded, the task consolidated. */
async function finish(dir: string, id: string): Promise<void> {
  await ok(dir, ["task", "set", id, "class", "T0"]);
  await ok(dir, ["task", "set", id, "status", "ready"]);
  await ok(dir, ["task", "set", id, "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", id, "status", "consolidated"]);
}

test("the listing hides finished and abandoned tasks and counts them, --all shows every one, --status shows one status", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "live-one"]);
  await ok(dir, ["task", "new", "done-one"]);
  await finish(dir, "done-one");
  await ok(dir, ["task", "new", "gone-one"]);
  await ok(dir, ["task", "set", "gone-one", "status", "abandoned"]);

  let r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("live-one"), r.out);
  assert.ok(!r.out.includes("done-one"), r.out);
  assert.ok(!r.out.includes("gone-one"), r.out);
  assert.ok(r.out.includes("(2 finished; jig task list --all)"), r.out);

  r = await jigTask(dir, ["list", "--all"]);
  assert.equal(r.code, 0, r.err);
  for (const id of ["live-one", "done-one", "gone-one"]) assert.ok(r.out.includes(id), r.out);
  assert.ok(!r.out.includes("finished; jig task list"), r.out);

  r = await jigTask(dir, ["list", "--status", "consolidated"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("done-one"), r.out);
  assert.ok(!r.out.includes("live-one"), r.out);

  r = await jigTask(dir, ["list", "--status", "nonsense"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("invalid status"), r.err);
  r = await jigTask(dir, ["list", "--status"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("requires a value"), r.err);
});

test("a paused task stays in the listing, marked", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "dormant"]);
  await ok(dir, ["task", "pause", "dormant", "--reason", "waiting"]);

  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("dormant"), r.out);
  assert.ok(r.out.includes("paused"), r.out);
});

test("--goals prints the first goal paragraph under each task, one line, and (none) when the brief has none", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "b-task", "--from", "-"], {
    stdin: "# B\n\n## Goal\n\nThe first line of the goal\nand its second line.\n\nA second paragraph that is not shown.\n\n## Scope\n",
  });
  await ok(dir, ["task", "new", "a-task", "--from", "-"], { stdin: "# A\n\nNo goal heading here.\n" });

  let r = await jigTask(dir, ["list", "--goals"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    "a-task class=- status=active not-started\n  goal: (none)\nb-task class=- status=active not-started\n  goal: The first line of the goal and its second line.\n",
  );
  // Without the flag the listing is as it was.
  r = await jigTask(dir, ["list"]);
  assert.ok(!r.out.includes("goal:"), r.out);
});

test("a project whose tasks are all finished says no task is live and how many are finished", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "done-one"]);
  await finish(dir, "done-one");

  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("no live tasks (1 finished"), r.out);
});
