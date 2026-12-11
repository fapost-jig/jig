// Moves the "finished tasks leave the queue" and "jig task merge moves the waits" scenarios of the v0.51.2 tests/queue.t.sh
// (test_queue_prune_takes_out_every_finished_task_and_keeps_the_rest to test_task_merge_without_a_queue_writes_none):
// `jig queue prune` on a project of files, and the task commands that take a task out of the queue on a real repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jsonCode, envelope, items, project, queueExists, queueText, rev } from "./queue-cmd-helpers.ts";
import { epic } from "./queue-cmd-helpers.ts";
import { deps, fq, fok, has, hk, lacks, nextJson, qtask, realProject, rj, rq } from "./queue-next-helpers.ts";
import { jig, writeFile } from "./task-helpers.ts";

const NO_FINISHED = "queue: no finished task to take out\n";

test("prune takes every finished task out of the queue and keeps the rest", async (t) => {
  const dir = project(t, []);
  qtask(dir, "live", "started");
  qtask(dir, "done_t", "started", "consolidated");
  qtask(dir, "dead", "started", "abandoned");
  qtask(dir, "shelved", "started", "archived");
  qtask(dir, "waiting", "started", "ready");
  qtask(dir, "resting", "started", "active", { paused: "true" });
  qtask(dir, "gone_t", "started");
  for (const id of ["live", "done_t", "dead", "shelved", "waiting", "resting", "gone_t"]) await fok(dir, ["set", id, "--priority", "2"]);
  fs.rmSync(path.join(dir, ".ai/workspace/tasks/gone_t"), { recursive: true });
  assert.equal(
    await fok(dir, ["prune"]),
    "queue: task:done_t removed (consolidated)\nqueue: task:dead removed (abandoned)\nqueue: task:shelved removed (archived)\nqueue: task:gone_t removed (gone)\n",
  );
  assert.deepEqual(items(dir), ["task:live - 100 2", "task:waiting - 500 2", "task:resting - 600 2"]);
  assert.equal(await fok(dir, ["prune"]), NO_FINISHED);
});

test("prune drops the waits that are met and keeps a wait on work that never landed, which reads broken", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  qtask(dir, "fin_t", "started", "consolidated");
  qtask(dir, "hk_t", "started", "ready");
  qtask(dir, "dead", "started", "abandoned");
  qtask(dir, "open_t", "started");
  await fok(dir, ["set", "w", "--priority", "1"]);
  for (const on of ["fin_t", "hk_t", "dead", "open_t"]) await fok(dir, ["depend", "w", "--on", on, "--reason", `r ${on}`]);
  hk(dir, "hk_t", "merged");
  const out = await fok(dir, ["prune"]);
  has(out, "queue: task:w no longer waits for task:fin_t (finished)");
  has(out, "queue: task:w no longer waits for task:hk_t (finished)");
  assert.deepEqual(deps(dir), ["task:w task:dead", "task:w task:open_t"]);
  // Purged afterwards, the closed task cannot turn its wait broken: it is gone.
  fs.rmSync(path.join(dir, ".ai/workspace/tasks/fin_t"), { recursive: true });
  const json = await nextJson(dir);
  lacks(json, "task:fin_t");
  has(json, '{"ref":"task:w","on":"task:dead","state":"broken","reason":"r dead"}');
});

test("prune takes out the waits and the pause requests of what leaves", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started");
  qtask(dir, "b", "started");
  await fok(dir, ["depend", "a", "--on", "b", "--reason", "x"]);
  await fok(dir, ["request", "a", "pause"]);
  qtask(dir, "a", "started", "abandoned");
  await fok(dir, ["prune"]);
  assert.deepEqual(deps(dir), []);
  assert.equal(queueText(dir).split("\n").filter((l) => l.startsWith("request")).length, 0);
  assert.deepEqual(items(dir), []);
});

test("prune --dry-run says what would go and writes nothing", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "started");
  qtask(dir, "fin_t", "started", "consolidated");
  await fok(dir, ["depend", "w", "--on", "fin_t", "--reason", "r"]);
  await fok(dir, ["set", "fin_t", "--priority", "1"]);
  const before = queueText(dir);
  const revision = rev(dir);
  assert.equal(await fok(dir, ["prune", "--dry-run"]), "queue: would remove task:fin_t (consolidated)\nqueue: task:w would no longer wait for task:fin_t (finished)\n");
  assert.equal(queueText(dir), before);
  assert.equal(rev(dir), revision);
});

test("prune is one write and answers in the envelope; a stale revision refuses it", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "started");
  qtask(dir, "x", "started", "consolidated");
  qtask(dir, "y", "started", "abandoned");
  await fok(dir, ["depend", "w", "--on", "x", "--reason", "r"]);
  await fok(dir, ["set", "y", "--priority", "1"]);
  const before = rev(dir);
  const { r, env } = await envelope(dir, ["prune"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(env.data, { dry_run: false, removed: [{ ref: "task:y", status: "abandoned" }], met: [{ ref: "task:w", on: "task:x" }] });
  assert.equal(rev(dir), before + 2, "one queue write raises the revision by two");
  // A write against an old revision is refused; with nothing to take out, nothing is written and nothing is checked.
  qtask(dir, "z", "started", "archived");
  await fok(dir, ["set", "w", "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "z", "--reason", "r"]);
  qtask(dir, "w", "started", "consolidated");
  assert.equal(await jsonCode(dir, ["prune", "--revision", String(before)]), "stale-revision");
  assert.deepEqual(items(dir), ["task:w - 100 1"]);
});

test("prune refuses what it does not take: a bad revision, an extra argument, a queue of a newer format", async (t) => {
  const dir = project(t, ["a"]);
  await fok(dir, ["set", "a", "--priority", "1"]);
  const refuse = async (args: string[], code: string, message: string): Promise<void> => {
    const r = await fq(dir, [...args, "--json"]);
    assert.equal((JSON.parse(r.out) as { error: { code: string } }).error.code, code);
    has(r.out, message);
  };
  await refuse(["prune", "--revision"], "usage", "queue: --revision requires a value");
  await refuse(["prune", "--revision", ""], "usage", "queue: --revision is empty");
  await refuse(["prune", "--revision", "abc"], "usage", "queue: --revision is not a revision: abc");
  await refuse(["prune", "extra"], "usage", "queue prune: unexpected argument: extra");
  writeFile(dir, ".ai/runtime/queue", "# jig queue 99 — from the future\n");
  await refuse(["prune"], "failed", "is in another format than this jig writes");
  assert.equal(queueText(dir), "# jig queue 99 — from the future\n");
});

test("prune without a queue writes none, and refuses an unknown flag", async (t) => {
  const dir = project(t, ["a"]);
  assert.equal(await fok(dir, ["prune"]), NO_FINISHED);
  assert.equal(queueExists(dir), false);
  const r = await fq(dir, ["prune", "--bogus"]);
  assert.equal(r.code, 1);
  has(r.err, "unexpected argument: --bogus");
});

test("prune finds nothing gone when the checkout cannot see the task workspace", async (t) => {
  const dir = project(t, ["a"]);
  await fok(dir, ["set", "a", "--priority", "1"]);
  fs.renameSync(path.join(dir, ".ai/workspace/tasks"), path.join(dir, ".ai/workspace/tasks.away"));
  assert.equal(await fok(dir, ["prune"]), NO_FINISHED);
  assert.deepEqual(items(dir), ["task:a - 100 1"]);
});

test("prune leaves an epic alone, even one whose spec is gone", async (t) => {
  const dir = project(t, []);
  epic(dir, "big", "t1");
  await fok(dir, ["set", "epic:big", "--priority", "1"]);
  fs.rmSync(path.join(dir, ".ai/specs/big"), { recursive: true });
  assert.equal(await fok(dir, ["prune"]), NO_FINISHED);
  assert.deepEqual(items(dir), ["epic:big - 100 1"]);
});

// --- the task commands that take a task out of the queue (a real repository) -----------------------------------------------

test("task abandon takes the task out of the queue and leaves the wait, which reads broken", async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "depend", "b", "--on", "a", "--reason", "needs a");
  const r = await rj(dir, ["task", "abandon", "a"]);
  has(r.out + r.err, "task abandon: task:a left the queue");
  assert.deepEqual(items(dir), ["task:b - 200 -"]);
  // The wait stays: the work never landed, so it reads broken.
  assert.deepEqual(deps(dir), ["task:b task:a"]);
  // Taken back, it is live and not queued: the reminder says so.
  const back = await rj(dir, ["task", "set", "a", "status", "active"]);
  has(back.out + back.err, "not queued: a — jig queue set a --priority <0-5>");
});

test("task archive takes the task out of the queue, and unarchive reminds that it is not queued", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  const r = await rj(dir, ["task", "archive", "a"]);
  has(r.out + r.err, "task archive: task:a left the queue");
  assert.deepEqual(items(dir), []);
  const back = await rj(dir, ["task", "unarchive", "a"]);
  has(back.out + back.err, "not queued: a — jig queue set a --priority <0-5>");
});

test("task unarchive back to abandoned gives no reminder", async (t) => {
  const dir = realProject(t, "a");
  qtask(dir, "a", "new", "abandoned", { branch: "task/a" });
  await rj(dir, ["task", "archive", "a"]);
  const back = await rj(dir, ["task", "unarchive", "a"]);
  lacks(back.out + back.err, "not queued");
});

/** `task_route_done`: a class for the task, then verify's sign-off (`status ready`), whose refusal is left to the test. */
async function routeDone(dir: string, id: string): Promise<void> {
  await jig(dir, ["task", "set", id, "class", "T0"]);
  await jig(dir, ["task", "set", id, "status", "ready"]);
}

test("task close takes the task out of the queue and its waits are met", async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "depend", "b", "--on", "a", "--reason", "needs a");
  qtask(dir, "a", "new", "ready", { branch: "task/a", knowledge_consolidated: "true" });
  await routeDone(dir, "a");
  const r = await rj(dir, ["task", "set", "a", "status", "consolidated"]);
  has(r.out + r.err, "task set: task:a left the queue");
  assert.deepEqual(items(dir), ["task:b - 200 -"]);
  assert.deepEqual(deps(dir), []);
});

test("task close --json takes the task out of the queue", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  qtask(dir, "a", "new", "ready", { branch: "task/a", knowledge_consolidated: "true" });
  await routeDone(dir, "a");
  const r = await jig(dir, ["task", "set", "a", "status", "consolidated", "--json"]);
  assert.equal(r.code, 0, r.err);
  has(r.out, '"status":"consolidated"');
  assert.deepEqual(items(dir), []);
});

test("task abandon with an unwritable queue still abandons, and warns", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  writeFile(dir, ".ai/runtime/queue", "# jig queue 99 — from the future\n");
  const r = await rj(dir, ["task", "abandon", "a"]);
  has(r.out + r.err, "a stays in the queue; take it out with jig queue prune");
  has(fs.readFileSync(path.join(dir, ".ai/workspace/tasks/a/state"), "utf8"), "status: abandoned");
});

test("task merge takes the absorbed task out of the queue", async (t) => {
  const dir = realProject(t, "a", "b", "c");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "depend", "c", "--on", "a", "--reason", "needs a");
  await rj(dir, ["task", "merge", "a", "--into", "b"]);
  assert.deepEqual(items(dir), ["task:c - 200 -"]);
  assert.deepEqual(deps(dir), ["task:c task:b"]);
});

test("task merge moves the waits on the absorbed task to the receiver, with their reasons", async (t) => {
  const dir = realProject(t, "a", "b", "c");
  await rq(dir, "depend", "c", "--on", "a", "--reason", "needs a");
  await rj(dir, ["task", "merge", "a", "--into", "b"]);
  assert.deepEqual(deps(dir), ["task:c task:b"]);
  has(queueText(dir).split("\n").filter((l) => l.startsWith("dep")).join("\n"), "needs a");
});

test("task merge moves the waits of the absorbed task to the receiver", async (t) => {
  const dir = realProject(t, "a", "b", "c");
  await rq(dir, "depend", "a", "--on", "c", "--reason", "a needs c");
  await rj(dir, ["task", "merge", "a", "--into", "b"]);
  assert.deepEqual(deps(dir), ["task:b task:c"]);
});

test("task merge drops a wait between the two", async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "depend", "a", "--on", "b", "--reason", "x");
  await rj(dir, ["task", "merge", "a", "--into", "b"]);
  assert.deepEqual(deps(dir), []);
});

test("task merge refuses when the moved waits would close a cycle, and changes nothing", async (t) => {
  const dir = realProject(t, "a", "b", "c");
  // c waits for a; b waits for c. Moving "c waits for a" onto b gives c -> b -> c.
  await rq(dir, "depend", "c", "--on", "a", "--reason", "x");
  await rq(dir, "depend", "b", "--on", "c", "--reason", "y");
  const before = queueText(dir);
  const state = (id: string): string => fs.readFileSync(path.join(dir, `.ai/workspace/tasks/${id}/state`), "utf8");
  const [stateA, stateB] = [state("a"), state("b")];
  const r = await jig(dir, ["task", "merge", "a", "--into", "b"]);
  assert.equal(r.code, 1);
  has(r.out + r.err, "would close a cycle");
  assert.equal(queueText(dir), before);
  assert.equal(state("a"), stateA);
  assert.equal(state("b"), stateB);
  assert.equal(fs.existsSync(path.join(dir, ".ai/workspace/tasks/b/absorbed")), false);
});

test("task merge --partial leaves the queue alone", async (t) => {
  const dir = realProject(t, "a", "b", "c");
  await rq(dir, "depend", "c", "--on", "a", "--reason", "needs a");
  const before = queueText(dir);
  await rj(dir, ["task", "merge", "a", "--into", "b", "--partial"]);
  assert.equal(queueText(dir), before);
});

test("task merge without a queue writes none", async (t) => {
  const dir = realProject(t, "a", "b");
  await rj(dir, ["task", "merge", "a", "--into", "b"]);
  assert.equal(queueExists(dir), false);
});
