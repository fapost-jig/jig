// `jig task autopilot <id> start|stage|repair|stop|approve|decide|pickup|answer|resume|handover|end|report` (task_autopilot and
// `_task_autopilot_*` of scripts/lib/task.sh): one task's autopilot run, its state keys and its journal.
//
// `.ai/workspace/tasks/<id>/autopilot` is the journal: TSV, one line per event, `<UTC ISO time>\t<event>\t<text>`, the
// text one line with no tab. The state keys are `autopilot: on|stopped|done`, `autopilot_repairs` (reset by `start`, and
// by an attended `resume`), `autopilot_mode: attended|unattended` (read from `autopilot.unattended` once, by `start`),
// `autopilot_phase`, `autopilot_handover` (a person took a stopped run over) and `autopilot_answered` (a person answered
// a stop that nothing resumed yet). Two journal events carry no state key: `runner` (written by `start --runner`, where
// the coordinator of a set says where the run goes: a subagent or a session) and `pickup` (what the run left undone and
// the coordinator finished itself). The repair limit, 2 per run, is enforced here: a stop no prompt can talk past.
//
// Every write is one write as bash makes it — each state key on its own, then the journal line — so the clone's
// revision is raised as many times as bash raises it. A Telegram message follows the journal line, never before it.

import { nowUtc } from "../clock.ts";
import { RUNNERS, isRunner } from "../config/registry.ts";
import type { JigCtx, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { currentBranch } from "../git/read.ts";
import { taskWorktrees, worktreeFor } from "../housekeeping/worktree.ts";
import { knowledgeChanged } from "../knowledge/changed.ts";
import { captureStage } from "../metrics/capture.ts";
import { notifyAutopilot } from "../notify/autopilot.ts";
import { journalLines } from "../queue/facts.ts";
import { parkedRead } from "../staging/parked.ts";
import { pageFlushLater } from "../status/dirty.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { warnTo } from "../storage/taskchange.ts";
import { appendTaskFile } from "../storage/tasks.ts";
import { isFile, readAutopilotJournal } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";
import type { TaskStateKey } from "../../schemas/task-state.ts";
import { honourPauseRequest, takePauseRequest } from "./pause-request.ts";
import { routeDepth, stateGet, usageError, workspaceDir } from "./read.ts";
import { autopilotGitLines } from "./route.ts";
import { hotfixBugTests, skipLines } from "./redfirst.ts";
import { autopilotBuilding, hotfixLive } from "../queue/next.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { journalStuck, noteRepair } from "./stuck.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";

const USAGE = (): JigError => usageError(taskUsage("autopilot") as string);

/** `task_dir`: the workspace of a valid id; an invalid one ends the command. */
function taskDir(ctx: JigCtx, id: string): string {
  if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
  return workspaceDir(ctx, id);
}

/** `task_dir` then `_task_guard_write <id> <cmd>`. */
async function guard(ctx: JigCtx, id: string, cmd: string): Promise<void> {
  taskDir(ctx, id);
  await workspaceRoot(ctx, id, cmd);
}

/** `_task_finding_valid_field`: one line, no tab. */
function oneLine(v: string): boolean {
  return !v.includes("\n") && !v.includes("\t");
}

/**
 * The writer of a task's state, loaded when a command first writes: it validates through the state's schema, whose
 * dependency a release copy of the framework does not carry, and `jig task`'s reads must start without it.
 */
let stateWriter: typeof import("../storage/state.ts") | undefined;

/** `_task_rewrite_state <dir> <key> <value>`: one key, one write. */
function setKey(io: Output, ctx: JigCtx, id: string, key: TaskStateKey, value: string): void {
  (stateWriter as typeof import("../storage/state.ts")).writeTaskState(ctx, id, { [key]: value }, warnTo(io.err));
}

/** `_task_state_drop_key <dir> <key>`. */
function dropKey(io: Output, ctx: JigCtx, id: string, key: TaskStateKey): void {
  (stateWriter as typeof import("../storage/state.ts")).dropTaskStateKeys(ctx, id, [key], warnTo(io.err));
}

/** `_task_autopilot_log <id> <event> <text>`: one line appended to the run's journal. */
function log(ctx: JigCtx, id: string, event: string, text: string): void {
  appendTaskFile(ctx, id, "autopilot", `${nowUtc(ctx.clock)}\t${event}\t${text}\n`);
}

/** `_task_autopilot_repairs_v`: the current run's repair count, 0 when absent or not a plain integer. */
export function repairsOf(ctx: JigCtx, id: string): number {
  const n = stateGet(ctx, id, "autopilot_repairs");
  return /^[0-9]+$/.test(n) ? Number(n) : 0;
}

/** `_task_autopilot_mode_v`: `unattended`, or `attended` for anything else. */
export function modeOf(ctx: JigCtx, id: string): "attended" | "unattended" {
  return stateGet(ctx, id, "autopilot_mode") === "unattended" ? "unattended" : "attended";
}

/** `_task_autopilot_at_limit`: started unattended and both repairs spent. */
export function atLimit(ctx: JigCtx, id: string): boolean {
  return modeOf(ctx, id) === "unattended" && repairsOf(ctx, id) >= 2;
}

/** `_task_autopilot_limit_roads`. */
function limitRoads(id: string): string {
  return `ship a draft, or, if a person takes the task on: jig task autopilot ${id} handover --by human --answer <text>`;
}

/** `_task_autopilot_valid_phase`: `<spec-id>/<n>`, one slash. */
function validPhase(v: string): boolean {
  const parts = v.split("/");
  if (parts.length !== 2) return false;
  const [spec, num] = parts as [string, string];
  return validTaskId(spec) && /^[0-9]+$/.test(num);
}

/** `_task_autopilot_depth_line`. */
function depthLine(ctx: JigCtx, id: string): string {
  const d = routeDepth(ctx, id);
  return `depth: ${d.depth} (${d.source})\n`;
}

/** `_task_parked_of_v` then `_task_autopilot_parked_refusal`: the refusal of a run on a parked task, or undefined. */
async function parkedRefusal(ctx: JigCtx, id: string, who: string): Promise<string | undefined> {
  const p = (await parkedRead(ctx, [id])).get(id);
  if (p === undefined) return undefined;
  const words = p.hint === "landing" ? `${p.reason}, landing` : p.reason;
  return `jig: error: ${who}: ${id} is parked (${words}): it waits at the staging branch; a person resumes it for a fix with jig task resume ${id}\n`;
}

/** `--reason <text>`, required, one line: the parse every reasoned action shares. */
function reasonArg(args: readonly string[], verb: string): string {
  let reason: string | undefined;
  for (let i = 0; i < args.length; ) {
    if (args[i] === "--reason") {
      if (args.length - i < 2) throw die(`task autopilot ${verb}: --reason requires a value`);
      reason = args[i + 1] as string;
      i += 2;
    } else {
      throw die(`task autopilot ${verb}: unknown argument: ${args[i] as string}`);
    }
  }
  if (reason === undefined) throw die(`task autopilot ${verb}: --reason is required`);
  if (reason === "") throw die(`task autopilot ${verb}: --reason must not be empty`);
  if (!oneLine(reason)) throw die(`task autopilot ${verb}: --reason must be a single line with no tab`);
  return reason;
}

/** `--answer <text>` and `--by human`, as answer, resume and handover take them. */
function answerArgs(args: readonly string[], verb: string): { answer: string | undefined; by: string } {
  let answer: string | undefined;
  let by = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i];
    if (a === "--answer") {
      if (args.length - i < 2) throw die(`task autopilot ${verb}: --answer requires a value`);
      answer = args[i + 1] as string;
      i += 2;
    } else if (a === "--by") {
      if (args.length - i < 2) throw die(`task autopilot ${verb}: --by requires human`);
      if (args[i + 1] !== "human") throw die(`task autopilot ${verb}: --by accepts human only`);
      by = "human";
      i += 2;
    } else {
      throw die(`task autopilot ${verb}: unknown argument: ${a as string}`);
    }
  }
  return { answer, by };
}

/** The checks of a given answer: present, not empty, one line. */
function checkAnswer(answer: string | undefined, verb: string, missing: string): string {
  if (answer === undefined) throw die(`task autopilot ${verb}: --answer is required: ${missing}`);
  if (answer === "") throw die(`task autopilot ${verb}: --answer must not be empty`);
  if (!oneLine(answer)) throw die(`task autopilot ${verb}: --answer must be a single line with no tab`);
  return answer;
}

/**
 * `_task_autopilot_resume_refusal <id> <by> [<verb>]`: why `resume --answer` (or `answer`) refuses this task by its
 * state, or "" when it would go through.
 */
export function resumeRefusal(ctx: JigCtx, id: string, by: string, verb = "resume"): string {
  if (stateGet(ctx, id, "autopilot") !== "stopped") return `task autopilot ${verb}: not stopped: ${id}`;
  if (modeOf(ctx, id) === "unattended") {
    if (by !== "human") return `task autopilot ${verb}: an unattended run needs an actual human answer and --by human; otherwise ship a draft`;
    if (atLimit(ctx, id)) return `task autopilot ${verb}: ${id} exhausted its unattended repair limit; ${limitRoads(id)}`;
  } else if (by !== "") {
    return `task autopilot ${verb}: --by human is only for an unattended run`;
  }
  return "";
}

/** `_task_autopilot_handover_refusal <id>`: why `handover` refuses this task by its state, or "". */
export function handoverRefusal(ctx: JigCtx, id: string): string {
  const run = stateGet(ctx, id, "autopilot");
  if (run === "stopped") return "";
  if (run === "on") return `task autopilot handover: ${id} is running; ask the agent to stop it first: jig task autopilot ${id} stop --reason <text>`;
  return `task autopilot handover: ${id} has no stopped autopilot run`;
}

async function start(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  let phase = "";
  let runner = "";
  for (let i = 0; i < args.length; ) {
    if (args[i] === "--phase") {
      if (args.length - i < 2) throw die("task autopilot start: --phase requires a value");
      phase = args[i + 1] as string;
      i += 2;
    } else if (args[i] === "--runner") {
      if (args.length - i < 2) throw die("task autopilot start: --runner requires a value");
      runner = args[i + 1] as string;
      if (!isRunner(runner)) throw die(`task autopilot start: --runner takes ${RUNNERS.join(" or ")}: ${runner}`);
      i += 2;
    } else {
      throw die(`task autopilot start: unknown argument: ${args[i] as string}`);
    }
  }
  if (phase !== "" && !validPhase(phase)) {
    throw die(`task autopilot start: --phase takes <spec-id>/<n>, the spec and its phase number: ${phase}`);
  }
  await guard(ctx, id, "task autopilot start");
  const parked = await parkedRefusal(ctx, id, "task autopilot start");
  if (parked !== undefined) {
    io.err(parked);
    pageFlushLater();
    return 3;
  }
  if (stateGet(ctx, id, "autopilot_handover") !== "") throw die(`task autopilot start: ${id} was handed over to a person; it finishes without autopilot`);
  const run = stateGet(ctx, id, "autopilot");
  if (run === "on") throw die(`task autopilot start: already running: ${id}`);
  if (run === "stopped") {
    if (modeOf(ctx, id) === "unattended") {
      if (atLimit(ctx, id)) throw die(`task autopilot start: ${id} exhausted its unattended repair limit; ${limitRoads(id)}`);
      throw die(`task autopilot start: ${id} is stopped; if a human answered, run: jig task autopilot ${id} resume --answer <text> --by human`);
    }
    throw die(`task autopilot start: ${id} is stopped; run: jig task autopilot ${id} resume`);
  }
  const mode = cfg(ctx, ctx.keys, "autopilot.unattended", "false") === "true" ? "unattended" : "attended";
  // A hotfix runs alone: said, never refused (the coordinator of a set reads `jig queue next`'s slots, a person may start by hand).
  const others = taskIdsWithState(ctx).filter((o) => o !== id);
  const hotfixWarn: string[] = [];
  if (routeDepth(ctx, id).depth === "hotfix") {
    const building = others.filter((o) => autopilotBuilding(ctx, o));
    if (building.length > 0) hotfixWarn.push(`hotfix: ${id} runs alone; runs in flight finish: ${building.join(", ")}`);
  } else {
    for (const o of others.filter((x) => hotfixLive(ctx, x))) {
      hotfixWarn.push(`hotfix: ${o} is live and runs alone: start no other task before its knowledge decision`);
    }
  }
  for (const w of hotfixWarn) io.err(`${w}\n`);
  setKey(io, ctx, id, "autopilot", "on");
  setKey(io, ctx, id, "autopilot_repairs", "0");
  setKey(io, ctx, id, "autopilot_mode", mode);
  if (phase !== "") {
    setKey(io, ctx, id, "autopilot_phase", phase);
    log(ctx, id, "start", `${mode} phase ${phase}`);
  } else {
    log(ctx, id, "start", mode);
  }
  if (runner !== "") log(ctx, id, "runner", runner);
  let out = mode === "unattended" ? "autopilot: on (unattended)\n" : "autopilot: on\n";
  if (phase !== "") out += `phase: ${phase}\n`;
  out += depthLine(ctx, id);
  out += await autopilotGitLines(ctx, id);
  io.out(out);
  return 0;
}

async function stage(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  if (args.length < 1) throw USAGE();
  const name = args[0] as string;
  if (args.length > 1) throw die(`task autopilot stage: unknown argument: ${args[1] as string}`);
  await guard(ctx, id, "task autopilot stage");
  if (stateGet(ctx, id, "autopilot") !== "on") throw die(`task autopilot stage: no active autopilot run: ${id}; run: jig task autopilot ${id} start`);
  if (!/^[a-z0-9-]+$/.test(name)) throw die(`task autopilot stage: invalid name: ${name} (expected [a-z0-9-]+)`);
  const parked = await parkedRefusal(ctx, id, "task autopilot stage");
  if (parked !== undefined) {
    io.err(parked);
    pageFlushLater();
    return 3;
  }
  if (stateGet(ctx, id, "paused") === "true") {
    io.err(`jig: error: task autopilot stage: ${id} is paused; resume it with jig task resume ${id} before entering a stage\n`);
    return 4;
  }
  const taken = takePauseRequest(ctx, id, "task autopilot stage");
  if (taken.kind === "refused") throw die(taken.message);
  if (taken.kind === "taken") {
    for (const line of taken.said) io.err(`${line}\n`);
    io.out(await honourPauseRequest(ctx, id, name, taken, (text) => log(ctx, id, "pause", text), io.err));
    pageFlushLater();
    return 4;
  }
  log(ctx, id, "stage", name);
  await captureStage(ctx, id, "stage", (t) => io.err(t));
  io.out(`stage: ${name}\n`);
  return 0;
}

async function repair(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const reason = reasonArg(args, "repair");
  await guard(ctx, id, "task autopilot repair");
  if (stateGet(ctx, id, "autopilot") !== "on") throw die(`task autopilot repair: no active autopilot run: ${id}; run: jig task autopilot ${id} start`);
  const count = repairsOf(ctx, id);
  // Jig's own record of the repair, and what it shows of the run going in circles (stuck.ts): advice, never a stop here.
  const circles = await noteRepair(ctx, id, reason, count + 1);
  if (count < 2) {
    setKey(io, ctx, id, "autopilot_repairs", String(count + 1));
    log(ctx, id, "repair", reason);
    let said = `repair ${count + 1}/2\n`;
    for (const w of circles) said += `stuck: ${w}\n`;
    io.out(said);
    journalStuck(ctx, id, circles);
    return 0;
  }
  // The 3rd attempt does not count: the run stops instead.
  const text = `repair limit reached (2): ${reason}${circles.length > 0 ? `; going in circles: ${circles[0] as string}` : ""}`;
  setKey(io, ctx, id, "autopilot", "stopped");
  log(ctx, id, "stop", text);
  notifyAutopilot(ctx, id, "stop", text);
  await captureStage(ctx, id, "stop", (t) => io.err(t));
  io.out("stop: repair limit reached (2)\n");
  pageFlushLater();
  return 3;
}

async function stop(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const reason = reasonArg(args, "stop");
  await guard(ctx, id, "task autopilot stop");
  if (stateGet(ctx, id, "autopilot") !== "on") throw die(`task autopilot stop: no active autopilot run: ${id}; run: jig task autopilot ${id} start`);
  setKey(io, ctx, id, "autopilot", "stopped");
  log(ctx, id, "stop", reason);
  notifyAutopilot(ctx, id, "stop", reason);
  await captureStage(ctx, id, "stop", (t) => io.err(t));
  io.out("autopilot: stopped\n");
  return 0;
}

/** `approve|decide --reason <text>`: what an unattended run did instead of stopping. */
async function unattendedEvent(ctx: JigCtx, id: string, event: "approve" | "decide", args: readonly string[], io: Output): Promise<number> {
  const reason = reasonArg(args, event);
  await guard(ctx, id, `task autopilot ${event}`);
  if (stateGet(ctx, id, "autopilot") !== "on") throw die(`task autopilot ${event}: no active autopilot run: ${id}; run: jig task autopilot ${id} start`);
  if (modeOf(ctx, id) !== "unattended") {
    throw die(`task autopilot ${event}: ${id}'s run is attended; stop and ask the human instead: jig task autopilot ${id} stop --reason <text>`);
  }
  log(ctx, id, event, reason);
  notifyAutopilot(ctx, id, event, reason);
  io.out(`${event}: ${reason}\n`);
  return 0;
}

/** `pickup --reason <text>`: the coordinator of a set finishes what a run left undone; a journal line, no state. */
async function pickup(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const reason = reasonArg(args, "pickup");
  await guard(ctx, id, "task autopilot pickup");
  const run = stateGet(ctx, id, "autopilot");
  if (run === "stopped") throw die(`task autopilot pickup: ${id} is stopped; if a person answers: jig task autopilot ${id} resume --answer <text>; if a person takes the task on: jig task autopilot ${id} handover --by human --answer <text>`);
  if (stateGet(ctx, id, "autopilot_handover") !== "") throw die(`task autopilot pickup: ${id}'s run ended when a person took it over; there is nothing to pick up`);
  if (run !== "on" && run !== "done") throw die(`task autopilot pickup: no autopilot run: ${id}; run: jig task autopilot ${id} start`);
  log(ctx, id, "pickup", reason);
  io.out(`pickup: ${reason}\n`);
  return 0;
}

async function answer(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const a = answerArgs(args, "answer");
  await guard(ctx, id, "task autopilot answer");
  if (stateGet(ctx, id, "autopilot") !== "stopped") throw die(`task autopilot answer: not stopped: ${id}`);
  const text = checkAnswer(a.answer, "answer", `the human's answer to the stop, in their words: jig task autopilot ${id} answer --answer <text>`);
  const refusal = resumeRefusal(ctx, id, a.by, "answer");
  if (refusal !== "") throw die(refusal);
  log(ctx, id, "answer", modeOf(ctx, id) === "unattended" ? `human: ${text}` : text);
  setKey(io, ctx, id, "autopilot_answered", nowUtc(ctx.clock));
  io.out(`autopilot: answered; a session with a free slot resumes it with jig task autopilot ${id} resume (jig queue next lists it under resume first)\n`);
  return 0;
}

/** `_task_autopilot_last_answer_v`: the text of the journal's last `answer` line, "" when there is none. */
function lastAnswer(ctx: JigCtx, id: string): string {
  let text = "";
  const journal = readAutopilotJournal(ctx, id);
  if (journal === undefined) return text;
  for (const line of journal.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const rest = line.slice(tab + 1);
    const f = rest.split("\t");
    if (f[0] !== "answer") continue;
    // A line with no text field keeps the text found before it, as bash's loop does.
    if (f.length > 1) text = f[1] as string;
  }
  return text;
}

async function resume(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const a = answerArgs(args, "resume");
  await guard(ctx, id, "task autopilot resume");
  if (stateGet(ctx, id, "autopilot") !== "stopped") throw die(`task autopilot resume: not stopped: ${id}`);
  let text: string;
  let recorded = false;
  if (a.answer === undefined && stateGet(ctx, id, "autopilot_answered") !== "") {
    recorded = true;
    text = lastAnswer(ctx, id);
    // The person's form wrote the answer: --by human is not asked again of an unattended run.
    const refusal = resumeRefusal(ctx, id, modeOf(ctx, id) === "unattended" ? "human" : a.by);
    if (refusal !== "") throw die(refusal);
  } else {
    text = checkAnswer(a.answer, "resume", `the human's answer to the stop, in their words: jig task autopilot ${id} resume --answer <text>`);
    const refusal = resumeRefusal(ctx, id, a.by);
    if (refusal !== "") throw die(refusal);
  }
  if (modeOf(ctx, id) === "unattended") {
    setKey(io, ctx, id, "autopilot", "on");
    log(ctx, id, "resume", recorded ? text : `human: ${text}`);
  } else {
    setKey(io, ctx, id, "autopilot", "on");
    setKey(io, ctx, id, "autopilot_repairs", "0");
    log(ctx, id, "resume", text);
  }
  dropKey(io, ctx, id, "autopilot_answered");
  io.out("autopilot: on\n");
  return 0;
}

async function handover(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  const a = answerArgs(args, "handover");
  await guard(ctx, id, "task autopilot handover");
  const refusal = handoverRefusal(ctx, id);
  if (refusal !== "") throw die(refusal);
  if (a.by !== "human") throw die("task autopilot handover: --by human is required: only a person takes a run over, never the agent that ran it");
  const text = checkAnswer(a.answer, "handover", `the person's words, what they take on and why: jig task autopilot ${id} handover --by human --answer <text>`);
  const now = nowUtc(ctx.clock);
  setKey(io, ctx, id, "autopilot", "done");
  setKey(io, ctx, id, "autopilot_handover", now);
  dropKey(io, ctx, id, "autopilot_answered");
  log(ctx, id, "handover", `human: ${text}`);
  notifyAutopilot(ctx, id, "handover", `taken over by a person: ${text}`);
  await captureStage(ctx, id, "handover", (t) => io.err(t));
  io.out("autopilot: handed over; the task goes on without autopilot\n");
  return 0;
}

async function end(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  let reason = "";
  for (let i = 0; i < args.length; ) {
    if (args[i] === "--reason") {
      if (args.length - i < 2) throw die("task autopilot end: --reason requires a value");
      reason = args[i + 1] as string;
      i += 2;
    } else {
      throw die(`task autopilot end: unknown argument: ${args[i] as string}`);
    }
  }
  if (!oneLine(reason)) throw die("task autopilot end: --reason must be a single line with no tab");
  await guard(ctx, id, "task autopilot end");
  const run = stateGet(ctx, id, "autopilot");
  if (run === "stopped") throw die(`task autopilot end: ${id} is stopped; if a person takes the task on: jig task autopilot ${id} handover --by human --answer <text>`);
  if (stateGet(ctx, id, "autopilot_handover") !== "") throw die(`task autopilot end: ${id}'s run already ended when a person took it over; there is nothing to end`);
  if (run !== "on") throw die(`task autopilot end: no active autopilot run: ${id}; run: jig task autopilot ${id} start`);
  if (modeOf(ctx, id) === "unattended" && stateGet(ctx, id, "knowledge_consolidated") !== "true") {
    throw die(`task autopilot end: ${id}'s unattended run ends after consolidation (knowledge_consolidated true); a run whose repairs ran out stays stopped and ships a draft`);
  }
  setKey(io, ctx, id, "autopilot", "done");
  log(ctx, id, "end", reason);
  notifyAutopilot(ctx, id, "end", reason);
  await captureStage(ctx, id, "end", (t) => io.err(t));
  io.out("autopilot: done\n");
  return 0;
}

/** `awk -F '\t' '$2 == <event> [&& $3 != ""] { print "- " $3 }'` over the journal, as one block or "". */
function block(journal: string, event: string, nonEmpty: boolean): string {
  const rows = journal.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  const out: string[] = [];
  for (const r of rows) {
    const f = r.split("\t");
    const third = f[2] ?? "";
    if (f[1] !== event || (nonEmpty && third === "")) continue;
    out.push(`- ${third}`);
  }
  return out.join("\n");
}

/**
 * `jig knowledge changed --base <base> --to-review`, as the report runs it where the task's branch is checked out: its
 * answer without the trailing line breaks, "" when it failed or said nothing.
 */
async function changedSources(ctx: JigCtx, where: string, base: string): Promise<string> {
  let text = "";
  try {
    const rc = await knowledgeChanged({ ...ctx, root: where }, ["--base", base, "--to-review"], {
      out: (t) => {
        text += t;
      },
      err: () => undefined,
    });
    if (rc !== 0) return "";
  } catch {
    return "";
  }
  return text.replace(/\n+$/, "");
}

async function report(ctx: JigCtx, id: string, args: readonly string[], io: Output): Promise<number> {
  if (args.length > 0) throw die(`task autopilot report: unknown argument: ${args[0] as string}`);
  const dir = taskDir(ctx, id);
  if (!isFile(paths.join(dir, "state"))) throw die(`task autopilot report: unknown task: ${id}`);
  const journal = readAutopilotJournal(ctx, id);
  if (journal === undefined) {
    io.out("no autopilot run\n");
    return 0;
  }
  let out = "";
  for (const l of journalLines(journal)) {
    if (!l.terminated) continue;
    out += l.text !== "" ? `${l.at} ${l.event}: ${l.text}\n` : `${l.at} ${l.event}\n`;
  }
  const blocks: Array<[string, string, boolean]> = [
    ["decide", "Decided without you:", false],
    ["approve", "Approved by the agent, not a human:", false],
    ["resume", "Resumed on an answer (check it was yours):", true],
    ["handover", "Taken over by a person (check it was yours):", false],
    ["pickup", "Finished by the coordinator:", false],
    ["stuck", "Going in circles, noticed by Jig:", true],
  ];
  for (const [event, title, nonEmpty] of blocks) {
    const b = block(journal, event, nonEmpty);
    if (b !== "") out += `\n${title}\n${b}\n`;
  }
  const skipped = skipLines(ctx, id);
  if (skipped.length > 0) out += `\nTests not seen red first:\n${skipped.join("\n")}\n`;
  if (routeDepth(ctx, id).depth === "hotfix") {
    const tests = await hotfixBugTests(ctx, id);
    const lines = [
      `- ${stateGet(ctx, id, "class") || "unclassified"} on the hotfix route: no plan, no review, no red first; CI is the full proof`,
      ...(tests.length > 0
        ? tests.map((t) => `- bug test: ${t.file} (${t.inChange ? "in the change" : "existing"}${t.green ? ", seen passing" : ", never seen passing"})`)
        : ["- bug test: none named"]),
    ];
    out += `\nHotfix route:\n${lines.join("\n")}\n`;
  }
  const from = stateGet(ctx, id, "class_lowered_from");
  if (from !== "") out += `\nClass lowered:\n- from ${from} to ${stateGet(ctx, id, "class")}: ${stateGet(ctx, id, "class_lowered_reason")}\n`;
  // A linked source the task edited waits for a human's review, read where the task's branch is checked out.
  const base = stateGet(ctx, id, "base_commit");
  const branch = stateGet(ctx, id, "branch");
  let where = ctx.root;
  if (base !== "" && branch !== "" && branch !== ((await currentBranch(ctx)) ?? "detached")) {
    where = worktreeFor(branch, await taskWorktrees(ctx));
  }
  if (base !== "" && where === "") {
    out += `\nChanged linked sources: not checked, ${branch} is not checked out in this clone\n`;
  } else if (base !== "") {
    const sources = await changedSources(ctx, where, base);
    if (sources !== "") out += `\n${sources}\n`;
  }
  // `_task_autopilot_facts`: nothing at all for a task with no run, whose summary then reads as bash's empty fields do.
  const run = stateGet(ctx, id, "autopilot");
  let state = run;
  const repairs = run === "" ? 0 : repairsOf(ctx, id);
  if (run === "" || stateGet(ctx, id, "autopilot_handover") !== "") state = `${state} (handed over)`;
  out += depthLine(ctx, id);
  out += `autopilot: ${state}, repairs: ${repairs}/2${modeOf(ctx, id) === "unattended" ? ", unattended" : ""}\n`;
  io.out(out);
  return 0;
}

/** The actions that write a task's state. */
const WRITERS = ["start", "stage", "repair", "stop", "answer", "resume", "handover", "end"];

/** `jig task autopilot <id> <action> ...`: the exit status; a refusal throws. */
export async function taskAutopilot(project: () => Promise<JigCtx>, args: readonly string[], io: Output): Promise<number> {
  const ctx = await project();
  if (args.length < 1) throw USAGE();
  if (WRITERS.includes(args[1] ?? "")) stateWriter ??= await import("../storage/state.ts");
  const id = args[0] as string;
  const action = args[1] ?? "";
  const rest = args.slice(2);
  switch (action) {
    case "start":
      return start(ctx, id, rest, io);
    case "stage":
      return stage(ctx, id, rest, io);
    case "repair":
      return repair(ctx, id, rest, io);
    case "stop":
      return stop(ctx, id, rest, io);
    case "approve":
    case "decide":
      return unattendedEvent(ctx, id, action, rest, io);
    case "pickup":
      return pickup(ctx, id, rest, io);
    case "answer":
      return answer(ctx, id, rest, io);
    case "resume":
      return resume(ctx, id, rest, io);
    case "handover":
      return handover(ctx, id, rest, io);
    case "end":
      return end(ctx, id, rest, io);
    case "report":
      return report(ctx, id, rest, io);
    default:
      throw USAGE();
  }
}
