// Moves the "stopped run, slots and what cannot be taken now" scenarios of the v0.51.2 tests/queue.t.sh
// (test_queue_next_lists_an_answered_run_to_resume_and_not_in_progress to test_queue_next_a_stop_answered_while_another_session_
// holds_it_is_no_stop): an autopilot run a person answered is to resume, a slot is a task an agent is building, and a task a
// watcher cannot start (a stopped run, a stub, a release, a run that ended not merged) is blocked, not empty. A project of
// files with a fake git; the scenarios that run `jig task ...` or take a task use a real repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AT } from "./queue-cmd-helpers.ts";
import { project } from "./queue-cmd-helpers.ts";
import { answeredRun, brief, fok, has, hk, lacks, nextJson, nextText, qtask, realProject, realQueue, rj, rnext, rnextJson, rq } from "./queue-next-helpers.ts";
import { jig, writeFile } from "./task-helpers.ts";

const lines = (text: string): string[] => text.split("\n");

test("next lists an answered run to resume, in the order of the queue, and not in progress", async (t) => {
  const dir = project(t, []);
  await answeredRun(dir, "a", "1", "2026-11-14T09:00:00Z");
  // An earlier stop that a later one replaces.
  writeFile(
    dir,
    ".ai/workspace/tasks/a/autopilot",
    "2026-11-14T05:00:00Z\tstart\tgo\n2026-11-14T06:00:00Z\tstop\tone\n2026-11-14T07:00:00Z\tresume\tx\n2026-11-14T09:00:00Z\tstop\ttwo\n",
  );
  await answeredRun(dir, "b", "0", "2026-11-14T10:00:00Z");
  await answeredRun(dir, "c", "1", "2026-11-14T08:00:00Z");
  await answeredRun(dir, "e", "1", "-");
  await answeredRun(dir, "d", "-", "2026-11-14T07:00:00Z");
  qtask(dir, "n", "new");
  await fok(dir, ["set", "n", "--priority", "3"]);
  const text = await nextText(dir);
  assert.equal(lines(text)[0], "next: task:n — 5 of 5 on the top level, priority 3, not started");
  lacks(text, "in progress:");
  assert.equal(
    lines(text).find((l) => l.startsWith("resume first: "))?.replace(/answered ([0-9]+ [a-z]+ ago|just now)/g, "answered ago"),
    "resume first: task:b (P0, answered ago), task:c (P1, answered ago), task:a (P1, answered ago), task:e (P1, answered ago), task:d (no priority, answered ago)",
  );
  const json = await nextJson(dir);
  has(json, '"in_progress":[]');
  has(
    json,
    '"resume":[{"ref":"task:b","id":"b","priority":0,"stopped_at":"2026-11-14T10:00:00Z","answered_at":"2026-11-14T11:00:00Z"},{"ref":"task:c","id":"c","priority":1,"stopped_at":"2026-11-14T08:00:00Z","answered_at":"2026-11-14T11:00:00Z"},{"ref":"task:a","id":"a","priority":1,"stopped_at":"2026-11-14T09:00:00Z",',
  );
  has(json, '{"ref":"task:e","id":"e","priority":1,"stopped_at":null,');
  has(json, '{"ref":"task:d","id":"d","priority":null,"stopped_at":"2026-11-14T07:00:00Z",');
  has(json, '"next":{"ref":"task:n",');
});

test("next says just now for a fresh answer", async (t) => {
  const dir = project(t, []);
  await answeredRun(dir, "a", "2", "2026-11-14T09:00:00Z", AT);
  has(await nextText(dir), "resume first: task:a (P2, answered just now)");
});

test("next: a stopped run nobody answered is not to resume, it is a stop", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "active", { autopilot: "stopped" });
  await fok(dir, ["set", "a", "--priority", "1"]);
  const text = await nextText(dir);
  lacks(text, "resume first");
  lacks(text, "in progress");
  has(text, "next: none — blocked by a stop of a");
});

test("next skips an answered run another session holds", async (t) => {
  const dir = realProject(t);
  const q = realQueue(dir);
  await answeredRun(dir, "a", "1", "2026-11-14T09:00:00Z", "2026-11-14T11:00:00Z", false, q);
  await answeredRun(dir, "b", "2", "2026-11-14T09:00:00Z", "2026-11-14T11:00:00Z", false, q);
  // `_qt_take`: the other session works the task by writing its discovery.
  writeFile(dir, ".disc.md", "# Discovery\n");
  assert.equal((await jig(dir, ["task", "artifact", "write", "a", "discovery", "--from", path.join(dir, ".disc.md")], { env: { CLAUDE_CODE_SESSION_ID: "other-session" } })).code, 0);
  const me = { CLAUDE_CODE_SESSION_ID: "this-session" };
  const text = await rnext(dir, me);
  has(text, "resume first: task:b (P2, answered ");
  lacks(text, "task:a (P1, answered");
  has(text, "  task:a is taken by another session");
  lacks(await rnextJson(dir, me), '{"ref":"task:a","id":"a","priority":1,"stopped_at"');
});

test("next counts the slots by what is being built, and what holds none", async (t) => {
  const dir = project(t, []);
  qtask(dir, "b1", "started", "active", { autopilot: "on" });
  assert.ok((await nextText(dir)).includes("slots: 1 of 2 free (1 building)"));
  // Neither a consolidated run, a stopped one, an answered one nor one that ended holds a slot.
  qtask(dir, "b2", "started", "active", { autopilot: "on", knowledge_consolidated: "true" });
  qtask(dir, "s1", "started", "active", { autopilot: "stopped" });
  await answeredRun(dir, "s2", "-", "2026-11-14T09:00:00Z");
  qtask(dir, "d1", "started", "active", { autopilot: "done" });
  qtask(dir, "nb", "new");
  const last = async (): Promise<string> => lines(await nextText(dir)).filter((l) => l !== "").at(-1) ?? "";
  assert.equal(await last(), "slots: 1 of 2 free (1 building)");
  has(await nextJson(dir), '"slots":{"limit":2,"building":1,"free":1},"runner":"subagent","hotfix":[]}');
  // A run building in a task whose status is not active still counts only by its run.
  qtask(dir, "b3", "started", "active", { autopilot: "on" });
  qtask(dir, "b4", "started", "active", { autopilot: "on" });
  has(await nextJson(dir), '"slots":{"limit":2,"building":3,"free":0},"runner":"subagent","hotfix":[]}');
  assert.equal(await last(), "slots: 0 of 2 free (3 building)");
  fs.appendFileSync(path.join(dir, ".ai/config.local.yaml"), "autopilot.parallel: 5\n");
  assert.equal(await last(), "slots: 2 of 5 free (3 building)");
  // A run left `on` in a task abandoned or archived holds no slot: abandon and archive leave `autopilot` as it was. A ready
  // task still being built does.
  qtask(dir, "x1", "started", "abandoned", { autopilot: "on" });
  qtask(dir, "x2", "started", "archived", { autopilot: "on" });
  qtask(dir, "r1", "started", "ready", { autopilot: "on" });
  assert.equal(await last(), "slots: 1 of 5 free (4 building)");
});

test("next reads a rejected autopilot.parallel as one", async (t) => {
  const dir = project(t, []);
  qtask(dir, "b1", "started", "active", { autopilot: "on" });
  writeFile(dir, ".ai/config.local.yaml", "autopilot.parallel: 99\n");
  has(await nextJson(dir), '"slots":{"limit":1,"building":1,"free":0},"runner":"subagent","hotfix":[]}');
});

test("next keeps the verdict first and the slots last", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "t", "started");
  await answeredRun(dir, "r", "1", "2026-11-14T09:00:00Z");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "t", "--priority", "2"]);
  const text = lines(await nextText(dir));
  assert.equal(text[0], "next: task:a — 2 of 3 on the top level, priority 1, not started");
  has(text[1] ?? "", "in progress: task:t (P2)");
  has(text[2] ?? "", "resume first: task:r (P1, answered ");
  assert.equal(text[3], "runner: subagent (autopilot.runner)");
  assert.equal(text[4], "slots: 2 of 2 free (0 building)");
});

test("next: a task depending on a stopped run waits for a person, answered or not", async (t) => {
  const dir = realProject(t);
  qtask(dir, "w", "new");
  qtask(dir, "s", "started", "active", { autopilot: "stopped" });
  await rq(dir, "set", "w", "--priority", "1");
  await rq(dir, "depend", "w", "--on", "task:s", "--reason", "after s");
  assert.equal(
    await rnext(dir),
    [
      "next: none — blocked by a stop of s",
      "  task:w waits for task:s: its autopilot run is stopped, waiting for an answer or a free slot — jig status",
      "  task:s is stopped: its autopilot run waits for a person — jig status",
      "not queued: 1 task — jig queue set <id> --priority <p>",
      "runner: subagent (autopilot.runner)",
      "slots: 2 of 2 free (0 building)",
      "",
    ].join("\n"),
  );
  has(await rnextJson(dir), '"waiting":[{"ref":"task:w","on":"task:s","state":"waiting","reason":"after s"}]');
  // Answered or not, the run is still waited for; and the line shows beside an advice.
  await rj(dir, ["task", "autopilot", "s", "answer", "--answer", "go on"]);
  qtask(dir, "z", "new");
  await rq(dir, "set", "z", "--priority", "2");
  const text = await rnext(dir);
  has(text, "next: task:z");
  has(text, "  task:w waits for task:s: its autopilot run is stopped, waiting for an answer or a free slot — jig status");
  has(await rnextJson(dir), '"state":"waiting"');
  // Prune drops only a finished wait.
  await rq(dir, "prune");
  has((await rj(dir, ["queue", "list"])).out, "after s");
});

test("next: an answered run does not change what task start refuses", async (t) => {
  const dir = realProject(t);
  qtask(dir, "x", "new");
  qtask(dir, "y", "new");
  await rq(dir, "set", "x", "--priority", "1");
  await rq(dir, "set", "y", "--priority", "2");
  await answeredRun(dir, "r", "0", "2026-11-14T09:00:00Z", "2026-11-14T11:00:00Z", false, realQueue(dir));
  const r = await jig(dir, ["task", "start", "y"]);
  assert.equal(r.code, 1);
  has(r.out + r.err, "first in the queue is task:x (P1)");
  lacks(r.out + r.err, "task:r");
});

// --- what cannot be taken now (the amendment of 2026-11-16 to adr-20261022) -----------------------------------------------------

test("next: a queue held only by a stopped run is blocked, not empty", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "active", { autopilot: "stopped" });
  await fok(dir, ["set", "a", "--priority", "1"]);
  assert.equal(
    await nextText(dir),
    "next: none — blocked by a stop of a\n  task:a is stopped: its autopilot run waits for a person — jig status\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n",
  );
  has(await nextJson(dir), '"next":null,"reason":"blocked","waiting":[],"taken":[],"in_progress":[],"blocked":[{"ref":"task:a","id":"a","kind":"stopped"}],"not_queued":0,');
});

test("next: a stopped run at ready is a stop too", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "ready", { autopilot: "stopped" });
  await fok(dir, ["set", "a", "--priority", "1"]);
  has(await nextText(dir), "next: none — blocked by a stop of a");
});

test("next names the task behind a stop and lists the stop beside the advice", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "active", { autopilot: "stopped" });
  qtask(dir, "b", "new");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  const text = await nextText(dir);
  has(text, "next: task:b");
  has(text, "  task:a is stopped: its autopilot run waits for a person");
  const json = await nextJson(dir);
  has(json, '"next":{"ref":"task:b"');
  has(json, '"blocked":[{"ref":"task:a","id":"a","kind":"stopped"}]');
});

test("next: an answered stop is to resume, not blocked", async (t) => {
  const dir = project(t, []);
  await answeredRun(dir, "a", "1", "2026-11-14T09:00:00Z");
  const text = await nextText(dir);
  has(text, "resume first: task:a");
  lacks(text, "blocked");
  has(await nextJson(dir), '"blocked":[]');
});

test("next skips a task whose task.md holds only the stub, and offers it once it has a goal", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "b", "new");
  brief(dir, "a", "stub");
  brief(dir, "b", "goal");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  let text = await nextText(dir);
  has(text, "next: task:b");
  has(text, "  task:a has no goal yet: task.md holds only the stub — jig task artifact write a task --from <file>");
  brief(dir, "b", "stub");
  has(await nextText(dir), "next: none — blocked: a has no goal in its task.md yet");
  const json = await nextJson(dir);
  has(json, '"reason":"blocked"');
  has(json, '"blocked":[{"ref":"task:a","id":"a","kind":"stub"},{"ref":"task:b","id":"b","kind":"stub"}]');
  brief(dir, "a", "goal");
  text = await nextText(dir);
  has(text, "next: task:a");
});

test("next: a brief without the goal heading is not a stub", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  brief(dir, "a", "none");
  await fok(dir, ["set", "a", "--priority", "1"]);
  has(await nextText(dir), "next: task:a");
});

test("next: a started task with a stub is in progress, not blocked", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started");
  brief(dir, "a", "stub");
  await fok(dir, ["set", "a", "--priority", "1"]);
  const text = await nextText(dir);
  has(text, "next: none — every queued task left is in progress");
  lacks(text, "no goal yet");
});

test("next leaves a release notes task to the person", async (t) => {
  const dir = project(t, []);
  qtask(dir, "release-notes-2026-11-16", "new");
  qtask(dir, "b", "new");
  await fok(dir, ["set", "release-notes-2026-11-16", "--priority", "0"]);
  await fok(dir, ["set", "b", "--priority", "3"]);
  let text = await nextText(dir);
  has(text, "next: task:b");
  has(text, "  task:release-notes-2026-11-16 raises the version: a release stays a person's — start it by hand");
  qtask(dir, "b", "new", "closed");
  await fok(dir, ["remove", "b"]);
  text = await nextText(dir);
  has(text, "next: none — blocked: release-notes-2026-11-16 raises the version, which stays a person's");
  has(await nextJson(dir), '"blocked":[{"ref":"task:release-notes-2026-11-16","id":"release-notes-2026-11-16","kind":"version"}]');
});

test("next: a task with recorded release notes is a release", async (t) => {
  const dir = project(t, []);
  qtask(dir, "r", "new", "active", { notes_through: "abc123" });
  await fok(dir, ["set", "r", "--priority", "0"]);
  has(await nextText(dir), "next: none — blocked: r raises the version");
});

test("next: a run that ended not merged is a stop until housekeeping saw it merged", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "ready", { autopilot: "done", knowledge_consolidated: "true" });
  writeFile(dir, ".ai/workspace/tasks/a/autopilot", "2026-11-16T10:00:00Z\tstart\tunattended\n2026-11-16T11:00:00Z\tend\tnot merged: CI red\n");
  await fok(dir, ["set", "a", "--priority", "1"]);
  const text = await nextText(dir);
  has(text, "next: none — blocked by a stop of a");
  has(text, "  task:a ended not merged: its change waits for a person — jig status");
  has(await nextJson(dir), '"blocked":[{"ref":"task:a","id":"a","kind":"not_merged"}]');
  // Housekeeping saw it merged since: not a stop.
  hk(dir, "a", "merged");
  lacks(await nextText(dir), "blocked");
});

test("next: a run that ended with a pull request is not a stop", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "ready", { autopilot: "done", knowledge_consolidated: "true" });
  writeFile(dir, ".ai/workspace/tasks/a/autopilot", "2026-11-16T10:00:00Z\tstart\tunattended\n2026-11-16T11:00:00Z\tend\tpushed for review\n");
  await fok(dir, ["set", "a", "--priority", "1"]);
  const text = await nextText(dir);
  has(text, "next: none — the queue holds no task to take");
  lacks(text, "blocked");
});

test("next: a stopped run answered at ready is not a stop for a dependent", async (t) => {
  const dir = project(t, []);
  qtask(dir, "s", "started", "ready", { autopilot: "stopped", autopilot_answered: "2026-11-16T09:00:00Z" });
  qtask(dir, "w", "new");
  await fok(dir, ["set", "w", "--priority", "1"]);
  await fok(dir, ["depend", "w", "--on", "task:s", "--reason", "after s"]);
  const text = await nextText(dir);
  has(text, "next: none — every queued task waits for a dependency");
  lacks(text, "blocked");
});

test("next: work in progress comes before a stop in the verdict", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "active", { autopilot: "stopped" });
  qtask(dir, "b", "started");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  const text = await nextText(dir);
  has(text, "next: none — every queued task left is in progress");
  has(text, "in progress: task:b (P2)");
  has(text, "  task:a is stopped");
});

test("next: a stop comes before a pause in the verdict", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "started", "active", { autopilot: "stopped" });
  qtask(dir, "b", "new", "active", { paused: "true" });
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  has(await nextText(dir), "next: none — blocked by a stop of a");
});

test("next: a dependent held only by a stop is blocked", async (t) => {
  const dir = project(t, []);
  qtask(dir, "s", "started", "active", { autopilot: "stopped" });
  qtask(dir, "w", "new");
  await fok(dir, ["set", "s", "--priority", "1"]);
  await fok(dir, ["set", "w", "--priority", "2"]);
  await fok(dir, ["depend", "w", "--on", "task:s", "--reason", "after s"]);
  has(await nextText(dir), "next: none — blocked by a stop of s");
});

test("next: a dependent that also waits for something else is waiting, not blocked", async (t) => {
  const dir = project(t, []);
  qtask(dir, "s", "started", "active", { autopilot: "stopped" });
  qtask(dir, "v", "new");
  qtask(dir, "o", "started");
  await fok(dir, ["set", "s", "--priority", "1"]);
  await fok(dir, ["set", "v", "--priority", "2"]);
  await fok(dir, ["set", "o", "--priority", "3"]);
  await fok(dir, ["depend", "v", "--on", "task:s", "--reason", "after s"]);
  await fok(dir, ["depend", "v", "--on", "task:o", "--reason", "after o"]);
  // o is not finished and not stopped: a wait that resolves itself.
  has(await nextText(dir), "next: none — every queued task waits for a dependency");
});

test("task start is not refused for a task that cannot be taken first", async (t) => {
  const dir = realProject(t);
  qtask(dir, "x", "new");
  qtask(dir, "y", "new");
  brief(dir, "x", "stub");
  brief(dir, "y", "goal");
  await rq(dir, "set", "x", "--priority", "1");
  await rq(dir, "set", "y", "--priority", "2");
  const r = await jig(dir, ["task", "start", "y"]);
  lacks(r.out + r.err, "first in the queue is task:x");
});

test("next: a dependent of a stub is blocked by it", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "b", "new");
  brief(dir, "a", "stub");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  await fok(dir, ["depend", "b", "--on", "task:a", "--reason", "after a"]);
  has(await nextText(dir), "next: none — blocked: a has no goal in its task.md yet");
  has(await nextJson(dir), '"reason":"blocked"');
});

test("next: a stop answered while another session holds it is no stop for a dependent", async (t) => {
  const dir = realProject(t);
  qtask(dir, "c", "started", "active", { autopilot: "stopped", autopilot_answered: "2026-11-16T09:00:00Z" });
  qtask(dir, "d", "new");
  await rq(dir, "set", "d", "--priority", "1");
  await rq(dir, "depend", "d", "--on", "task:c", "--reason", "after c");
  // `_qt_take`: the other session works the task by writing its discovery.
  writeFile(dir, ".disc.md", "# Discovery\n");
  assert.equal((await jig(dir, ["task", "artifact", "write", "c", "discovery", "--from", path.join(dir, ".disc.md")], { env: { CLAUDE_CODE_SESSION_ID: "other-session" } })).code, 0);
  assert.ok(fs.existsSync(path.join(dir, ".ai/runtime/taken/c/other-session")));
  lacks(await rnext(dir, { CLAUDE_CODE_SESSION_ID: "this-session" }), "blocked");
});

test("next names the runner of a set: the personal setting, subagent by default and for a value that is none", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  const runnerLine = async (): Promise<string | undefined> => lines(await nextText(dir)).find((l) => l.startsWith("runner: "));
  assert.equal(await runnerLine(), "runner: subagent (autopilot.runner)");
  has(await nextJson(dir), '"runner":"subagent","hotfix":[]}');
  writeFile(dir, ".ai/config.local.yaml", "autopilot.runner: session\n");
  assert.equal(await runnerLine(), "runner: session (autopilot.runner)");
  has(await nextJson(dir), '"slots":{"limit":2,"building":0,"free":2},"runner":"session","hotfix":[]}');
  // The runner line comes right before the last line, the slots.
  const text = lines(await nextText(dir)).filter((l) => l !== "");
  assert.equal(text.at(-2), "runner: session (autopilot.runner)");
  assert.ok((text.at(-1) ?? "").startsWith("slots: "));
  writeFile(dir, ".ai/config.local.yaml", "autopilot.runner: elsewhere\n");
  assert.equal(await runnerLine(), "runner: subagent (autopilot.runner)");
});

test("a live hotfix takes every slot and is named before them; its consolidated knowledge gives them back", async (t) => {
  const dir = project(t, []);
  qtask(dir, "b1", "started", "active", { autopilot: "on" });
  qtask(dir, "hf", "started", "active", { route_depth: "hotfix", class: "T2" });
  const last2 = async (): Promise<string[]> => lines(await nextText(dir)).filter((l) => l !== "").slice(-2);
  assert.deepEqual(await last2(), [
    "hotfix: hf runs alone: finish the runs in flight, start no other task before its knowledge decision",
    "slots: 0 of 2 free (1 building)",
  ]);
  has(await nextJson(dir), '"slots":{"limit":2,"building":1,"free":0},"runner":"subagent","hotfix":["hf"]}');
  // Not started, or a T3 whose state says hotfix (read as full): not live.
  qtask(dir, "hf", "new", "active", { route_depth: "hotfix", class: "T2" });
  lacks(await nextText(dir), "hotfix:");
  qtask(dir, "hf", "started", "active", { route_depth: "hotfix", class: "T3" });
  lacks(await nextText(dir), "hotfix:");
  qtask(dir, "hf", "started", "ready", { route_depth: "hotfix", class: "T2" });
  has(await nextText(dir), "hotfix: hf runs alone");
  // A hotfix whose run stopped for a person, or that is paused, holds no slot (adr-20261114-a-waiting-run-holds-no-slot).
  qtask(dir, "hf", "started", "active", { route_depth: "hotfix", class: "T2", autopilot: "stopped" });
  assert.ok((await nextText(dir)).includes("slots: 1 of 2 free (1 building)"));
  lacks(await nextText(dir), "hotfix:");
  qtask(dir, "hf", "started", "active", { route_depth: "hotfix", class: "T2", paused: "true" });
  lacks(await nextText(dir), "hotfix:");
  qtask(dir, "hf", "started", "ready", { route_depth: "hotfix", class: "T2", knowledge_consolidated: "true" });
  const text = await nextText(dir);
  lacks(text, "hotfix:");
  assert.ok(text.includes("slots: 1 of 2 free (1 building)"));
});
