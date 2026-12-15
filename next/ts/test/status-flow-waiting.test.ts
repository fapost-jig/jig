// Autopilot runs stopped for a person and an answer at the human gate in `jig status` (task bash-tests-to-ts-5, block ST4). Moved from v0.51.2
// tests/status.t.sh, section "waiting for you": waiting_block_lists_stopped_runs_with_their_question_oldest_first,
// waiting_block_says_run_for_one_and_leaves_out_an_answered_run, phase_stop_names_the_unattended_runs_for_by_human,
// has_no_waiting_block_when_no_run_waits, waiting_block_marks_a_phase_task_and_a_run_at_its_repair_limit,
// waiting_block_header_has_no_by_human_when_no_run_is_unattended, a_terminal_shows_the_waiting_runs_as_one_item_with_details,
// a_terminal_labels_a_marked_run_by_its_id_and_marker, an_answered_run_with_blocking_findings_is_still_a_need,
// json_autopilot_stopped_carries_the_question_and_the_stop_time, json_has_no_item_for_an_answered_run,
// page_still_renders_a_stopped_run_with_its_item_data; and section "an answer at the human gate" (adr-20261119-a-gate-takes-an-answer):
// json_gate_items_carry_the_questions_and_the_last_answer, json_has_no_gate_item_for_an_answered_gate_and_asks_again_after_a_rewrite,
// page_and_text_say_a_gate_is_answered (the last three live), json_an_attended_stop_at_the_gate_is_the_gate_item, the four attended-stop
// tests after the gate or a resume, json_a_stop_at_the_gate_in_an_unattended_run_or_a_phase_is_unchanged and
// json_a_stopped_run_of_a_task_without_a_gate_keeps_its_stop_item.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installed } from "./status-head-helpers.ts";
import { terminal } from "./status-out-helpers.ts";
import { draw, startedTask } from "./status-page-helpers.ts";
import { statusText } from "./status-flow-helpers.ts";
import { jig, localConfig, ok, writeFile } from "./task-helpers.ts";

const has = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

const TEXT = { env: { JIG_TERMINAL: "0" } };
const ap = (dir: string, id: string, ...args: string[]): Promise<string> => ok(dir, ["task", "autopilot", id, ...args]);
const json = (dir: string): Promise<string> => statusText(dir, ["--json"]);
const item = (kind: string, id: string): string => `"kind":"${kind}","subject":{"type":"task","id":"${id}"}`;

/** `_status_stop_run`: a started task whose autopilot run stopped with `question`; the journal's stop time is rewritten to `at` when given. */
async function stopRun(dir: string, id: string, question: string, at?: string): Promise<void> {
  await startedTask(dir, id, "--class", "T2");
  await ap(dir, id, "start");
  await ap(dir, id, "stop", "--reason", question);
  if (at !== undefined) restamp(dir, id, at);
}

/** The stop line of the task's journal moved to `at`, so the order of the block is not a matter of the clock. */
function restamp(dir: string, id: string, at: string): void {
  const file = path.join(dir, ".ai", "workspace", "tasks", id, "autopilot");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^[^\t]*\tstop\t/m, `${at}\tstop\t`));
}

test("the waiting block lists the stopped runs with their question oldest first, says run for one, and leaves out an answered run", async (t) => {
  const dir = await installed(t);
  await stopRun(dir, "run-b", "which <db> to use & why?", "2026-01-02T00:00:00Z");
  await stopRun(dir, "run-a", "say which base to land on", "2026-01-03T00:00:00Z");
  await stopRun(dir, "run-c", "no", "2026-01-01T00:00:00Z");
  let out = await statusText(dir, [], TEXT);
  has(
    out,
    [
      "waiting for you: 3 autopilot runs (answer: jig task autopilot <id> answer --answer <text>)",
      "  run-c: no",
      "  run-b: which <db> to use & why?",
      "  run-a: say which base to land on",
      "",
    ].join("\n"),
  );
  // Each run is named in the block and on its own task line, nowhere else.
  has(out, "task run-a class=T2 status=active autopilot=stopped");
  // At a terminal: one item with the runs as details, the tasks in the Tasks section, not named again as needs.
  const term = await terminal(dir);
  has(term, "  warn  waiting for you: 3 autopilot runs (answer: jig task autopilot <id> answer --answer <text>)");
  has(term, "        run-c: no");
  has(term, "        run-b: which <db> to use & why?");
  lacks(term, "warn  task run-c");
  lacks(term, "Other");
  has(term, "  T2  run-c               autopilot=stopped");
  // The data of a stopped run: its question and when it stopped.
  const data = await json(dir);
  has(data, '"kind":"autopilot-stopped"');
  has(data, '"question":"which <db> to use & why?"');
  has(data, '"stopped_at":"2026-01-02T00:00:00Z"');
  has(
    data,
    "Answer from any session: jig task autopilot run-b answer --answer <text>; the run resumes when a session with a free slot runs jig task autopilot run-b resume (jig queue next lists it under resume first).",
  );
  has(await draw(dir), "Autopilot stopped and is waiting for you");
  // An answered run leaves the block, and says run for one.
  await ap(dir, "run-b", "answer", "--answer", "use sqlite");
  await ap(dir, "run-c", "answer", "--answer", "yes");
  out = await statusText(dir, [], TEXT);
  has(out, "waiting for you: 1 autopilot run (answer: jig task autopilot <id> answer --answer <text>)");
  has(out, "  run-a: say which base to land on");
  lacks(out, "run-b: which <db>");
  lacks(out, "run-c: no");
  has(out, "task run-b class=T2 status=active autopilot=answered");
});

test("with every stopped run answered there is no waiting block and no item, and an answered run with blocking findings is still a need", async (t) => {
  const dir = await installed(t);
  await stopRun(dir, "run-1", "a question");
  await ap(dir, "run-1", "answer", "--answer", "go");
  await ok(dir, ["task", "new", "other", "--class", "T1"]);
  lacks(await statusText(dir, [], TEXT), "waiting for you");
  const data = await json(dir);
  lacks(data, "autopilot-stopped");
  lacks(data, "phase-stopped");
  writeFile(dir, ".ai/workspace/tasks/run-1/findings", "F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\n");
  const term = await terminal(dir);
  has(term, "warn  task run-1 class=T2 status=active blocking=");
  has(term, "autopilot=answered");
});

test("a waiting run is marked by its phase, its unattended mode or its repair limit, and the header names --by human only when a run is unattended", async (t) => {
  const dir = await installed(t);
  await startedTask(dir, "run-1", "--class", "T2");
  await ap(dir, "run-1", "start", "--phase", "alpha/1");
  await ap(dir, "run-1", "stop", "--reason", "which index: a or b");
  localConfig(dir, "autopilot.unattended: true");
  await startedTask(dir, "run-2", "--class", "T2");
  await ap(dir, "run-2", "start");
  await ap(dir, "run-2", "repair", "--reason", "r1");
  await ap(dir, "run-2", "repair", "--reason", "r2");
  await ap(dir, "run-2", "stop", "--reason", "out of repairs");
  await startedTask(dir, "run-3", "--class", "T2");
  await ap(dir, "run-3", "start");
  await ap(dir, "run-3", "stop", "--reason", "which colour");
  const out = await statusText(dir, [], TEXT);
  // Each run is answered in the form of its recorded mode: run-1 started attended, run-3 unattended; run-2 at its limit takes no answer at all.
  has(out, "waiting for you: 3 autopilot runs (answer: jig task autopilot <id> answer --answer <text>; add --by human for a run marked unattended)");
  has(out, "  run-1 (phase alpha/1): which index: a or b");
  has(out, "  run-2 (repairs used up: its draft, or a handover): out of repairs");
  has(out, "  run-3 (unattended): which colour");
  has(await terminal(dir), "run-1 (phase alpha/1): which index: a or b");
});

test("the waiting block header has no --by human when no run is unattended, even if the clone turned unattended after the run started", async (t) => {
  const dir = await installed(t);
  await startedTask(dir, "run-1", "--class", "T2");
  await ap(dir, "run-1", "start");
  await ap(dir, "run-1", "stop", "--reason", "which index");
  // The clone turns unattended after the run started: the run keeps its mode.
  localConfig(dir, "autopilot.unattended: true");
  const out = await statusText(dir, [], TEXT);
  has(out, "waiting for you: 1 autopilot run (answer: jig task autopilot <id> answer --answer <text>)");
  has(out, "  run-1: which index");
});

test("a phase's answer form names --by human for the unattended runs only", async (t) => {
  const dir = await installed(t);
  for (const id of ["run-1", "run-2"]) {
    await startedTask(dir, id, "--class", "T2");
    if (id === "run-2") localConfig(dir, "autopilot.unattended: true");
    await ap(dir, id, "start", "--phase", "alpha/1");
    await ap(dir, id, "stop", "--reason", `question from ${id}`);
  }
  const out = await json(dir);
  has(out, "answer --answer <text>; add --by human for the unattended: run-2; the coordinator resumes them.");
  lacks(out, "<text> --by human");
  lacks(out, "--by human for the unattended: run-1");
});

// --- an answer at the human gate (adr-20261119-a-gate-takes-an-answer) -----------------------------------------------------

/** `_status_gate_task`: a started T3 task with a design that asks one question. */
async function gateTask(dir: string, id: string): Promise<void> {
  await startedTask(dir, id, "--class", "T3", "--goal", "The goal.");
  writeFile(dir, `.ai/workspace/tasks/${id}/design.md`, "# Design\n\n## Gate questions\n\n### Which card?\n- the gate card\n- the stop card\nRecommended: the first.\n");
}

const moveDesign = (dir: string, id: string, text: string): void => fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "design.md"), text);

test("the gate items carry the questions and the last answer, the changed one too", async (t) => {
  const dir = await installed(t);
  await gateTask(dir, "g-1");
  let out = await json(dir);
  has(out, '"kind":"gate-waiting"');
  has(out, '"stopped_at":null,"questions":[{"question":"Which card?","context":null,"options":["the gate card","the stop card"],"recommendation":"the first."}],"answer":null');
  // Approved and the design moves: `changed` carries the same fields.
  await ok(dir, ["task", "gate", "g-1", "approved"]);
  moveDesign(dir, "g-1", "\nmore\n");
  out = await json(dir);
  has(out, '"kind":"gate-changed"');
  has(out, '"stopped_at":null,"questions":[{"question":"Which card?"');
});

test("an answered gate has no item on the page, in the text or in the data, and asks again after a rewrite with the old answer", async (t) => {
  const dir = await installed(t);
  await gateTask(dir, "g-1");
  await ok(dir, ["task", "gate", "g-1", "answered", "--answer", "the stop card"]);
  let out = await json(dir);
  lacks(out, "gate-waiting");
  lacks(out, "gate-changed");
  const page = await draw(dir);
  has(page, "answer at the gate, waiting for the agent");
  lacks(page, "A design is waiting for your decision");
  // The agent rewrites the design: the item is back, with the old answer.
  moveDesign(dir, "g-1", "\nrewritten\n");
  out = await json(dir);
  has(out, '"kind":"gate-waiting"');
  has(out, '"answer":{"text":"the stop card","at":"');
});

test("an attended run stopped at the gate is the gate item with the time it stopped, and the decision closes it", async (t) => {
  const dir = await installed(t);
  await gateTask(dir, "g-1");
  await ap(dir, "g-1", "start");
  await ap(dir, "g-1", "stop", "--reason", "design waits at the gate");
  restamp(dir, "g-1", "2026-01-01T00:00:00Z");
  let out = await json(dir);
  lacks(out, "autopilot-stopped");
  has(out, '"kind":"gate-waiting"');
  has(out, '"detail":"stopped ');
  has(out, '"stopped_at":"2026-01-01T00:00:00Z","questions":[{"question":"Which card?"');
  // Answering at the gate answers the stop: neither card is left.
  await ok(dir, ["task", "gate", "g-1", "answered", "--answer", "the stop card"]);
  out = await json(dir);
  lacks(out, "autopilot-stopped");
  lacks(out, "gate-waiting");
  // Approving after the answer closes the gate; the run waits for a free slot.
  await ok(dir, ["task", "gate", "g-1", "approved"]);
  out = await json(dir);
  lacks(out, '"kind":"gate-');
  lacks(out, "autopilot-stopped");
});

test("an attended stop keeps its own card after the gate or a resume past it, and is the gate item in the design stage", async (t) => {
  const dir = await installed(t);
  // After the gate, the design moved, the run stopped in review: its own card.
  await gateTask(dir, "g-after");
  await ok(dir, ["task", "gate", "g-after", "approved"]);
  moveDesign(dir, "g-after", "The design moved.\n");
  await ap(dir, "g-after", "start");
  await ap(dir, "g-after", "stage", "review");
  await ap(dir, "g-after", "stop", "--reason", "review wants a change");
  // A resume past the gate: the second stop, with no new stage, is still its own card.
  await gateTask(dir, "g-past");
  await ap(dir, "g-past", "start");
  await ap(dir, "g-past", "stage", "implement");
  await ap(dir, "g-past", "stop", "--reason", "first stop");
  const resumed = await jig(dir, ["task", "autopilot", "g-past", "resume", "--answer", "x"]);
  assert.equal(resumed.code, 0, resumed.out + resumed.err);
  await ap(dir, "g-past", "stop", "--reason", "second stop, no new stage");
  // A resume in the design stage: the second stop is the gate item.
  await gateTask(dir, "g-design");
  await ap(dir, "g-design", "start");
  await ap(dir, "g-design", "stage", "design");
  await ap(dir, "g-design", "stop", "--reason", "first stop");
  const again = await jig(dir, ["task", "autopilot", "g-design", "resume", "--answer", "x"]);
  assert.equal(again.code, 0, again.out + again.err);
  await ap(dir, "g-design", "stop", "--reason", "second stop, no new stage");
  // The design stage after a change: the gate item, changed.
  await gateTask(dir, "g-change");
  await ok(dir, ["task", "gate", "g-change", "approved"]);
  moveDesign(dir, "g-change", "The design moved.\n");
  await ap(dir, "g-change", "start");
  await ap(dir, "g-change", "stage", "design");
  await ap(dir, "g-change", "stop", "--reason", "design changed");
  const out = await json(dir);
  has(out, item("autopilot-stopped", "g-after"));
  lacks(out, item("gate-changed", "g-after"));
  lacks(out, item("gate-waiting", "g-after"));
  has(out, item("autopilot-stopped", "g-past"));
  lacks(out, item("gate-waiting", "g-past"));
  has(out, item("gate-waiting", "g-design"));
  lacks(out, item("autopilot-stopped", "g-design"));
  has(out, item("gate-changed", "g-change"));
  lacks(out, item("autopilot-stopped", "g-change"));
});

test("a stop at the gate in an unattended run or a phase is unchanged, and a stopped run of a task without a gate keeps its stop item", async (t) => {
  const dir = await installed(t);
  await stopRun(dir, "run-1", "a question");
  await gateTask(dir, "u-1");
  localConfig(dir, "autopilot.unattended: true");
  await ap(dir, "u-1", "start");
  await ap(dir, "u-1", "stop", "--reason", "q");
  await gateTask(dir, "p-1");
  await ap(dir, "p-1", "start", "--phase", "alpha/1");
  await ap(dir, "p-1", "stop", "--reason", "q");
  const out = await json(dir);
  has(out, item("autopilot-stopped", "u-1"));
  lacks(out, item("gate-waiting", "u-1"));
  has(out, '"kind":"phase-stopped","subject":{"type":"phase","id":"alpha/1"},"tasks":["p-1"]');
  has(out, item("autopilot-stopped", "run-1"));
  lacks(out, item("gate-waiting", "run-1"));
});
