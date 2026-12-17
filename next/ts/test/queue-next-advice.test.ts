// Moves the "next task" scenarios of the v0.51.2 tests/queue.t.sh (test_queue_next_on_an_empty_queue_says_none to
// test_queue_next_reads_and_changes_nothing): what `jig queue next` advises, by priority and position, and what it says when it
// has nothing to advise. A project of files with a fake git; the scenarios that file tasks away or branch an epic use a real
// repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { epic, jsonCode, project, queueExists, queueText } from "./queue-cmd-helpers.ts";
import { fq, fok, has, hk, lacks, nextJson, nextText, qtask, realProject, rev, rj, rnext, rnextJson, rq } from "./queue-next-helpers.ts";
import { git, writeFile } from "./task-helpers.ts";

const SLOTS = "runner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)";

test("next on an empty queue says none, counts the active tasks the queue does not know, and a closed task is not one", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  assert.equal(await nextText(dir), `next: none — the queue holds no task to take\nnot queued: 1 task — jig queue set <id> --priority <p>\n${SLOTS}\n`);
  has(
    await nextJson(dir),
    '"data":{"next":null,"reason":"empty","waiting":[],"taken":[],"in_progress":[],"blocked":[],"not_queued":1,"resume":[],"slots":{"limit":2,"building":0,"free":2},"runner":"subagent","hotfix":[]}}',
  );
  assert.equal(queueExists(dir), false);
  qtask(dir, "a", "new", "closed");
  await fok(dir, ["set", "a", "--priority", "1"]);
  assert.equal(await nextText(dir), `next: none — the queue holds no task to take\n${SLOTS}\n`);
});

test("next takes the most urgent priority, then the next one down, and none last", async (t) => {
  const dir = project(t, []);
  for (const id of ["a", "b", "c", "d"]) qtask(dir, id, "new");
  await fok(dir, ["set", "a", "--priority", "none"]);
  await fok(dir, ["set", "b", "--priority", "3"]);
  await fok(dir, ["set", "c", "--priority", "1"]);
  await fok(dir, ["set", "d", "--priority", "5"]);
  has(await nextText(dir), "next: task:c — 1 of 4 on the top level, priority 1, not started");
  await fok(dir, ["remove", "c"]);
  has(await nextText(dir), "next: task:b — ");
  await fok(dir, ["remove", "b"]);
  has(await nextText(dir), "next: task:d — ");
  await fok(dir, ["remove", "d"]);
  has(await nextText(dir), "next: task:a — 1 of 1 on the top level, priority none, not started");
});

test("next never advises a started task, and an abandoned task leaves the queue", async (t) => {
  const dir = realProject(t);
  qtask(dir, "a", "new");
  qtask(dir, "b", "started");
  qtask(dir, "c", "new");
  qtask(dir, "d", "started");
  for (const [id, p] of [["a", "2"], ["b", "2"], ["c", "2"], ["d", "1"]] as const) await rq(dir, "set", id, "--priority", p);
  // A P1 task is started, so it is not advised; among the rest, by position.
  assert.equal(
    await rnext(dir),
    `next: task:a — 2 of 4 on the top level, priority 2, not started\nin progress: task:d (P1), task:b (P2)\n${SLOTS}\n`,
  );
  await rq(dir, "move", "c", "--top");
  has(await rnext(dir), "next: task:c — 1 of 4 on the top level, priority 2, not started");
  await rj(dir, ["task", "abandon", "c"]);
  await rj(dir, ["task", "abandon", "a"]);
  assert.equal(await rnext(dir), `next: none — every queued task left is in progress\nin progress: task:d (P1), task:b (P2)\n${SLOTS}\n`);
  has(
    await rnextJson(dir),
    '"data":{"next":null,"reason":"in_progress","waiting":[],"taken":[],"in_progress":[{"ref":"task:d","id":"d","priority":1},{"ref":"task:b","id":"b","priority":2}],"blocked":[],"not_queued":0,"resume":[],"slots":{"limit":2,"building":0,"free":2},"runner":"subagent","hotfix":[]}}',
  );
  // A task with no priority reads as such, and a new one is advised again.
  qtask(dir, "e", "started");
  await rq(dir, "set", "e", "--priority", "none");
  qtask(dir, "f", "new");
  await rq(dir, "set", "f", "--priority", "none");
  assert.equal(
    await rnext(dir),
    `next: task:f — 4 of 4 on the top level, priority none, not started\nin progress: task:d (P1), task:b (P2), task:e (no priority)\n${SLOTS}\n`,
  );
});

test("next gives the reason in progress only after waiting, taken and nothing else", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  qtask(dir, "t", "new");
  qtask(dir, "p", "started");
  qtask(dir, "z", "new", "active", { paused: "true" });
  for (const id of ["w", "t", "p", "z"]) await fok(dir, ["set", id, "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "p", "--reason", "after p"]);
  writeFile(dir, ".ai/runtime/taken/t/s1", "checkout: /x/shop\nsince: 2026-10-30T15:09:12Z\n");
  has(await nextJson(dir), '"next":null,"reason":"waiting",');
  await fok(dir, ["remove", "w"]);
  has(await nextJson(dir), '"next":null,"reason":"taken",');
  await fok(dir, ["remove", "t"]);
  has(await nextJson(dir), '"next":null,"reason":"in_progress",');
  await fok(dir, ["remove", "p"]);
  has(await nextJson(dir), '"next":null,"reason":"paused","waiting":[],"taken":[],"in_progress":[],');
});

test("next orders the levels by the top-level position, an unqueued epic after every queued item", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  epic(dir, "big", "t1", "t2");
  epic(dir, "other", "u1");
  for (const id of ["t1", "t2", "u1"]) qtask(dir, id, "new");
  for (const ref of ["a", "epic:big", "t1", "t2", "u1"]) await fok(dir, ["set", ref, "--priority", "1"]);
  await fok(dir, ["move", "t2", "--top"]);
  // The epic is queued after a: a goes first; without a, the epic's own tasks, by their position.
  has(await nextText(dir), "next: task:a — ");
  await fok(dir, ["remove", "a"]);
  has(await nextText(dir), "next: task:t2 — 1 of 2 on epic:big, priority 1, not started");
  // An epic that is not queued is after every queued top-level item.
  await fok(dir, ["remove", "epic:big"]);
  await fok(dir, ["set", "a", "--priority", "1"]);
  has(await nextText(dir), "next: task:a — ");
  await fok(dir, ["remove", "a"]);
  has(await nextText(dir), "next: task:t2 — ");
});

test("next reads a dependency on an archived task as broken", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  qtask(dir, "shelved", "started", "archived");
  await fok(dir, ["set", "w", "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "shelved", "--reason", "r shelved"]);
  has(await nextJson(dir), '{"ref":"task:w","on":"task:shelved","state":"broken","reason":"r shelved"}');
});

test("next reads a task dependency by what is known of it, and lists the waits in the order of their targets", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  for (const id of ["open_t", "hk_t", "gone_t", "unk_t", "closed_t"]) qtask(dir, id, "started");
  qtask(dir, "fin_t", "started", "consolidated");
  qtask(dir, "dead_t", "started", "abandoned");
  await fok(dir, ["set", "w", "--priority", "1"]);
  for (const on of ["open_t", "fin_t", "hk_t", "gone_t", "dead_t", "unk_t", "closed_t"]) await fok(dir, ["depend", "w", "--on", on, "--reason", `r ${on}`]);
  fs.rmSync(path.join(dir, ".ai/workspace/tasks/gone_t"), { recursive: true });
  hk(dir, "open_t", "open");
  hk(dir, "hk_t", "merged");
  hk(dir, "closed_t", "closed");
  const out = await nextJson(dir);
  has(out, '"data":{"next":null,"reason":"waiting","waiting":[');
  has(out, '{"ref":"task:w","on":"task:open_t","state":"open","reason":"r open_t"}');
  has(out, '{"ref":"task:w","on":"task:gone_t","state":"broken","reason":"r gone_t"}');
  has(out, '{"ref":"task:w","on":"task:dead_t","state":"broken","reason":"r dead_t"}');
  has(out, '{"ref":"task:w","on":"task:unk_t","state":"unknown","reason":"r unk_t"}');
  has(out, '{"ref":"task:w","on":"task:closed_t","state":"open","reason":"r closed_t"}');
  lacks(out, 'task:fin_t","state');
  lacks(out, 'task:hk_t","state');
  // In the queue's canonical order of dependencies (by target).
  assert.equal(
    await nextText(dir),
    [
      "next: none — every queued task waits for a dependency",
      "  task:w waits for task:closed_t: open",
      "  task:w waits for task:dead_t: broken — jig queue undepend task:w --on task:dead_t",
      "  task:w waits for task:gone_t: broken — jig queue undepend task:w --on task:gone_t",
      "  task:w waits for task:open_t: open",
      "  task:w waits for task:unk_t: unknown — jig housekeeping",
      "not queued: 4 tasks — jig queue set <id> --priority <p>",
      "runner: subagent (autopilot.runner)",
      "slots: 2 of 2 free (0 building)",
      "",
    ].join("\n"),
  );
});

test("next names the start for a dependency nobody has started, not housekeeping", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  qtask(dir, "d", "new");
  await fok(dir, ["set", "w", "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "d", "--reason", "r"]);
  const text = await nextText(dir);
  has(text, "task:w waits for task:d: not started — jig task start d");
  lacks(text, "jig housekeeping");
  has(await nextJson(dir), '{"ref":"task:w","on":"task:d","state":"unknown","reason":"r"}');
});

test("next reads only the last housekeeping run: an older merged is not a merge", async (t) => {
  const dir = project(t, []);
  qtask(dir, "w", "new");
  qtask(dir, "d", "started");
  await fok(dir, ["set", "w", "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "d", "--reason", "r"]);
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    [
      "--- run 2026-10-20T10:00:00Z forge=none",
      "2026-10-20T10:00:01Z task=d status=active remote=merged via=ancestry action=preserve",
      "--- run 2026-10-21T10:00:00Z forge=none",
      "2026-10-21T10:00:01Z task=d status=active remote=unknown via=ancestry action=preserve",
      "",
    ].join("\n"),
  );
  has(await nextText(dir), "task:w waits for task:d: unknown");
  hk(dir, "d", "merged");
  has(await nextText(dir), "next: task:w — ");
});

test("next reads an epic dependency by its roadmap, by the branch alone when the spec is gone, and an epic's tasks inherit its waits", async (t) => {
  const dir = realProject(t);
  qtask(dir, "w", "new");
  epic(dir, "base1", "e1");
  epic(dir, "fin1", "e2");
  epic(dir, "noepic1");
  epic(dir, "big", "t1");
  for (const id of ["t1", "e1", "e2"]) qtask(dir, id, "new");
  // A finished epic line, as an older jig left it.
  writeFile(dir, ".ai/specs/fin1/roadmap.md", "# Roadmap\n\nEpic: epic/fin1 — finished\n");
  await rq(dir, "set", "w", "--priority", "1");
  await rq(dir, "depend", "w", "--on", "epic:base1", "--reason", "a");
  await rq(dir, "depend", "w", "--on", "epic:fin1", "--reason", "b");
  await rq(dir, "depend", "w", "--on", "epic:noepic1", "--reason", "c");
  await rq(dir, "depend", "epic:big", "--on", "epic:base1", "--reason", "d");
  // noepic1 has no spec any more, and no branch.
  fs.rmSync(path.join(dir, ".ai/specs/noepic1"), { recursive: true });
  let out = await rnextJson(dir);
  has(out, '{"ref":"task:w","on":"epic:base1","state":"open","reason":"a"}');
  lacks(out, 'epic:fin1","state');
  has(out, '{"ref":"task:w","on":"epic:noepic1","state":"unknown","reason":"c"}');
  // The tasks of big inherit what big waits for: t1 waits, held by the epic.
  await rq(dir, "set", "t1", "--priority", "0");
  out = await rnextJson(dir);
  has(out, '{"ref":"epic:big","on":"epic:base1","state":"open","reason":"d"}');
  // A branch without a spec: an ancestor of the base is finished, any other is broken.
  await rq(dir, "depend", "epic:big", "--on", "epic:base1", "--reason", "d");
  git(dir, "branch", "epic/merged1");
  git(dir, "checkout", "-q", "-b", "epic/ahead1");
  git(dir, "commit", "-q", "--allow-empty", "-m", "ahead");
  git(dir, "checkout", "-q", "main");
  epic(dir, "merged1");
  epic(dir, "ahead1");
  await rq(dir, "depend", "w", "--on", "epic:merged1", "--reason", "e");
  await rq(dir, "depend", "w", "--on", "epic:ahead1", "--reason", "f");
  fs.rmSync(path.join(dir, ".ai/specs/merged1"), { recursive: true });
  fs.rmSync(path.join(dir, ".ai/specs/ahead1"), { recursive: true });
  out = await rnextJson(dir);
  lacks(out, 'epic:merged1","state');
  has(out, '{"ref":"task:w","on":"epic:ahead1","state":"broken","reason":"f"}');
  const text = await rnext(dir);
  has(text, "task:w waits for epic:ahead1: broken — jig queue undepend task:w --on epic:ahead1");
  has(text, "epic:big waits for epic:base1: open");
});

test("next skips what is not a candidate: paused, asked to pause, parked, finished, abandoned, gone", async (t) => {
  const dir = project(t, []);
  epic(dir, "big");
  qtask(dir, "paused_t", "new", "active", { paused: "true" });
  qtask(dir, "asked_t", "new");
  qtask(dir, "ready_t", "new", "ready");
  qtask(dir, "done_t", "new", "consolidated");
  qtask(dir, "dead_t", "new", "abandoned");
  qtask(dir, "gone_t", "new");
  qtask(dir, "ok_t", "new");
  for (const id of ["paused_t", "asked_t", "ready_t", "done_t", "dead_t", "gone_t", "ok_t", "epic:big"]) await fok(dir, ["set", id, "--priority", "0"]);
  await fok(dir, ["request", "asked_t", "pause"]);
  fs.rmSync(path.join(dir, ".ai/workspace/tasks/gone_t"), { recursive: true });
  let text = await nextText(dir);
  has(text, "next: task:ok_t — ");
  lacks(text, "not queued");
  await fok(dir, ["remove", "ok_t"]);
  text = await nextText(dir);
  has(text, "next: none — every queued task is paused");
  has(text, "not queued: 1 task — ");
  await fok(dir, ["cancel", "asked_t", "pause"]);
  qtask(dir, "paused_t", "new", "active", { paused: "false" });
  has(await nextText(dir), "next: task:paused_t — ");
  await fok(dir, ["move", "asked_t", "--top"]);
  has(await nextText(dir), "next: task:asked_t — ");
});

test("next counts the active tasks the queue does not know, and none once they are queued", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "q1", "new");
  qtask(dir, "q2", "new");
  qtask(dir, "p", "new", "active", { paused: "true" });
  qtask(dir, "r", "new", "ready");
  qtask(dir, "c", "started", "consolidated");
  await fok(dir, ["set", "q1", "--priority", "1"]);
  assert.equal(
    await nextText(dir),
    `next: task:q1 — 1 of 1 on the top level, priority 1, not started\nnot queued: 2 tasks — jig queue set <id> --priority <p>\n${SLOTS}\n`,
  );
  await fok(dir, ["set", "q2", "--priority", "1"]);
  await fok(dir, ["set", "a", "--priority", "1"]);
  has(await nextJson(dir), '"not_queued":0,');
  lacks(await nextText(dir), "not queued");
});

test("next names why it has nothing to advise: waiting, then paused, then empty", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "b", "new", "active", { paused: "true" });
  qtask(dir, "c", "new");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "1"]);
  await fok(dir, ["depend", "a", "--on", "c", "--reason", "r"]);
  // a waits, b is paused: waiting wins.
  has(await nextJson(dir), '"next":null,"reason":"waiting"');
  // Without a waiting candidate the pause is the reason.
  await fok(dir, ["undepend", "a", "--on", "c"]);
  await fok(dir, ["remove", "a"]);
  has(await nextJson(dir), '"next":null,"reason":"paused"');
  await fok(dir, ["remove", "b"]);
  has(await nextJson(dir), '"next":null,"reason":"empty"');
});

test("next --json shape is pinned: the advised task, a wait, a started task on an epic level", async (t) => {
  const dir = project(t, []);
  for (const id of ["a", "b", "c"]) qtask(dir, id, "new");
  epic(dir, "big", "t1");
  qtask(dir, "t1", "started");
  await fok(dir, ["set", "a", "--priority", "2"]);
  await fok(dir, ["set", "t1", "--priority", "none"]);
  await fok(dir, ["set", "b", "--priority", "1"]);
  await fok(dir, ["depend", "b", "--on", "c", "--reason", "needs c"]);
  const pos = queueText(dir)
    .split("\n")
    .filter((l) => l.startsWith("item\ttask:a\t"))
    .map((l) => l.split("\t")[3])[0];
  assert.equal(
    await nextJson(dir),
    `{"schema":1,"revision":${rev(dir)},"generated_at":"T","data":{"next":{"ref":"task:a","kind":"task","id":"a","level":null,"position":${pos},"priority":2,"started":false},"reason":null,"waiting":[{"ref":"task:b","on":"task:c","state":"unknown","reason":"needs c"}],"taken":[],"in_progress":[{"ref":"task:t1","id":"t1","priority":null}],"blocked":[],"not_queued":1,"resume":[],"slots":{"limit":2,"building":0,"free":2},"runner":"subagent","hotfix":[]}}\n`,
  );
  // A task on an epic's level, with no priority.
  await fok(dir, ["remove", "a"]);
  await fok(dir, ["remove", "b"]);
  has(
    await nextJson(dir),
    '"next":null,"reason":"in_progress","waiting":[],"taken":[],"in_progress":[{"ref":"task:t1","id":"t1","priority":null}],"blocked":[],"not_queued":3,"resume":[],"slots":{"limit":2,"building":0,"free":2},"runner":"subagent","hotfix":[]}}',
  );
});

test("next refuses an extra argument and a queue of a foreign format", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  assert.equal(await jsonCode(dir, ["next", "extra"]), "usage");
  assert.equal((await fq(dir, ["next", "extra"])).code, 1);
  writeFile(dir, ".ai/runtime/queue", "# jig queue 9\n");
  const r = await fq(dir, ["next", "--json"]);
  assert.equal(r.code, 1);
  assert.equal((JSON.parse(r.out) as { error: { code: string } }).error.code, "failed");
  has(r.out, "another format");
});

test("next reads and changes nothing: the queue, the task state and the revision stay", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started");
  qtask(dir, "b", "new");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["depend", "b", "--on", "a", "--reason", "r"]);
  await fok(dir, ["request", "a", "pause"]);
  const before = queueText(dir);
  const state = fs.readFileSync(path.join(dir, ".ai/workspace/tasks/a/state"), "utf8");
  const revision = rev(dir);
  await fok(dir, ["next"]);
  await fok(dir, ["next", "--json"]);
  await fok(dir, ["next", "--json"]);
  assert.equal(queueText(dir), before);
  assert.equal(fs.readFileSync(path.join(dir, ".ai/workspace/tasks/a/state"), "utf8"), state);
  assert.equal(rev(dir), revision);
});
