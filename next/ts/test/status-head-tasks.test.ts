// `jig status`, the task lines (task bash-tests-to-ts-5, block ST1): the line of each task with its class and status and the marks that
// follow it (blocking findings, a stale review receipt, paused, autopilot, a worktree), the current task, and the review receipt
// `status` reads without resolving knowledge. Moved from tests/status.t.sh at v0.51.2 (plus two live tests of the same section):
// lists_active_tasks through omits_review_stale_when_there_is_no_receipt_at_all, current_task_*, the paused lines, shows_where_a_task_started
// _in_a_worktree_is and the five autopilot marker scenarios.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { ACTIVE_T2, installed, report, reportLines, status, taskState } from "./status-head-helpers.ts";
import { git, jigTask, ok, readFile, writeFile } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const taskLines = (out: string): string[] => reportLines(out).filter((l) => l.startsWith("task "));

test("an active task is listed with its class and status, and the report no longer says there are none", async (t) => {
  const dir = await installed(t);
  taskState(dir, "TASK-1", ACTIVE_T2);
  const out = await report(dir);
  assert.deepEqual(taskLines(out), ["task TASK-1 class=T2 status=active"]);
  lacks(out, "no active tasks");
});

test("a task with an open P1 finding gets its blocking count, and one whose findings do not block does not", async (t) => {
  const dir = await installed(t);
  taskState(dir, "TASK-1", ACTIVE_T2);
  writeFile(dir, ".ai/workspace/tasks/TASK-1/findings", "F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\n");
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active blocking=1"]);
  writeFile(dir, ".ai/workspace/tasks/TASK-1/findings", "F1\tP2\topen\ta.sh:1\tminor\t2026-09-08\t\n");
  const out = await report(dir);
  assert.deepEqual(taskLines(out), ["task TASK-1 class=T2 status=active"]);
  lacks(out, "blocking=");
});

test("a task whose review receipt no longer matches is marked review=stale; a current receipt and no receipt are not", async (t) => {
  const dir = await installed(t);
  taskState(dir, "TASK-1", ACTIVE_T2);
  // No receipt at all.
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active"]);
  // A receipt whose tree cannot match anything real: any working tree makes this stale, without hashing the fixture's own files.
  const zero = "0000000000000000000000000000000000000000";
  writeFile(
    dir,
    ".ai/workspace/tasks/TASK-1/receipt",
    `stage: review\nreviewed_at: 2026-09-08\ntree: ${zero}\nbase_commit: ${zero}\nhead: ${zero}\ndesign: -\nfindings: -\n`,
  );
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active review=stale"]);

  // A receipt written by the task's own command, on the tree it describes: current.
  const real = await installed(t);
  await ok(real, ["task", "new", "TASK-1", "--class", "T2"]);
  await ok(real, ["task", "start", "TASK-1"]);
  await ok(real, ["task", "receipt", "TASK-1", "--stage", "review"]);
  const out = await report(real);
  assert.ok(taskLines(out).includes("task TASK-1 class=T2 status=active"), out);
  lacks(out, "review=stale");
});

test("status does not resolve knowledge for the receipt: a context the full check calls stale leaves the line alone, and the page says not checked", async (t) => {
  const dir = await installed(t);
  await ok(dir, ["task", "new", "TASK-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "TASK-1"]);
  // The task changes a file, so its receipt records the diff and the knowledge that applies to it.
  writeFile(dir, "src/a.txt", "a\n");
  commitAll(dir, "a change");
  await ok(dir, ["task", "receipt", "TASK-1", "--stage", "review"]);
  // The knowledge the review read is no longer what it was (the receipt's context hash cannot match): only a check that resolves knowledge sees it.
  const receipt = ".ai/workspace/tasks/TASK-1/receipt";
  assert.match(readFile(dir, receipt), /^context: [0-9a-f]+$/m);
  writeFile(dir, receipt, readFile(dir, receipt).replace(/^context: .*$/m, `context: ${"0".repeat(40)}`));
  const full = await jigTask(dir, ["receipt", "TASK-1", "--check"]);
  const out = await report(dir);
  assert.ok(taskLines(out).includes("task TASK-1 class=T2 status=active"), out);
  lacks(out, "review=stale");
  // The full check, the one the gates use, resolves it and says so.
  assert.equal(full.code, 1, full.out + full.err);
  hasPart(full.out + full.err, "receipt: stale (context, reviewed ");

  const html = await status(dir, ["--html"]);
  assert.equal(html.code, 0, html.err);
  const page = readFile(dir, ".ai/runtime/status.html");
  hasPart(page, "not checked");
  lacks(page, ">current<");
});

test("a task is paused with its reason when it has one, and without parentheses when it has none", async (t) => {
  const dir = await installed(t);
  const base = ["branch: main", "class: T2", "status: active", "knowledge_consolidated: false"];
  taskState(dir, "TASK-1", [...base, "paused: true", "paused_at: 2026-09-01", "paused_reason: waiting on API access", "created_at: 2026-09-08", "updated_at: 2026-09-08"]);
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active paused (waiting on API access)"]);
  taskState(dir, "TASK-1", [...base, "paused: true", "paused_at: 2026-09-01", "created_at: 2026-09-08", "updated_at: 2026-09-08"]);
  const out = await report(dir);
  assert.deepEqual(taskLines(out), ["task TASK-1 class=T2 status=active paused"]);
  lacks(out, "paused (");
});

test("the current task is named by the branch checked out, none elsewhere, and ambiguous when two tasks are on one branch", async (t) => {
  const dir = await installed(t);
  hasPart(await report(dir), "current task: none");
  git(dir, "checkout", "-q", "-b", "feature/x");
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  hasPart(await report(dir), "current task: T-1");
  git(dir, "checkout", "-q", "main");
  hasPart(await report(dir), "current task: none");

  // Two tasks on one branch, which branch-per-task otherwise prevents.
  const two = await installed(t);
  fs.writeFileSync(path.join(two, ".ai", "config.yaml"), readFile(two, ".ai/config.yaml").replace(/^git\.branch_per_task:.*$/m, "git.branch_per_task: false"));
  await ok(two, ["task", "new", "T-1"]);
  await ok(two, ["task", "start", "T-1"]);
  await ok(two, ["task", "new", "T-2"]);
  await ok(two, ["task", "start", "T-2"]);
  const out = await report(two);
  hasPart(out, "current task: ambiguous (");
  hasPart(out, "T-1");
  hasPart(out, "T-2");
});

test("a task started in a worktree shows where it is and its uncommitted files, and is not the current task here", async (t) => {
  const dir = await installed(t);
  commitAll(dir, "jig init snapshot");
  await ok(dir, ["task", "new", "T-1"]);
  const started = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
  writeFile(wt, "a.txt", "a\n");
  writeFile(wt, "b.txt", "b\n");
  const out = await report(dir);
  hasPart(out, `task T-1 class= status=active worktree=${wt} uncommitted=2`);
  // It is not current here: its branch is checked out elsewhere.
  hasPart(out, "current task: none");
});

test("autopilot is marked for a running or a stopped run, and not for a finished one or a task that never had one", async (t) => {
  const dir = await installed(t);
  const marked = (run: string, repairs: number): string[] =>
    ["branch: feature/TASK-1", "class: T2", "status: active", "knowledge_consolidated: false", `autopilot: ${run}`, `autopilot_repairs: ${repairs}`, "created_at: 2026-09-08", "updated_at: 2026-09-08"];
  taskState(dir, "TASK-1", marked("on", 0));
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active autopilot=on"]);
  taskState(dir, "TASK-1", marked("stopped", 2));
  assert.deepEqual(taskLines(await report(dir)), ["task TASK-1 class=T2 status=active autopilot=stopped"]);
  taskState(dir, "TASK-1", marked("done", 0));
  let out = await report(dir);
  assert.deepEqual(taskLines(out), ["task TASK-1 class=T2 status=active"]);
  lacks(out, "autopilot=");

  const fresh = await installed(t);
  await ok(fresh, ["task", "new", "TASK-1", "--class", "T2"]);
  await ok(fresh, ["task", "start", "TASK-1"]);
  out = await report(fresh);
  assert.ok(taskLines(out).includes("task TASK-1 class=T2 status=active"), out);
  lacks(out, "autopilot=");
});

test("a real autopilot run, started and stopped through the command, shows in the task line", async (t) => {
  const dir = await installed(t);
  await ok(dir, ["task", "new", "TASK-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "TASK-1"]);
  await ok(dir, ["task", "autopilot", "TASK-1", "start"]);
  hasPart(await report(dir), "autopilot=on");
  await ok(dir, ["task", "autopilot", "TASK-1", "stop", "--reason", "human gate"]);
  hasPart(await report(dir), "autopilot=stopped");
});
