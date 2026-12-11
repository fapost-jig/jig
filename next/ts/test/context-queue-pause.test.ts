// The place a task has in the queue, and the pause request a stage honours, driven by the real `jig queue` and `jig task`
// in a real repository: the queue lines of `jig context` (rank on its level, priority, what the task waits for, the request
// and its age), and the calls that leave a standing request alone (a stage-less resolve, guard, pending, a task guessed
// from the branch, another task's request).
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): shows_the_tasks_place_in_the_queue, mid_stage_commands_leave_a_pause_request_standing.
// Rests on adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary and ADR-0014. The queue lines the port prints
// from a hand-written queue file, and the pause that is honoured, are held by context-stateless.test.ts and context-resolve.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { context, git, jigRepo, labelled, put } from "./context-project-helpers.ts";
import { ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** `_ctxq_setup`: tasks `t1`, `a`, `b`, `c` filed; `t1` linked to a spec `big` whose roadmap declares the open epic `epic/big`. */
async function queueProject(t: TestCtx): Promise<string> {
  const dir = jigRepo(t);
  for (const id of ["t1", "a", "b", "c"]) await ok(dir, ["task", "new", id]);
  put(dir, ".ai/specs/big/spec.md", "# big\n");
  put(dir, ".ai/specs/big/roadmap.md", "# Roadmap\n\nEpic: epic/big\n\n## Phase 1 — One\n");
  put(dir, ".ai/workspace/tasks/t1/task.md", "# t1\n\nSpec: .ai/specs/big/ — Phase 1\n");
  return dir;
}

/** The request of `id` made years old, so its age is told in days and no test meets a minute boundary. */
function ageRequest(dir: string, id: string): void {
  const file = path.join(dir, ".ai/runtime/queue");
  const lines = fs.readFileSync(file, "utf8").split("\n").map((l) => {
    const f = l.split("\t");
    if (f[0] === "request" && f[1] === `task:${id}`) f[3] = "2020-01-01T00:00:00Z";
    return f.join("\t");
  });
  fs.writeFileSync(file, lines.join("\n"));
}

test("the queue lines tell the task's rank on its level, its priority, what it waits for and a standing pause request", async (t) => {
  const dir = await queueProject(t);
  await ok(dir, ["queue", "move", "a", "--top"]);
  await ok(dir, ["queue", "move", "b", "--bottom"]);
  await ok(dir, ["queue", "set", "t1", "--priority", "0"]);
  await ok(dir, ["queue", "depend", "t1", "--on", "a", "--reason", "needs a"]);
  await ok(dir, ["queue", "request", "t1", "pause", "--reason", "standup"]);
  ageRequest(dir, "t1");
  const r = await context(dir, ["--task", "t1", "--files", "x"]);
  assert.equal(r.code, 0, r.err);
  const queue = labelled(r.out, "queue");
  assert.equal(queue[0], "queue:     1 of 1 on epic:big, priority 0");
  assert.equal(queue[1], "queue:     waits for task:a: needs a");
  assert.match(queue[2] as string, /^queue: +pause requested [0-9]+ days ago \(standup\); honoured when the next stage of the task resolves its context$/);
  // without --stage resolve enters no stage: it shows the request too
  const resolved = await context(dir, ["resolve", "--task", "t1", "--files", "x"]);
  assert.equal(resolved.code, 0, resolved.err);
  assert.deepEqual(labelled(resolved.out, "queue").slice(0, 2), queue.slice(0, 2));
  assert.match(resolved.out, /pause requested/);
  assert.ok(labelled((await context(dir, ["--task", "a", "--files", "x"])).out, "queue").includes("queue:     1 of 2 on the top level, no priority"));
  assert.doesNotMatch((await context(dir, ["--task", "t1", "--files", "x", "--format", "paths"])).out, /queue/);
  assert.doesNotMatch((await context(dir, ["--task", "c", "--files", "x"])).out, /queue:/);
});

test("a stage-less resolve, guard, pending and a task guessed from the branch leave a pause request standing; another task's is not this one's", async (t) => {
  const dir = await queueProject(t);
  await ok(dir, ["queue", "request", "t1", "pause"]);
  const standing = (): string => fs.readFileSync(path.join(dir, ".ai/runtime/queue"), "utf8");
  const stateOf = (id: string): string => fs.readFileSync(path.join(dir, `.ai/workspace/tasks/${id}/state`), "utf8");
  assert.equal((await context(dir, ["resolve", "--task", "t1", "--files", "x"])).code, 0);
  await context(dir, ["guard", "--task", "t1", "--stage", "implement", "--files", "x"]);
  await context(dir, ["pending", "--task", "t1", "--stage", "implement", "--files", "x"]);
  assert.equal((await context(dir, ["--task", "t1", "--files", "x"])).code, 0);
  // a task guessed from the branch is no named task: its stage entry pauses nothing
  git(dir, "checkout", "-q", "-b", "task/t1");
  const guessed = await context(dir, ["resolve", "--stage", "implement", "--files", "x"]);
  assert.doesNotMatch(guessed.out, /paused:/);
  assert.doesNotMatch(stateOf("t1"), /^paused:/m);
  assert.match(standing(), /request\ttask:t1\tpause/);
  // another task's request is not this one's
  const other = await context(dir, ["resolve", "--task", "a", "--stage", "implement", "--files", "x"]);
  assert.equal(other.code, 0, other.err);
  assert.doesNotMatch(other.out, /paused:/);
  assert.match(standing(), /request\ttask:t1\tpause/);
});
