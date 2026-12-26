// A stopped autopilot run and the people around it: `jig task autopilot <id> answer|resume|handover`, who may answer an
// unattended run (a person, with `--by human`), what the repair limit shuts, a person taking a stopped run over, and what an
// unattended clone does with the gate, a lowered class and the end of a run. Moved from tests/task.t.sh and, for the
// rows that only the 0.51.2 replay held, from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261013-human-answer-resumes-stopped-unattended-run, adr-20261108-a-person-takes-over-a-stopped-run,
// adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci and adr-20261119-a-gate-takes-an-answer. The run's own
// verbs are in task-autopilot.test.ts, the gate's --json refusals in task-gate.test.ts, the agent's self-approval in
// task-unattended.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ap, design, journal, jigTask, localConfig, ok, readFile, routeTask, started, state, stateValue, taskProject, unattended } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

const T = "\t";
const said = (r: Result): string => r.out + r.err;

/** The task as `jig task list --all --json` lists it. */
async function row(dir: string): Promise<Record<string, any>> {
  const e = JSON.parse(await ok(dir, ["task", "list", "--all", "--json"])) as { data: { tasks: Record<string, any>[] } };
  return e.data.tasks[0] as Record<string, any>;
}

/** An unattended T1 run with `n` repairs spent (the third stops it at the limit with exit 3). */
async function unattendedRun(t: TestCtx, repairs: number, ...newArgs: string[]): Promise<string> {
  const dir = await routeTask(t, "--class", "T1", ...newArgs);
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  for (let i = 1; i <= repairs; i++) await ap(dir, "T-1", "repair", "--reason", `r${i}`);
  return dir;
}

/** A started T-1 whose attended run is stopped on a question (`_answer_stopped`). */
async function stoppedRun(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "which API?"]);
  return dir;
}

// --- resume needs an answer ------------------------------------------------------------------------------------------------

test("a stopped run is resumed only on an answer: none is refused, and an unattended run at its repair limit is not resumed at all", async (t) => {
  const dir = await routeTask(t, "--class", "T1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "which API?"]);
  const none = await ap(dir, "T-1", "resume");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("--answer is required"), none.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");

  const limit = await unattendedRun(t, 3);
  assert.equal(stateValue(limit, "T-1", "autopilot"), "stopped");
  const r = await ap(limit, "T-1", "resume", "--answer", "try again", "--by", "human");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("exhausted its unattended repair limit"), r.err);
  assert.equal(stateValue(limit, "T-1", "autopilot"), "stopped");
  assert.equal(stateValue(limit, "T-1", "autopilot_repairs"), "2");
});

test("an unattended run stopped by hand resumes only on a human's answer, keeps the repairs it spent, and stops again at the limit", async (t) => {
  const dir = await unattendedRun(t, 1);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "ask the owner"]);
  let r = await ap(dir, "T-1", "resume", "--answer", "use CI as evidence");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("needs an actual human answer and --by human"), r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");

  r = await ap(dir, "T-1", "resume", "--answer", "use CI as evidence", "--by", "human");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "autopilot: on\n");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "1");
  assert.ok(journal(dir).includes(`${T}resume${T}human: use CI as evidence`), journal(dir));
  r = await ap(dir, "T-1", "repair", "--reason", "r2");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "repair 2/2\n");
  r = await ap(dir, "T-1", "repair", "--reason", "r3");
  assert.equal(r.code, 3);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
});

test("after a human's answer an unattended run's gate is still the agent's to approve, and the person's own approval is refused", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  design(dir, "T-1", "# Design\n");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "owner answered in chat"]);
  let r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "human"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("resume --answer <text> --by human"), r.err);
  r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 1);
  r = await ap(dir, "T-1", "resume", "--answer", "approve the narrower scope", "--by", "human");
  assert.equal(r.code, 0, r.err);
  r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "gate_by"), "agent");
});

test("an unattended clone: a person's approval before any run stands; an unattended run is not lowered out of the gate whether it runs, stopped, or only the clone is unattended", async (t) => {
  const person = await routeTask(t, "--class", "T3");
  unattended(person);
  design(person);
  const g = await jigTask(person, ["gate", "T-1", "approved"]);
  assert.equal(g.code, 0, g.err + g.out);
  assert.equal(stateValue(person, "T-1", "gate"), "approved");

  // The run stopped: the key unset afterwards changes nothing, the run was unattended.
  const stopped = await routeTask(t, "--class", "T3");
  unattended(stopped);
  await ok(stopped, ["task", "autopilot", "T-1", "start"]);
  await ok(stopped, ["task", "autopilot", "T-1", "stop", "--reason", "stuck"]);
  fs.writeFileSync(path.join(stopped, ".ai", "config.local.yaml"), "");
  let r = await jigTask(stopped, ["set", "T-1", "class", "T1", "--reason", "small after all"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("an unattended run does not lower T-1 from T3 below T3"), r.err);

  // No run at all, only the clone says unattended.
  const clone = await routeTask(t, "--class", "T4");
  unattended(clone);
  r = await jigTask(clone, ["set", "T-1", "class", "T2", "--reason", "small after all"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("does not lower T-1 from T4 below T3"), r.err);
  assert.equal(stateValue(clone, "T-1", "class"), "T4");
});

test("an unattended run ends only after the knowledge decision, so that no fresh repairs are bought by ending and starting again", async (t) => {
  const dir = await routeTask(t, "--class", "T0");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  const r = await ap(dir, "T-1", "end");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("unattended run ends after consolidation"), r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  const end = await ap(dir, "T-1", "end");
  assert.equal(end.code, 0, said(end));
});

test("a person's depth setting does not trim the evidence a route asks for: a lean clone still wants the review", async (t) => {
  const dir = await routeTask(t, "--class", "T2");
  // A lean setting trims the plan, which leaves no record; the review is still asked for, whatever the person's depth.
  localConfig(dir, "route.depth: lean");
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("review (no review receipt"), r.err);
});

// --- a person takes a stopped run over -------------------------------------------------------------------------------------

/** The live case: an unattended T3 whose agent approved the design and spent its repairs, the design since rewritten. */
async function liveCase(t: TestCtx): Promise<string> {
  const dir = await routeTask(t, "--class", "T3");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  design(dir);
  await ok(dir, ["task", "gate", "T-1", "approved", "--by", "agent"]);
  await ok(dir, ["task", "autopilot", "T-1", "approve", "--reason", "design approved by the agent"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  const third = await ap(dir, "T-1", "repair", "--reason", "verify red");
  assert.equal(third.code, 3, third.err);
  design(dir, "T-1", "# design\n\nthe answer, revised\n");
  return dir;
}

test("at the repair limit the gate, a resume, a start and an end are refused and each names the person's road: the handover", async (t) => {
  const dir = await liveCase(t);
  const road = "ship a draft, or, if a person takes the task on: jig task autopilot T-1 handover --by human --answer <text>";
  let r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`task gate: T-1 exhausted its unattended repair limit; ${road}`), r.err);
  r = await ap(dir, "T-1", "resume", "--answer", "approved, go on", "--by", "human");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`task autopilot resume: T-1 exhausted its unattended repair limit; ${road}`), r.err);
  r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`task autopilot start: T-1 exhausted its unattended repair limit; ${road}`), r.err);
  r = await ap(dir, "T-1", "end", "--reason", "taken over");
  assert.equal(r.code, 1);
  assert.ok(
    r.err.includes("task autopilot end: T-1 is stopped; if a person takes the task on: jig task autopilot T-1 handover --by human --answer <text>"),
    r.err,
  );
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
});

test("a handover of the live case gives the gate to the person: the run is done, its mode and repairs stay, the agent's approval is refused and the person's stands", async (t) => {
  const dir = await liveCase(t);
  const h = await ap(dir, "T-1", "handover", "--by", "human", "--answer", "I approve the revised design and finish it by hand");
  assert.equal(h.code, 0, said(h));
  assert.equal(h.out, "autopilot: handed over; the task goes on without autopilot\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "done");
  assert.ok(stateValue(dir, "T-1", "autopilot_handover"), "autopilot_handover was not recorded");
  // What the run was stays: its mode and the repairs it spent.
  assert.equal(stateValue(dir, "T-1", "autopilot_mode"), "unattended");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "2");
  assert.ok(journal(dir).includes(`${T}handover${T}human: I approve the revised design and finish it by hand`), journal(dir));

  let r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("--by agent is an unattended run's self-approval"), r.err);
  r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 0, said(r));
  assert.equal(stateValue(dir, "T-1", "gate_by"), "human");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, said(r));
});

test("a handover buys no fresh run, even where the clone no longer says unattended, and stops waiting in jig status, the report and the listing", async (t) => {
  const dir = await unattendedRun(t, 3);
  const before = await ok(dir, ["status"]);
  assert.ok(before.includes("autopilot=stopped"), before);
  await ok(dir, ["task", "autopilot", "T-1", "handover", "--by", "human", "--answer", "mine now"]);

  let r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot start: T-1 was handed over to a person; it finishes without autopilot"), r.err);
  // Not even where the clone no longer says unattended.
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "");
  r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("was handed over to a person"), r.err);
  r = await ap(dir, "T-1", "repair", "--reason", "r3");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("no active autopilot run"), r.err);
  r = await ap(dir, "T-1", "resume", "--answer", "again", "--by", "human");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("not stopped"), r.err);
  r = await ap(dir, "T-1", "handover", "--by", "human", "--answer", "again");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot handover: T-1 has no stopped autopilot run"), r.err);
  r = await ap(dir, "T-1", "end", "--reason", "merged");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot end: T-1's run already ended when a person took it over; there is nothing to end"), r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "2");

  const status = await ok(dir, ["status"]);
  assert.ok(!status.includes("autopilot=stopped"), status);
  assert.ok(status.includes("autopilot=handed-over"), status);
  const report = await ok(dir, ["task", "autopilot", "T-1", "report"]);
  assert.ok(report.includes("Taken over by a person (check it was yours):\n- human: mine now"), report);
  assert.ok(report.includes("autopilot: done (handed over), repairs: 2/2, unattended"), report);
  const at = stateValue(dir, "T-1", "autopilot_handover");
  const listed = (await row(dir)).autopilot;
  assert.equal(listed.state, "done");
  assert.equal(listed.mode, "unattended");
  assert.equal(listed.repairs, 2);
  assert.equal(listed.phase, null);
  assert.equal(listed.handover_at, at);
  assert.equal(listed.answered_at, null);
});

test("a handover takes an attended stopped run, and an unattended one stopped before the limit with the repairs it spent", async (t) => {
  const attended = await routeTask(t, "--class", "T1");
  await ok(attended, ["task", "autopilot", "T-1", "start"]);
  await ok(attended, ["task", "autopilot", "T-1", "stop", "--reason", "which API?"]);
  let r = await ap(attended, "T-1", "handover", "--by", "human", "--answer", "I pick the API and write it myself");
  assert.equal(r.code, 0, said(r));
  assert.equal(stateValue(attended, "T-1", "autopilot"), "done");
  assert.ok((await ok(attended, ["task", "autopilot", "T-1", "report"])).includes("autopilot: done (handed over), repairs: 0/2"));

  const early = await unattendedRun(t, 1);
  await ok(early, ["task", "autopilot", "T-1", "stop", "--reason", "ask the owner"]);
  r = await ap(early, "T-1", "handover", "--by", "human", "--answer", "the owner takes it");
  assert.equal(r.code, 0, said(r));
  assert.equal(stateValue(early, "T-1", "autopilot_repairs"), "1");
});

test("a handover is refused for a run that is not stopped: none, one on, one ended", async (t) => {
  const dir = await routeTask(t, "--class", "T1");
  let r = await ap(dir, "T-1", "handover", "--by", "human", "--answer", "mine");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot handover: T-1 has no stopped autopilot run"), r.err);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  r = await ap(dir, "T-1", "handover", "--by", "human", "--answer", "mine");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot handover: T-1 is running; ask the agent to stop it first: jig task autopilot T-1 stop --reason <text>"), r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  r = await ap(dir, "T-1", "handover", "--by", "human", "--answer", "mine");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("has no stopped autopilot run"), r.err);
});

test("a handover needs a person and their words, in one line; the key it writes is the command's own", async (t) => {
  const dir = await routeTask(t, "--class", "T1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "stuck"]);
  for (const [args, message] of [
    [["--answer", "mine"], "task autopilot handover: --by human is required: only a person takes a run over, never the agent that ran it"],
    [["--by", "agent", "--answer", "mine"], "task autopilot handover: --by accepts human only"],
    [["--by"], "task autopilot handover: --by requires human"],
    [["--by", "human"], "task autopilot handover: --answer is required: the person's words"],
    [["--by", "human", "--answer"], "task autopilot handover: --answer requires a value"],
    [["--by", "human", "--answer", ""], "task autopilot handover: --answer must not be empty"],
    [["--by", "human", "--answer", "a\tb"], "task autopilot handover: --answer must be a single line with no tab"],
    [["--by", "human", "--answer", "mine", "--what"], "task autopilot handover: unknown argument: --what"],
  ] as const) {
    const r = await ap(dir, "T-1", "handover", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(message), `${args.join(" ")}: ${r.err}`);
  }
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  const set = await jigTask(dir, ["set", "T-1", "autopilot_handover", "now"]);
  assert.equal(set.code, 1);
  assert.ok(set.err.includes("key is not writable: autopilot_handover"), set.err);
});

// --- a person's answer is separate from resuming the run ---------------------------------------------------------------------

test("an answer is recorded without resuming: the run stays stopped, the status and the listing say answered, a second answer keeps both lines and a resume takes the latest", async (t) => {
  const dir = await stoppedRun(t);
  const r = await ap(dir, "T-1", "answer", "--answer", "use the v2 API");
  assert.equal(r.code, 0, said(r));
  assert.equal(
    r.out,
    "autopilot: answered; a session with a free slot resumes it with jig task autopilot T-1 resume (jig queue next lists it under resume first)\n",
  );
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  const at = stateValue(dir, "T-1", "autopilot_answered");
  assert.ok(at, "autopilot_answered was not recorded");
  assert.ok(journal(dir).includes(`${T}answer${T}use the v2 API`), journal(dir));
  const status = await ok(dir, ["status"]);
  assert.ok(status.includes("autopilot=answered"), status);
  assert.ok(!status.includes("autopilot=stopped"), status);
  assert.equal((await row(dir)).autopilot.answered_at, at);

  assert.equal((await ap(dir, "T-1", "answer", "--answer", "second")).code, 0);
  assert.ok(journal(dir).includes(`${T}answer${T}use the v2 API`) && journal(dir).includes(`${T}answer${T}second`), journal(dir));
  assert.equal((await ap(dir, "T-1", "resume")).code, 0);
  assert.ok(journal(dir).includes(`${T}resume${T}second`), journal(dir));
});

test("an answer is refused when the run is not stopped, and for each bad argument; nothing is recorded", async (t) => {
  const idle = taskProject(t);
  await started(idle, "T-1");
  await ok(idle, ["task", "autopilot", "T-1", "start"]);
  let r = await ap(idle, "T-1", "answer", "--answer", "x");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot answer: not stopped: T-1"), r.err);
  await ok(idle, ["task", "autopilot", "T-1", "end"]);
  r = await ap(idle, "T-1", "answer", "--answer", "x");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot answer: not stopped: T-1"), r.err);

  const dir = await stoppedRun(t);
  for (const [args, message] of [
    [[], "task autopilot answer: --answer is required"],
    [["--answer", ""], "task autopilot answer: --answer must not be empty"],
    [["--answer", "a\tb"], "task autopilot answer: --answer must be a single line with no tab"],
    [["--answer", "x", "--by", "agent"], "task autopilot answer: --by accepts human only"],
    [["--answer", "x", "--by", "human"], "task autopilot answer: --by human is only for an unattended run"],
  ] as const) {
    r = await ap(dir, "T-1", "answer", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(message), `${args.join(" ")}: ${r.err}`);
  }
  assert.ok(!state(dir, "T-1").includes("autopilot_answered"));
});

test("an unattended run is answered only by a person with --by human, whose words the journal prefixes; at the repair limit no answer is taken", async (t) => {
  const dir = await unattendedRun(t, 1);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "ask the owner"]);
  let r = await ap(dir, "T-1", "answer", "--answer", "go");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot answer: an unattended run needs an actual human answer and --by human"), r.err);
  r = await ap(dir, "T-1", "answer", "--answer", "go", "--by", "human");
  assert.equal(r.code, 0, said(r));
  assert.ok(journal(dir).includes(`${T}answer${T}human: go`), journal(dir));
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "1");

  const limit = await unattendedRun(t, 3);
  r = await ap(limit, "T-1", "answer", "--answer", "again", "--by", "human");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot answer: T-1 exhausted its unattended repair limit"), r.err);
  assert.ok(!state(limit, "T-1").includes("autopilot_answered"));
});

test("a resume takes the answer recorded before it, attended and unattended (without --by human), and the report names it for the person to check", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "which API?"]);
  await ok(dir, ["task", "autopilot", "T-1", "answer", "--answer", "use the v2 API"]);
  let r = await ap(dir, "T-1", "resume");
  assert.equal(r.code, 0, said(r));
  assert.equal(r.out, "autopilot: on\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "0");
  assert.ok(!state(dir, "T-1").includes("autopilot_answered"));
  assert.ok(journal(dir).includes(`${T}resume${T}use the v2 API`), journal(dir));
  const report = await ok(dir, ["task", "autopilot", "T-1", "report"]);
  assert.ok(report.includes("Resumed on an answer (check it was yours):") && report.includes("- use the v2 API"), report);
  assert.equal(await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]), "repair 1/2\n", "the count starts anew");

  const un = await unattendedRun(t, 1);
  await ok(un, ["task", "autopilot", "T-1", "stop", "--reason", "ask the owner"]);
  await ok(un, ["task", "autopilot", "T-1", "answer", "--answer", "use CI", "--by", "human"]);
  r = await ap(un, "T-1", "resume");
  assert.equal(r.code, 0, said(r));
  assert.equal(stateValue(un, "T-1", "autopilot_repairs"), "1");
  assert.ok(!state(un, "T-1").includes("autopilot_answered"));
  const lines = journal(un).split("\n").filter((l) => l.split(T)[1] === "resume");
  assert.deepEqual(lines.map((l) => l.split(T)[2]), ["human: use CI"]);
  assert.ok((await ok(un, ["task", "autopilot", "T-1", "report"])).includes("- human: use CI"));
});

test("an answer given with the resume clears one recorded before it; a handover clears it too; task set refuses the key", async (t) => {
  const dir = await stoppedRun(t);
  await ok(dir, ["task", "autopilot", "T-1", "answer", "--answer", "first"]);
  const set = await jigTask(dir, ["set", "T-1", "autopilot_answered", "x"]);
  assert.equal(set.code, 1);
  assert.ok(set.err.includes("key is not writable: autopilot_answered"), set.err);
  const r = await ap(dir, "T-1", "resume", "--answer", "second");
  assert.equal(r.code, 0, said(r));
  assert.ok(!state(dir, "T-1").includes("autopilot_answered"));
  assert.ok(journal(dir).includes(`${T}resume${T}second`), journal(dir));

  const un = taskProject(t);
  await started(un, "T-1");
  unattended(un);
  await ok(un, ["task", "autopilot", "T-1", "start"]);
  await ok(un, ["task", "autopilot", "T-1", "stop", "--reason", "ask"]);
  await ok(un, ["task", "autopilot", "T-1", "answer", "--answer", "hmm", "--by", "human"]);
  assert.ok(state(un, "T-1").includes("autopilot_answered: "));
  const h = await ap(un, "T-1", "handover", "--by", "human", "--answer", "I take it");
  assert.equal(h.code, 0, said(h));
  assert.ok(!state(un, "T-1").includes("autopilot_answered"));
});

test("the listing reports answered_at and offers the answer for a stopped run, with --by human where the run is unattended", async (t) => {
  const dir = await stoppedRun(t);
  let task = await row(dir);
  assert.equal(task.autopilot.handover_at, null);
  assert.equal(task.autopilot.answered_at, null);
  const answer = (x: Record<string, any>): Record<string, any> | undefined => x.actions.find((a: Record<string, any>) => a.command.startsWith("jig task autopilot T-1 answer"));
  assert.equal(answer(task)?.command, "jig task autopilot T-1 answer --answer <text>");
  assert.equal(answer(task)?.offered, true);
  await ok(dir, ["task", "autopilot", "T-1", "answer", "--answer", "go"]);
  task = await row(dir);
  assert.equal(task.autopilot.answered_at, stateValue(dir, "T-1", "autopilot_answered"));
  assert.equal(task.autopilot.handover_at, null);

  const un = taskProject(t);
  await started(un, "T-1");
  unattended(un);
  await ok(un, ["task", "autopilot", "T-1", "start"]);
  await ok(un, ["task", "autopilot", "T-1", "stop", "--reason", "ask"]);
  const a = answer(await row(un));
  assert.equal(a?.command, "jig task autopilot T-1 answer --answer <text> --by human");
  assert.equal(a?.offered, true);
});
