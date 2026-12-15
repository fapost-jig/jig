// `jig status`, the queue in the report and the queue's advice (task bash-tests-to-ts-5, block ST3). Moved from the sections "the queue in the
// report" and "the queue's advice" of tests/status.t.sh at v0.51.2 (and three live tests of them): status_queue_without_a_queue_shows_no_place,
// status_queue_shows_rank_priority_dependencies_and_a_pause_request, status_queue_ranks_a_task_within_its_epics_level,
// status_queue_reads_no_queue_of_another_format_version, status_queue_terminal_shows_the_place_as_notes, status_prints_the_queue_advice_when_a_queue_exists,
// status_prints_next_none_with_the_reason_when_nothing_is_advised, status_has_no_advice_line_without_a_queue_file,
// status_terminal_shows_the_advice_among_the_tasks_and_not_under_needs, status_html_shows_the_next_task_only_with_a_queue and
// status_json_is_unchanged_by_the_queue (adr-20261022-the-next-task-is-advised-from-the-queue).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, installed, report, reportLines, status } from "./status-head-helpers.ts";
import { terminal } from "./status-out-helpers.ts";
import { PAGE, draw } from "./status-page-helpers.ts";
import { ok, readFile, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

/** `_stq_setup`: an installed project with a filed task for each id. */
async function setup(t: TestCtx, ...ids: string[]): Promise<string> {
  const dir = await installed(t);
  for (const id of ids) fixtureTask(dir, id, `task/${id}`, "active");
  return dir;
}

/** `_stq_epic`: a spec whose roadmap declares an open epic, and tasks linked to it by their `Spec:` line. */
function epic(dir: string, spec: string, ...ids: string[]): void {
  writeFile(dir, `.ai/specs/${spec}/spec.md`, `# ${spec}\n`);
  writeFile(dir, `.ai/specs/${spec}/roadmap.md`, `# Roadmap\n\nEpic: epic/${spec}\n\n## Phase 1 — One\n`);
  for (const id of ids) {
    fixtureTask(dir, id, `task/${id}`, "active");
    writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n\nSpec: .ai/specs/${spec}/ — Phase 1\n`);
  }
}

/** `_stq_age_request`: the pause request of the task made years old, so its age is counted in days and no test meets a minute boundary. */
function ageRequest(dir: string, id: string): void {
  const file = path.join(dir, ".ai", "runtime", "queue");
  const lines = fs.readFileSync(file, "utf8").split("\n").map((l) => {
    const f = l.split("\t");
    if (f[0] === "request" && f[1] === `task:${id}`) f[3] = "2020-01-01T00:00:00Z";
    return f.join("\t");
  });
  fs.writeFileSync(file, lines.join("\n"));
}

/** `_stq_task_block`: the `task <id>` line of the plain report, with the indented lines under it. */
function taskBlock(out: string, id: string): string[] {
  const block: string[] = [];
  let on = false;
  for (const line of out.split("\n")) {
    if (line.startsWith(`task ${id} `)) {
      on = true;
      block.push(line);
    } else if (on && line.startsWith("  ")) block.push(line);
    else on = false;
  }
  return block;
}

test("the queue shows no place for a task when there is no queue", async (t) => {
  const dir = await setup(t, "a");
  assert.deepEqual(taskBlock(await report(dir), "a"), ["task a class= status=active"]);
  const ctx = await ok(dir, ["context", "--task", "a", "--files", "x"]);
  lacks(ctx, "queue:");
});

test("the queue shows a task's rank, priority, what it waits for and a pause request", async (t) => {
  const dir = await setup(t, "a", "b", "c");
  await ok(dir, ["queue", "set", "a", "--priority", "1"]);
  await ok(dir, ["queue", "move", "b", "--bottom"]);
  await ok(dir, ["queue", "depend", "b", "--on", "a", "--reason", "needs the format"]);
  await ok(dir, ["queue", "depend", "b", "--on", "task:c", "--reason", "reads it"]);
  await ok(dir, ["queue", "request", "b", "pause", "--reason", "standup"]);
  ageRequest(dir, "b");
  let out = await report(dir);
  assert.deepEqual(taskBlock(out, "a"), ["task a class= status=active queue=1/2 priority=1"]);
  const block = taskBlock(out, "b");
  assert.equal(block[0], "task b class= status=active queue=2/2");
  assert.equal(block[1], "  waits for task:a: needs the format");
  assert.equal(block[2], "  waits for task:c: reads it");
  assert.match(block[3] ?? "", /^ {2}pause requested [0-9]+ days ago: standup$/);
  // A pause request of a task that is not queued shows too: c is only waited for.
  await ok(dir, ["queue", "request", "c", "pause"]);
  ageRequest(dir, "c");
  out = await report(dir);
  const c = taskBlock(out, "c");
  assert.equal(c[0], "task c class= status=active", `c is queued: ${c.join("\n")}`);
  assert.match(c[1] ?? "", /^ {2}pause requested [0-9]+ days ago$/);
});

test("the queue ranks a task within its epic's level", async (t) => {
  const dir = await setup(t, "a");
  epic(dir, "big", "t1", "t2");
  await ok(dir, ["queue", "move", "a", "--top"]);
  await ok(dir, ["queue", "move", "t1", "--bottom"]);
  await ok(dir, ["queue", "move", "t2", "--top"]);
  const out = await report(dir);
  hasPart(out, "task t2 class= status=active queue=1/2");
  hasPart(out, "task t1 class= status=active queue=2/2");
  hasPart(out, "task a class= status=active queue=1/1");
});

test("the report reads no queue of another format version", async (t) => {
  const dir = await setup(t, "a");
  await ok(dir, ["queue", "set", "a", "--priority", "1"]);
  await ok(dir, ["queue", "request", "a", "pause"]);
  const file = ".ai/runtime/queue";
  assert.match(readFile(dir, file), /^# jig queue 1/);
  writeFile(dir, file, readFile(dir, file).replace(/^# jig queue 1/, "# jig queue 2"));
  assert.deepEqual(taskBlock(await report(dir), "a"), ["task a class= status=active"]);
});

test("at a terminal the queue's place is shown as notes on the task's row", async (t) => {
  const dir = await setup(t, "a", "b", "c");
  await ok(dir, ["queue", "set", "a", "--priority", "2"]);
  await ok(dir, ["queue", "depend", "b", "--on", "a", "--reason", "after a"]);
  await ok(dir, ["queue", "request", "b", "pause"]);
  let out = await terminal(dir);
  const row = (id: string): string => out.split("\n").find((l) => l.includes(` ${id}  `)) ?? "";
  hasPart(row("a"), "queue 1/2");
  hasPart(row("a"), "priority 2");
  hasPart(row("b"), "queue 2/2");
  hasPart(row("b"), "waits for task:a: after a");
  hasPart(row("b"), "pause requested");
  // A task that needs the reader carries what it waits for as a detail.
  await ok(dir, ["task", "pause", "c"]);
  await ok(dir, ["queue", "depend", "c", "--on", "b", "--reason", "after b"]);
  out = await terminal(dir);
  assert.match(out, /^ +queue: waits for task:b: after b$/m);
});

/** `_status_next_queue`: an installed project with two filed tasks and a queue. */
async function advised(t: TestCtx): Promise<string> {
  const dir = await installed(t);
  fixtureTask(dir, "a", "task/a", "active", "class:T1");
  fixtureTask(dir, "b", "task/b", "active", "class:T1");
  await ok(dir, ["queue", "set", "a", "--priority", "1"]);
  await ok(dir, ["queue", "set", "b", "--priority", "2"]);
  return dir;
}

test("status prints the queue's advice once, among the tasks, never under what needs you, and not in the data", async (t) => {
  const dir = await advised(t);
  const want = (await ok(dir, ["queue", "next"])).split("\n")[0] as string;
  hasPart(want, "next: task:a — ");
  const out = await report(dir);
  const lines = reportLines(out);
  assert.equal(lines.filter((l) => l.startsWith("next: ")).length, 1);
  assert.equal(lines.find((l) => l.startsWith("next: ")), want);
  // After the task lines, before the current task.
  assert.equal((lines[lines.findIndex((l) => l.startsWith("task b ")) + 1] ?? "").slice(0, 6), "next: ");

  // At a terminal the row sits in the tasks section; whatever else needs the reader (the fixture has no session hook), not this.
  const sectionOf = (text: string, needle: string): string[] => {
    let section = "";
    const found: string[] = [];
    for (const l of text.split("\n")) {
      if (l.startsWith("-- ")) section = l.split(/\s+/)[1] ?? "";
      if (l.includes(needle)) found.push(section);
    }
    return found;
  };
  let term = await terminal(dir);
  hasPart(term, "next: task:a — ");
  lacks(term, "warn  next:");
  assert.deepEqual(sectionOf(term, "next: task:a"), ["Tasks"]);

  // The page names the next task, and the data does not.
  hasPart(await draw(dir), "<dt>Next task</dt><dd>task:a — ");
  const json = await status(dir, ["--json"]);
  lacks(json.out, "next:");

  // `next: none` is an answer too, never an item that needs the reader.
  await ok(dir, ["task", "pause", "a"]);
  await ok(dir, ["task", "pause", "b"]);
  term = await terminal(dir);
  hasPart(term, "next: none — every queued task is paused");
  assert.deepEqual(sectionOf(term, "next: none"), ["Tasks"]);
  lacks(term, "warn  next:");
});

test("status prints next: none with the reason when nothing is advised", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "a", "task/a", "active", "class:T1");
  await ok(dir, ["queue", "set", "a", "--priority", "1"]);
  await ok(dir, ["task", "pause", "a"]);
  const out = await report(dir);
  hasPart(out, "next: none — every queued task is paused");
  assert.equal(reportLines(out).filter((l) => l.startsWith("next: ")).length, 1);
});

test("status has no advice line, and its page no next task, without a queue file", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "a", "task/a", "active", "class:T1");
  assert.equal(fs.existsSync(path.join(dir, ".ai", "runtime", "queue")), false, "the fixture has a queue");
  lacks(await report(dir), "next:");
  lacks(await terminal(dir), "next:");
  const page = await draw(dir);
  lacks(page, "Next task");
  assert.equal(fs.existsSync(path.join(dir, PAGE)), true);
  // A queue gives the page its next task.
  await ok(dir, ["queue", "set", "a", "--priority", "1"]);
  hasPart(await draw(dir), "<dt>Next task</dt><dd>task:a — ");
});
