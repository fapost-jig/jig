// Moves the write scenarios of the v0.51.2 tests/queue.t.sh (set, move, epics as a level, dependencies, writes against a
// revision, pause requests) that queue-write.test.ts does not pin line by line: the places a priority gives in a run of
// writes, a task put on its epic's level, a removed item's waits, the envelope under the caller's revision, a stale
// claim in its exact words, two writers of one revision, a lost runtime, and the pause request's file and refusals.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { fakeGit, knowledgeProject, task } from "./context-helpers.ts";
import { packageRoot } from "./helpers.ts";
import { AT, HEAD, NOW, dep, envelope, epic, item, items, jigQueue, jsonCode, ok, project, queueExists, queueFile, queueText, rev } from "./queue-cmd-helpers.ts";

async function jigTaskSet(dir: string, args: readonly string[]): Promise<number> {
  return run({
    argv: ["task", "set", ...args],
    env: { HOME: dir, JIG_NOW: String(NOW) },
    cwd: dir,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec: fakeGit(dir).exec,
    io: { out: () => undefined, err: () => undefined },
  });
}

// --- set -----------------------------------------------------------------------------------------------------------------------

test("set places by priority: after the last number not above its own, none last, and clearing a number moves the item down", async (t) => {
  const dir = project(t, ["a", "b", "c", "d"]);
  assert.equal(await ok(dir, ["set", "a", "--priority", "0"]), "queue: task:a at 100 on the top level, priority 0\n");
  // P5 goes after the P0 one; clearing a priority puts the item after every numbered one, since `none` counts as 6.
  await ok(dir, ["set", "b", "--priority", "5"]);
  assert.deepEqual(items(dir), ["task:a - 100 0", "task:b - 200 5"]);
  await ok(dir, ["set", "a", "--priority", "none"]);
  assert.deepEqual(items(dir), ["task:b - 200 5", "task:a - 300 -"]);
  // A more urgent item goes above a less urgent one, a second of one priority after the first, none at the bottom.
  const other = project(t, ["a", "b", "c", "d"]);
  await ok(other, ["set", "a", "--priority", "4"]);
  await ok(other, ["set", "b", "--priority", "2"]);
  assert.deepEqual(items(other), ["task:b - 50 2", "task:a - 100 4"]);
  await ok(other, ["set", "c", "--priority", "2"]);
  assert.deepEqual(items(other), ["task:b - 50 2", "task:c - 75 2", "task:a - 100 4"]);
  await ok(other, ["set", "d", "--priority", "none"]);
  assert.deepEqual(items(other), ["task:b - 50 2", "task:c - 75 2", "task:a - 100 4", "task:d - 200 -"]);
});

test("set with the same priority leaves a place a move gave, and a changed priority moves the item", async (t) => {
  const dir = project(t, ["a", "b", "c"]);
  for (const id of ["a", "b", "c"]) await ok(dir, ["set", id, "--priority", "2"]);
  await ok(dir, ["move", "c", "--top"]);
  const before = items(dir);
  await ok(dir, ["set", "b", "--priority", "2"]);
  await ok(dir, ["set", "c", "--priority", "2"]);
  assert.deepEqual(items(dir), before);
  assert.equal(items(dir)[0]?.split(" ")[0], "task:c");

  const moved = project(t, ["a", "b", "c"]);
  await ok(moved, ["set", "a", "--priority", "2"]);
  await ok(moved, ["set", "b", "--priority", "3"]);
  await ok(moved, ["set", "c", "--priority", "4"]);
  const order = (): string => items(moved).map((l) => l.split(" ")[0]).join(" ");
  assert.equal(order(), "task:a task:b task:c");
  // c to P1 goes to the top; a to P3 goes after b, the last item up to P3.
  await ok(moved, ["set", "c", "--priority", "1"]);
  assert.equal(order(), "task:c task:a task:b");
  await ok(moved, ["set", "c", "--priority", "3"]);
  assert.equal(order(), "task:a task:b task:c");
});

test("set refuses a priority that is not 0 to 5 or none, a missing one, and writes nothing", async (t) => {
  const dir = project(t, ["a"]);
  for (const p of ["6", "-1", "high", "01"]) assert.equal(await jsonCode(dir, ["set", "a", "--priority", p]), "usage", `priority ${p}`);
  assert.equal(await jsonCode(dir, ["set", "a"]), "usage");
  assert.equal(queueExists(dir), false);
  assert.equal(rev(dir), 0);
});

// --- epics as a level ---------------------------------------------------------------------------------------------------------

test("a task is put on its epic's level, and placed against another task of that level", async (t) => {
  const dir = project(t, ["loose"]);
  epic(dir, "big", "t1", "t2");
  await ok(dir, ["move", "t1", "--bottom"]);
  await ok(dir, ["move", "epic:big", "--bottom"]);
  await ok(dir, ["move", "loose", "--top"]);
  await ok(dir, ["move", "t2", "--before", "t1"]);
  assert.deepEqual(items(dir), ["task:loose - 50 -", "epic:big - 100 -", "task:t2 epic:big 50 -", "task:t1 epic:big 100 -"]);
});

// --- dependencies -------------------------------------------------------------------------------------------------------------

test("undepend and remove report what they did, refuse what is not there, and a removed item drops what it waits for but not what waits for it", async (t) => {
  const dir = project(t, ["a", "b", "c"]);
  await ok(dir, ["depend", "b", "--on", "a", "--reason", "1"]);
  await ok(dir, ["depend", "c", "--on", "b", "--reason", "2"]);
  assert.equal(await ok(dir, ["undepend", "b", "--on", "a"]), "queue: task:b no longer waits for task:a\n");
  assert.equal(await jsonCode(dir, ["undepend", "b", "--on", "a"]), "not-found");
  await ok(dir, ["depend", "b", "--on", "a", "--reason", "1"]);
  assert.equal(await ok(dir, ["remove", "b"]), "queue: task:b removed\n");
  assert.deepEqual(items(dir), ["task:c - 200 -"]);
  assert.equal(queueText(dir), HEAD + item("task:c", "-", 200, "-") + dep("task:c", "task:b", "2"));
  assert.equal(await jsonCode(dir, ["remove", "b"]), "not-found");
});

// --- writes against a revision ------------------------------------------------------------------------------------------------

test("a write answers in the envelope under the revision it was given, with the item as it now stands", async (t) => {
  const dir = project(t, ["a", "b"]);
  epic(dir, "big", "t1");
  await ok(dir, ["depend", "t1", "--on", "b", "--reason", "b first"]);
  await ok(dir, ["set", "t1", "--priority", "2"]);
  const claim = rev(dir);
  const { r, env } = await envelope(dir, ["move", "t1", "--top", "--revision", String(claim)]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(env, {
    schema: 1,
    revision: claim,
    generated_at: AT,
    data: {
      ref: "task:t1",
      item: { ref: "task:t1", kind: "task", id: "t1", level: "epic:big", position: 100, priority: 2, depends_on: [{ on: "task:b", reason: "b first" }] },
    },
  });
  assert.equal(await jsonCode(dir, ["remove", "a"]), "not-found");
  await ok(dir, ["set", "a", "--priority", "1"]);
  const removed = await envelope(dir, ["remove", "a"]);
  assert.equal(removed.r.code, 0, removed.r.err);
  assert.deepEqual(removed.env.data, { ref: "task:a", item: null });
});

test("a write made under a stale revision is refused in the envelope and changes nothing; any Jig write makes one stale", async (t) => {
  const dir = project(t, ["a", "b"]);
  const old = rev(dir);
  await ok(dir, ["set", "a", "--priority", "1"]);
  const before = queueText(dir);
  const now = rev(dir);
  const message = (n: number): string => `queue: the clone changed since revision ${n}; read the queue again and retry`;
  const { r, env } = await envelope(dir, ["set", "b", "--priority", "2", "--revision", String(old)]);
  assert.equal(r.code, 1);
  assert.deepEqual(env, { schema: 1, revision: now, generated_at: AT, error: { code: "stale-revision", message: message(old) } });
  assert.equal(queueText(dir), before);
  assert.equal(rev(dir), now, "a refused write moved the revision");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/runtime")).filter((f) => f.startsWith("queue.tmp.")), []);
  // Any Jig write since counts, not only a queue write.
  assert.equal(await jigTaskSet(dir, ["a", "domains", "task"]), 0);
  assert.ok(rev(dir) > now);
  assert.equal(await jsonCode(dir, ["set", "b", "--priority", "2", "--revision", String(now)]), "stale-revision");
  // And a person's text form says it too.
  const text = await jigQueue(dir, ["set", "b", "--priority", "2", "--revision", String(now)]);
  assert.equal(text.code, 1);
  assert.equal(text.err, `jig: error: ${message(now)}\n`);
});

test("two writes made at once against one revision land once, and the other is told it is stale", async (t) => {
  const dir = project(t, ["a", "b"]);
  await ok(dir, ["set", "a", "--priority", "1"]);
  const claim = String(rev(dir));
  const results = await Promise.all([
    jigQueue(dir, ["move", "b", "--top", "--revision", claim, "--json"]),
    jigQueue(dir, ["move", "a", "--top", "--revision", claim, "--json"]),
  ]);
  const landed = results.filter((r) => r.code === 0);
  const refused = results.filter((r) => r.code !== 0);
  assert.equal(landed.length, 1);
  assert.equal(refused.length, 1);
  assert.equal((JSON.parse((refused[0] as { out: string }).out) as { error: { code: string } }).error.code, "stale-revision");
});

test("a revision held from before the runtime was lost names a clone that is gone, and revision 0 is what a read reports now", async (t) => {
  const dir = project(t, ["a"]);
  await ok(dir, ["set", "a", "--priority", "1"]);
  const claim = rev(dir);
  assert.ok(claim > 0);
  fs.rmSync(path.join(dir, ".ai/runtime/revision"), { recursive: true, force: true });
  fs.rmSync(queueFile(dir), { force: true });
  assert.equal(await jsonCode(dir, ["set", "a", "--priority", "2", "--revision", String(claim)]), "stale-revision");
  assert.equal(queueExists(dir), false);
  const { r } = await envelope(dir, ["set", "a", "--priority", "2", "--revision", "0"]);
  assert.equal(r.code, 0, r.err);
});

test("a revision that is not one, or has no value, is a usage error and writes nothing", async (t) => {
  const dir = project(t, ["a"]);
  for (const bad of ["08", "-1", "abc", "1.5", ""]) assert.equal(await jsonCode(dir, ["set", "a", "--priority", "1", "--revision", bad]), "usage", `revision [${bad}]`);
  assert.equal(await jsonCode(dir, ["set", "a", "--priority", "1", "--revision"]), "usage");
  assert.equal(queueExists(dir), false);
});

test("outside an initialised project a write is refused with the code not-initialised", async (t) => {
  const dir = knowledgeProject(t);
  fs.rmSync(path.join(dir, ".ai"), { recursive: true });
  assert.equal(await jsonCode(dir, ["set", "a", "--priority", "1"]), "not-initialised");
});

// --- pause requests -----------------------------------------------------------------------------------------------------------

/** The request line of task `id`, its time replaced by T. */
const requestLine = (dir: string, id: string): string | undefined =>
  queueText(dir)
    .split("\n")
    .filter((l) => l.startsWith("request\t"))
    .map((l) => l.split("\t"))
    .filter((f) => f[1] === `task:${id}`)
    .map((f) => [f[0], f[1], f[2], "T", f[4]].join("\t"))[0];

test("a request is one line in canonical order after the items and dependencies, kept by every other write", async (t) => {
  const dir = project(t, ["a", "b"]);
  await ok(dir, ["set", "a", "--priority", "2"]);
  await ok(dir, ["depend", "b", "--on", "a", "--reason", "after a"]);
  assert.equal(await ok(dir, ["request", "b", "pause", "--reason", "lunch\tbreak"]), `queue: pause of task:b requested at ${AT}\n`);
  assert.equal(requestLine(dir, "b"), "request\ttask:b\tpause\tT\tlunch break");
  // When: UTC, to the second, so a consumer shows its age. The task need not be queued.
  assert.match(queueText(dir), /\nrequest\ttask:b\tpause\t\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\t/);
  await ok(dir, ["request", "task:a", "pause"]);
  const kinds = queueText(dir).split("\n").slice(1).filter((l) => l !== "").map((l) => l.split("\t")[0]);
  assert.deepEqual(kinds, ["item", "item", "dep", "request", "request"]);
  assert.equal(requestLine(dir, "a"), "request\ttask:a\tpause\tT\t");
  // Every other write keeps the requests, and a remove of the item too.
  await ok(dir, ["move", "a", "--bottom"]);
  await ok(dir, ["remove", "b"]);
  assert.equal(requestLine(dir, "b"), "request\ttask:b\tpause\tT\tlunch break");
  assert.deepEqual(items(dir), ["task:a - 300 2"]);
});

test("a request is sticky, only cancel takes it out, and a task gone to the trash still has its request cancelled", async (t) => {
  const dir = project(t, ["a"]);
  await ok(dir, ["request", "a", "pause"]);
  const first = queueText(dir);
  assert.equal(await jsonCode(dir, ["request", "a", "pause"]), "already-exists");
  assert.equal(queueText(dir), first, "the first request keeps its time");
  assert.equal(await ok(dir, ["cancel", "task:a", "pause"]), "queue: pause request of task:a cancelled\n");
  assert.equal(requestLine(dir, "a"), undefined);
  assert.equal(await jsonCode(dir, ["cancel", "a", "pause"]), "not-found");
  await ok(dir, ["request", "a", "pause"]);
  fs.rmSync(path.join(dir, ".ai/workspace/tasks/a"), { recursive: true });
  assert.equal(await ok(dir, ["cancel", "a", "pause"]), "queue: pause request of task:a cancelled\n");
});

test("a request is refused by the task's state, and what is not a pause of a task is a usage error", async (t) => {
  const dir = project(t, ["a", "b", "c"]);
  epic(dir, "big");
  task(dir, "a", { status: "active", paused: "true" });
  task(dir, "b", { status: "abandoned" });
  task(dir, "c", { status: "archived" });
  for (const [id, words] of [["a", "is already paused"], ["b", "is abandoned"], ["c", "is archived"]] as const) {
    const { r, env } = await envelope(dir, ["request", id, "pause"]);
    assert.equal(r.code, 1);
    assert.deepEqual(env.error, { code: "failed", message: `queue request: task ${id} ${words}` });
  }
  assert.equal(await jsonCode(dir, ["request", "nobody", "pause"]), "not-found");
  assert.equal(await jsonCode(dir, ["request", "epic:big", "pause"]), "usage");
  assert.equal(await jsonCode(dir, ["cancel", "epic:big", "pause"]), "usage");
  assert.equal(await jsonCode(dir, ["request", "c", "resume"]), "usage");
  assert.equal(await jsonCode(dir, ["request", "c"]), "usage");
  assert.equal(await jsonCode(dir, ["cancel", "c", "pause", "--reason", "x"]), "usage");
  assert.equal(queueExists(dir), false);
});

test("a request or a cancel made under a stale revision is refused and changes nothing", async (t) => {
  const dir = project(t, ["a", "b"]);
  const old = rev(dir);
  await ok(dir, ["request", "a", "pause"]);
  const before = queueText(dir);
  assert.equal(await jsonCode(dir, ["request", "b", "pause", "--revision", String(old)]), "stale-revision");
  assert.equal(await jsonCode(dir, ["cancel", "a", "pause", "--revision", String(old)]), "stale-revision");
  assert.equal(queueText(dir), before);
});
