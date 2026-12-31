// `jig queue next`: which queued task to take next, by the rules of the next-task-advice spec (`_queue_next`,
// `_queue_next_gather`, `_queue_next_task_fact`, `_queue_next_hold_v`, `_queue_next_dep_state`, `_queue_next_decide`,
// `_queue_next_json`, `_queue_next_text` of scripts/lib/queue.sh). Read only: the queue file, the revision and every
// task's state stay as they are, and nothing asks the network.

import { takenBegin, takenBy } from "../checkout/taken.ts";
import type { Taken } from "../checkout/taken.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { baseRef } from "../git/read.ts";
import { jsonIntOrNull, jsonQuote } from "../json.ts";
import { byteCompare } from "../storage/bytes.ts";
import { DEFAULT_RUNNER, type Runner, isRunner } from "../config/registry.ts";
import { cfg } from "../storage/config.ts";
import { git as gitCmd } from "../exec.ts";
import { queueFile, readQueueFile, readQueueLines } from "../storage/queue.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { readAutopilotJournal, readHousekeepingLog, readRoadmap, readTaskMd } from "../storage/taskfiles.ts";
import { hasState, taskIdsWithState } from "../storage/tasks.ts";
import { taskBase } from "../task/current.ts";
import { routeDepth } from "../task/read.ts";
import { utcAgo, pauseRequest } from "./read.ts";
import { QUEUE_FORMAT, awkNumber } from "./apply.ts";
import { hklogIds, isGoalHeading, journalLines, specEpic, taskHasGoal } from "./facts.ts";
import { queueItems } from "./items.ts";
import type { QueueItem } from "./items.ts";
import { takenWords } from "./list.ts";

/** What a dependency's target stands at; those of `TEXT_ONLY` are the text's finer words for `unknown`. */
type DepState = "finished" | "waiting" | "open" | "not_started" | "in_progress" | "paused" | "broken" | "unknown" | "closed" | "merged";

/** The states the pinned JSON contract does not name: it says `unknown` for each. */
const TEXT_ONLY: ReadonlySet<string> = new Set<DepState>(["not_started", "in_progress", "paused"]);

/** The `tf` line: a queued task's state facts. */
interface TaskFact {
  readonly status: string;
  readonly paused: boolean;
  readonly started: boolean;
  readonly request: boolean;
  /** Why a watcher could not start or go on with it, or `-`. */
  readonly hold: string;
}

/** A stopped run a person answered, which waits for a free slot (`rs`). */
interface ResumeRun {
  readonly ref: string;
  readonly stoppedAt: string;
  readonly answeredAt: string;
}

/** The table `_queue_next_decide` reads. */
interface Table {
  readonly items: readonly QueueItem[];
  readonly facts: ReadonlyMap<string, TaskFact>;
  readonly taken: ReadonlyMap<string, Taken>;
  readonly depState: ReadonlyMap<string, string>;
  /** Another session's hold on a dependency that is in progress. */
  readonly depTaken: ReadonlyMap<string, Taken>;
  /** Answered stopped runs (`an` and `rs`). */
  readonly answered: ReadonlySet<string>;
  readonly resume: readonly ResumeRun[];
  readonly limit: number;
  /** Where the coordinator of a set runs each task: `autopilot.runner`, the default when it is unset or not a runner. */
  readonly runner: Runner;
  readonly building: number;
  /** Active tasks the queue does not know. */
  readonly notQueued: number;
  /** The live hotfix tasks. */
  readonly hotfix: readonly string[];
}

const MIN_LIMIT = 1;
const MAX_LIMIT = 16;

/** The effective `autopilot.runner`: the setting when it is one of `RUNNERS`, else the default. */
export function runnerSetting(ctx: JigCtx): Runner {
  const value = cfg(ctx, ctx.keys, "autopilot.runner");
  return isRunner(value) ? value : DEFAULT_RUNNER;
}

/** `jig_autopilot_parallel` with `|| limit=1`: autopilot.parallel when it is a whole number in 1..16, else 1. */
export function parallelLimit(ctx: JigCtx): number {
  const value = cfg(ctx, ctx.keys, "autopilot.parallel", "2");
  if (!/^[0-9]{1,2}$/.test(value)) return 1;
  const n = Number(value);
  return n >= MIN_LIMIT && n <= MAX_LIMIT ? n : 1;
}

function stateOf(ctx: JigCtx, id: string, key: string): string {
  return readStateValue(ctx, id, key) ?? "";
}

/** `jig_autopilot_building`: an agent is still building the task: its run is `on` and its knowledge is not consolidated yet. */
export function autopilotBuilding(ctx: JigCtx, id: string): boolean {
  const status = stateOf(ctx, id, "status");
  if (status !== "active" && status !== "ready") return false;
  if (stateOf(ctx, id, "autopilot") !== "on") return false;
  return stateOf(ctx, id, "knowledge_consolidated") !== "true";
}

/**
 * A hotfix is live while its task is active or ready, started, runs at depth hotfix and has not consolidated its knowledge:
 * it runs alone (adr-20261217-an-urgent-fix-runs-the-hotfix-route). A paused hotfix, or one whose run stopped for a person,
 * holds no slot, as no stopped run does (adr-20261114-a-waiting-run-holds-no-slot): the set goes on, and the answered run
 * resumes on the next free slot.
 */
export function hotfixLive(ctx: JigCtx, id: string): boolean {
  const status = stateOf(ctx, id, "status");
  if (status !== "active" && status !== "ready") return false;
  if (stateOf(ctx, id, "branch") === "") return false;
  if (stateOf(ctx, id, "paused") === "true" || stateOf(ctx, id, "autopilot") === "stopped") return false;
  if (stateOf(ctx, id, "knowledge_consolidated") === "true") return false;
  return routeDepth(ctx, id).depth === "hotfix";
}

/** `_queue_next_hold_v`: why a watcher could not start or go on with task `id` now, or `-` for nothing. */
function holdOf(ctx: JigCtx, id: string, status: string, started: boolean, merged: ReadonlySet<string>): string {
  const live = status === "active" || status === "ready";
  if (live && stateOf(ctx, id, "autopilot") === "stopped" && stateOf(ctx, id, "autopilot_answered") === "") return "stopped";
  // A run that ended with its change not merged; a later `start` or `resume` is a new run.
  if (live && stateOf(ctx, id, "autopilot") === "done") {
    const journal = readAutopilotJournal(ctx, id);
    if (journal !== undefined && !merged.has(id)) {
      let ended = "";
      for (const l of journalLines(journal)) {
        if (!l.terminated && l.event === "") continue;
        if (l.event === "start" || l.event === "resume") ended = "";
        else if (l.event === "end") ended = l.text;
      }
      if (ended.startsWith("not merged")) return "not_merged";
    }
  }
  if (status === "active" && !started) {
    if (id.startsWith("release-notes-")) return "version";
    if (stateOf(ctx, id, "notes_through") !== "") return "version";
    const md = readTaskMd(ctx, id);
    if (md !== undefined) {
      const hasHeading = md.split("\n").some(isGoalHeading);
      if (hasHeading && !taskHasGoal(md)) return "stub";
    }
  }
  return "-";
}

/** `_queue_next_task_fact`. */
function taskFact(ctx: JigCtx, id: string, queue: readonly string[], merged: ReadonlySet<string>): TaskFact {
  if (!validTaskId(id) || !hasState(ctx, id)) return { status: "gone", paused: false, started: false, request: false, hold: "-" };
  const status = stateOf(ctx, id, "status") || "unknown";
  const started = stateOf(ctx, id, "branch") !== "" && stateOf(ctx, id, "base_commit") !== "";
  return {
    status,
    paused: stateOf(ctx, id, "paused") === "true",
    started,
    request: pauseRequest(queue, id) !== undefined,
    hold: holdOf(ctx, id, status, started, merged),
  };
}

/** `_queue_next_dep_state`: what a dependency's target stands at. */
export async function depState(ctx: JigCtx, on: string, merged: ReadonlySet<string>, open: ReadonlySet<string>): Promise<string> {
  const id = on.slice(on.indexOf(":") + 1);
  if (!validTaskId(id)) return "unknown";
  if (on.startsWith("task:")) {
    if (!hasState(ctx, id)) return "broken";
    const status = stateOf(ctx, id, "status");
    switch (status) {
      case "consolidated":
        return "finished";
      // An archived task is out of the work.
      case "abandoned":
      case "archived":
        return "broken";
    }
    if (merged.has(id)) return "finished";
    // A run stopped for a person is not moving; what is waited for is the person, not the pull request.
    if (stateOf(ctx, id, "autopilot") === "stopped") return "waiting";
    if (open.has(id)) return "open";
    // Never started: there is no work for housekeeping to judge, so it is waiting to be taken up.
    const branch = stateOf(ctx, id, "branch");
    const base = stateOf(ctx, id, "base_commit");
    if (branch === "" && base === "") return "not_started";
    // A `ready` task may have landed unseen, which is housekeeping's to tell; so is a run that ended not merged.
    if (status !== "active") return "unknown";
    if (stateOf(ctx, id, "paused") === "true") return "paused";
    if (branch === "" || base === "" || holdOf(ctx, id, status, true, merged) === "not_merged") return "unknown";
    return "in_progress";
  }
  if (on.startsWith("epic:")) {
    const roadmap = readRoadmap(ctx, id);
    if (roadmap !== undefined) {
      const epic = specEpic(roadmap);
      if (epic.kind === "conflict") return "unknown";
      if (epic.kind === "epic") return epic.state;
    }
    // A spec this checkout does not have is read by the branch alone: an ancestor of the default base is finished, a
    // branch that is not is broken, no branch at all unknown.
    const ref = await baseRef(ctx, `epic/${id}`);
    const base = await baseRef(ctx, taskBase(ctx, ""));
    if (ref === "" || base === "") return "unknown";
    const r = await gitCmd(ctx, ctx.root, ["merge-base", "--is-ancestor", ref, base]);
    return r.code === 0 ? "finished" : "broken";
  }
  return "unknown";
}

/**
 * `_queue_next_gather`: the table `decide` reads, and (when `count` is set) the number of active tasks the queue does
 * not know. A queue in another format dies here.
 */
async function gather(ctx: JigCtx): Promise<Table> {
  const file = readQueueFile(ctx);
  if (file.kind === "unreadable") throw new JigError("failed", `queue: ${queueFile(ctx)} is in another format than this jig reads (${QUEUE_FORMAT}); upgrade jig`);
  const items = file.kind === "text" ? queueItems(file.text) : [];
  const queueLines = readQueueLines(ctx);
  // What housekeeping saw at its last run; `closed` is a pull request that was not merged, so the work is still open.
  const log = readHousekeepingLog(ctx);
  const merged = new Set(hklogIds(log, / remote=merged /));
  const open = new Set(hklogIds(log, / remote=(open|closed) /));
  const reader = takenBegin(ctx);
  const facts = new Map<string, TaskFact>();
  const taken = new Map<string, Taken>();
  const depStates = new Map<string, string>();
  const depTaken = new Map<string, Taken>();
  const queued = new Set<string>();
  for (const item of items) {
    queued.add(item.ref);
    if (item.ref.startsWith("task:")) {
      const id = item.ref.slice(5);
      facts.set(item.ref, taskFact(ctx, id, queueLines, merged));
      const t = validTaskId(id) ? takenBy(reader, id) : undefined;
      if (t !== undefined) taken.set(item.ref, t);
    }
    for (const w of item.waits) {
      if (depStates.has(w.on)) continue;
      const state = await depState(ctx, w.on, merged, open);
      depStates.set(w.on, state);
      const holder = state === "in_progress" ? takenBy(reader, w.on.slice("task:".length)) : undefined;
      if (holder !== undefined) depTaken.set(w.on, holder);
    }
  }
  const limit = parallelLimit(ctx);
  const runner = runnerSetting(ctx);
  // An epic's dependencies are inherited by its tasks, so the epic itself is asked about only through them; a task that
  // is not queued is only counted.
  const answered = new Set<string>();
  const resume: ResumeRun[] = [];
  let building = 0;
  let notQueued = 0;
  const hotfix: string[] = [];
  for (const id of taskIdsWithState(ctx)) {
    if (hotfixLive(ctx, id)) hotfix.push(id);
    // Every workspace: a run an agent is building holds a slot, and a stopped run a person answered waits for one.
    if (autopilotBuilding(ctx, id)) building++;
    const status = stateOf(ctx, id, "status");
    const ans = stateOf(ctx, id, "autopilot_answered");
    // A stopped run a person answered is no stop a dependent waits on for ever, whatever its status or whoever holds it.
    if (ans !== "" && (status === "ready" || status === "active") && stateOf(ctx, id, "autopilot") === "stopped") answered.add(`task:${id}`);
    if (status !== "active") continue;
    if (ans !== "" && stateOf(ctx, id, "autopilot") === "stopped" && takenBy(reader, id) === undefined) {
      let stoppedAt = "-";
      for (const l of journalLines(readAutopilotJournal(ctx, id))) if (l.terminated && l.event === "stop") stoppedAt = l.at;
      answered.add(`task:${id}`);
      resume.push({ ref: `task:${id}`, stoppedAt, answeredAt: ans });
    }
    if (stateOf(ctx, id, "paused") === "true") continue;
    if (queued.has(`task:${id}`)) continue;
    notQueued++;
  }
  return { items, facts, taken, depState: depStates, depTaken, answered, resume, limit, runner, building, notQueued, hotfix };
}

/** `awk`'s `%s` of a number: an integer as itself, anything else with six significant digits. */
function awkNumberText(n: number): string {
  return Number.isInteger(n) ? BigInt(n).toString() : String(Number(n.toPrecision(6)));
}

/** The advice (`_queue_next_decide`'s output lines, as data). */
export interface Advice {
  readonly next?: { readonly ref: string; readonly level: string; readonly position: string; readonly priority: string; readonly rank: number; readonly count: number };
  readonly reason?: "waiting" | "taken" | "in_progress" | "blocked" | "paused" | "empty";
  readonly waiting: ReadonlyArray<{ readonly holder: string; readonly on: string; readonly state: string; readonly reason: string; readonly taken?: Taken }>;
  readonly blocked: ReadonlyArray<{ readonly ref: string; readonly kind: string }>;
  readonly taken: ReadonlyArray<{ readonly ref: string; readonly taken: Taken }>;
  readonly progress: ReadonlyArray<{ readonly ref: string; readonly priority: string }>;
  readonly resume: ReadonlyArray<{ readonly ref: string; readonly priority: string; readonly stoppedAt: string; readonly answeredAt: string }>;
  readonly slots: { readonly limit: number; readonly building: number; readonly free: number };
  /** The live hotfix tasks: while there is one, no slot is free. */
  readonly hotfix: readonly string[];
  /** The effective `autopilot.runner`. */
  readonly runner: Runner;
}

interface Row {
  readonly ref: string;
  readonly level: string;
  readonly pos: number;
  readonly pri: string;
  readonly waits: QueueItem["waits"];
}

function priorityNumber(p: string): number {
  return p === "-" ? 6 : awkNumber(p);
}

/**
 * `_queue_next_decide`. With `ahead`, also what `Q_AHEAD` prints: for each queued task the advice outranks, the advised
 * task and its priority (the first line of a ref wins).
 */
function decide(
  t: Table,
  ahead?: Map<string, { readonly ref: string; readonly priority: string }>,
  skipped?: { readonly target: string; readonly out: Skipped[] },
): Advice {
  const rows: Row[] = t.items.map((i) => ({ ref: i.ref, level: i.level, pos: awkNumber(i.position), pri: i.priority, waits: i.waits }));
  // `idx[ref]`: the last item of a ref wins.
  const idx = new Map<string, Row>();
  for (const r of rows) idx.set(r.ref, r);
  const topKey = (r: Row): number => {
    if (r.level === "-") return r.pos;
    const epic = idx.get(r.level);
    return epic !== undefined ? epic.pos : 1e18;
  };
  const better = (a: Row, b: Row): boolean => {
    let x = priorityNumber(a.pri);
    let y = priorityNumber(b.pri);
    if (x !== y) return x < y;
    x = topKey(a);
    y = topKey(b);
    if (x !== y) return x < y;
    if (a.pos !== b.pos) return a.pos < b.pos;
    return byteCompare(a.ref, b.ref) < 0;
  };
  const hold = (ref: string): string => t.facts.get(ref)?.hold ?? "";
  const state = (on: string): string => t.depState.get(on) ?? "";

  const blocked: Array<{ ref: string; kind: string }> = [];
  const blockedSeen = new Set<string>();
  const addBlock = (ref: string, kind: string): void => {
    if (blockedSeen.has(ref)) return;
    blockedSeen.add(ref);
    blocked.push({ ref, kind });
  };
  const waiting: Array<{ holder: string; on: string; state: string; reason: string; taken?: Taken }> = [];
  const waitSeen = new Set<string>();
  // The unfinished dependencies of one item: one in a stopped run nobody answered, or a stub or a release that never
  // starts by itself, is a stop; any other is something that will resolve itself.
  const note = (j: Row, acc: { unfinished: boolean; other: boolean; stop: string[] }): void => {
    for (const w of j.waits) {
      if (state(w.on) === "finished") continue;
      acc.unfinished = true;
      if ((state(w.on) === "waiting" && !t.answered.has(w.on)) || hold(w.on) === "stub" || hold(w.on) === "version") acc.stop.push(w.on);
      else acc.other = true;
      const key = `${j.ref}\u0000${w.on}`;
      if (waitSeen.has(key)) continue;
      waitSeen.add(key);
      const held = t.depTaken.get(w.on);
      waiting.push({ holder: j.ref, on: w.on, state: state(w.on), reason: w.reason, ...(held !== undefined ? { taken: held } : {}) });
    }
  };

  let paused = 0;
  let taken = 0;
  let inProgress = 0;
  let waitingCount = 0;
  const takenLines: Array<{ ref: string; taken: Taken }> = [];
  const progress: Array<{ ref: string; priority: string }> = [];
  let best: Row | undefined;
  // Why the advice passed over a task, for `queueSkippedAbove`.
  const why = new Map<string, string>();
  for (const i of rows) {
    const r = i.ref;
    if (!r.startsWith("task:")) continue;
    const fact = t.facts.get(r);
    const status = fact?.status ?? "";
    // A run stopped for a person is a stop in whatever status it stopped.
    if (status === "ready" && (hold(r) === "stopped" || hold(r) === "not_merged")) {
      addBlock(r, hold(r));
      why.set(r, "held");
      continue;
    }
    if (status !== "active") continue;
    if (fact?.paused === true || fact?.request === true) {
      paused++;
      why.set(r, "paused");
      continue;
    }
    const held = t.taken.get(r);
    if (held !== undefined) {
      taken++;
      takenLines.push({ ref: r, taken: held });
      why.set(r, "taken by another session");
      continue;
    }
    // An answered stopped run waits for a free slot: it is in `resume`, not in progress.
    if (fact?.started === true && t.answered.has(r)) {
      why.set(r, "held");
      continue;
    }
    // What a watcher could not start or go on with: stopped, a stub, a release.
    if (hold(r) !== "" && hold(r) !== "-") {
      addBlock(r, hold(r));
      why.set(r, "held");
      continue;
    }
    if (fact?.started === true) {
      inProgress++;
      progress.push({ ref: r, priority: i.pri });
      why.set(r, "in progress");
      continue;
    }
    const acc = { unfinished: false, other: false, stop: [] as string[] };
    note(i, acc);
    const epic = i.level !== "-" ? idx.get(i.level) : undefined;
    if (epic !== undefined) note(epic, acc);
    if (acc.unfinished && acc.other) {
      waitingCount++;
      why.set(r, "waiting");
      continue;
    }
    // Everything it waits for is a stopped run: held by a stop, which is not a wait that resolves itself.
    if (acc.unfinished) {
      for (const s of acc.stop) addBlock(s, hold(s) === "stub" || hold(s) === "version" ? hold(s) : "stopped");
      why.set(r, "held");
      continue;
    }
    if (best === undefined || better(i, best)) best = i;
  }
  if (ahead !== undefined && best !== undefined) {
    for (const i of rows) {
      if (i.ref.startsWith("task:") && i !== best && better(best, i) && !ahead.has(i.ref)) ahead.set(i.ref, { ref: best.ref, priority: best.pri });
    }
  }

  const target = skipped !== undefined ? rows.find((r) => r.ref === skipped.target) : undefined;
  if (skipped !== undefined && target !== undefined) {
    const above = rows.filter((r) => why.has(r.ref) && r !== target && better(r, target)).sort((a, b) => (better(a, b) ? -1 : 1));
    for (const r of above) skipped.out.push({ ref: r.ref, why: why.get(r.ref) ?? "held" });
  }

  let next: Advice["next"];
  let reason: Advice["reason"];
  if (best !== undefined) {
    let rank = 0;
    let count = 0;
    for (const i of rows) {
      if (i.level !== best.level) continue;
      count++;
      if (i.pos < best.pos) rank++;
    }
    next = { ref: best.ref, level: best.level, position: awkNumberText(best.pos), priority: best.pri, rank: rank + 1, count };
  } else if (waitingCount > 0) reason = "waiting";
  else if (taken > 0) reason = "taken";
  else if (inProgress > 0) reason = "in_progress";
  else if (blocked.length > 0) reason = "blocked";
  else if (paused > 0) reason = "paused";
  else reason = "empty";

  // Answered runs, best first: priority (`-` and an unqueued run last), then the earlier stop (none last), then the ref.
  const runPriority = (r: ResumeRun): number => {
    const it = idx.get(r.ref);
    return it !== undefined ? priorityNumber(it.pri) : 6;
  };
  const runBetter = (a: ResumeRun, b: ResumeRun): number => {
    const x = runPriority(a);
    const y = runPriority(b);
    if (x !== y) return x < y ? -1 : 1;
    if (a.stoppedAt !== b.stoppedAt) {
      if (a.stoppedAt === "-") return 1;
      if (b.stoppedAt === "-") return -1;
      return a.stoppedAt < b.stoppedAt ? -1 : 1;
    }
    return byteCompare(a.ref, b.ref);
  };
  const resume = [...t.resume].sort(runBetter).map((r) => ({
    ref: r.ref,
    priority: idx.get(r.ref)?.pri ?? "-",
    stoppedAt: r.stoppedAt,
    answeredAt: r.answeredAt,
  }));
  const free = t.hotfix.length > 0 ? 0 : Math.max(t.limit - t.building, 0);
  return {
    ...(next !== undefined ? { next } : {}),
    ...(reason !== undefined ? { reason } : {}),
    waiting,
    blocked,
    taken: takenLines,
    progress,
    resume,
    slots: { limit: t.limit, building: t.building, free },
    hotfix: t.hotfix,
    runner: t.runner,
  };
}

/**
 * `jig_queue_ahead_v <id>`: the task `jig queue next` advises and its priority, when it goes before task `id` by the
 * order next uses; nothing for a task that is not queued, no queue file, or a queue this jig cannot read.
 */
export async function queueAhead(ctx: JigCtx, id: string): Promise<{ readonly ref: string; readonly priority: string } | undefined> {
  if (readQueueFile(ctx).kind !== "text") return undefined;
  const ahead = new Map<string, { readonly ref: string; readonly priority: string }>();
  decide(await gather(ctx), ahead);
  return ahead.get(`task:${id}`);
}

/** A queued task ranked above another that the advice passed over, with the short reason. */
export interface Skipped {
  readonly ref: string;
  readonly why: string;
}

/**
 * The queued tasks that rank above task `id` by the order next uses but that the advice skips (started, taken by
 * another session, paused, waiting, held), best first. These never make a start out of order: `queueAhead` names only
 * the task the advice would hand out.
 */
export async function queueSkippedAbove(ctx: JigCtx, id: string): Promise<readonly Skipped[]> {
  if (readQueueFile(ctx).kind !== "text") return [];
  const out: Skipped[] = [];
  decide(await gather(ctx), undefined, { target: `task:${id}`, out });
  return out;
}

/** `_queue_next`'s gathering and deciding: the advice and the number of active tasks the queue does not know. */
export async function queueAdvice(ctx: JigCtx): Promise<{ advice: Advice; notQueued: number }> {
  const table = await gather(ctx);
  return { advice: decide(table), notQueued: table.notQueued };
}

/** `_queue_next_json`. */
export function adviceJson(a: Advice, notQueued: number): string {
  const n = a.next;
  const next =
    n === undefined
      ? "null"
      : `{"ref":${jsonQuote(n.ref)},"kind":"task","id":${jsonQuote(n.ref.slice(5))},"level":${n.level === "-" ? "null" : jsonQuote(n.level)},"position":${jsonIntOrNull(n.position)},"priority":${jsonIntOrNull(n.priority)},"started":false}`;
  const reason = a.reason === undefined ? "null" : jsonQuote(a.reason);
  const waiting = a.waiting
    // The pinned JSON contract keeps the one value for the text's finer words.
    .map((w) => `{"ref":${jsonQuote(w.holder)},"on":${jsonQuote(w.on)},"state":${jsonQuote(TEXT_ONLY.has(w.state) ? "unknown" : w.state)},"reason":${jsonQuote(w.reason)}}`)
    .join(",");
  const taken = a.taken
    .map(({ ref, taken: t }) => {
      const checkout = t.checkout === "-" ? "null" : jsonQuote(t.checkout);
      const since = t.since === "-" ? "null" : jsonQuote(t.since);
      // The command ends at a tab: `read` hands the rest to variables nothing prints.
      const cmd = t.command.split("\t")[0] as string;
      const command = cmd === "-" ? "null" : jsonQuote(cmd);
      return `{"ref":${jsonQuote(ref)},"checkout":${checkout},"since":${since},"idle_seconds":${jsonIntOrNull(String(t.idle))},"command":${command}}`;
    })
    .join(",");
  const progress = a.progress.map((p) => `{"ref":${jsonQuote(p.ref)},"id":${jsonQuote(p.ref.slice(5))},"priority":${jsonIntOrNull(p.priority)}}`).join(",");
  const blocked = a.blocked.map((b) => `{"ref":${jsonQuote(b.ref)},"id":${jsonQuote(b.ref.slice(5))},"kind":${jsonQuote(b.kind)}}`).join(",");
  const resume = a.resume
    .map(
      (r) =>
        `{"ref":${jsonQuote(r.ref)},"id":${jsonQuote(r.ref.slice(5))},"priority":${jsonIntOrNull(r.priority)},"stopped_at":${r.stoppedAt === "-" ? "null" : jsonQuote(r.stoppedAt)},"answered_at":${r.answeredAt === "-" ? "null" : jsonQuote(r.answeredAt)}}`,
    )
    .join(",");
  const slots = `{"limit":${a.slots.limit},"building":${a.slots.building},"free":${a.slots.free}}`;
  return `{"next":${next},"reason":${reason},"waiting":[${waiting}],"taken":[${taken}],"in_progress":[${progress}],"blocked":[${blocked}],"not_queued":${notQueued},"resume":[${resume}],"slots":${slots},"runner":${jsonQuote(a.runner)},"hotfix":[${a.hotfix.map(jsonQuote).join(",")}]}\n`;
}

/** `_queue_next_text`: the advice for a person. */
export function adviceText(ctx: Pick<JigCtx, "clock">, a: Advice, notQueued: number): string {
  let out = "";
  // The verdict names the first stop; a queue held by a stub or a release only names that one instead.
  let stopOf = "";
  let otherOf = "";
  for (const b of a.blocked) {
    if (b.kind === "stopped" || b.kind === "not_merged") {
      if (stopOf === "") stopOf = b.ref.slice(5);
    } else if (otherOf === "") otherOf = `${b.ref.slice(5)}:${b.kind}`;
  }
  let blockedWhy = "";
  if (stopOf !== "") blockedWhy = `blocked by a stop of ${stopOf}`;
  else if (otherOf !== "") {
    const colon = otherOf.indexOf(":");
    const who = otherOf.slice(0, colon);
    blockedWhy = otherOf.slice(colon + 1) === "stub" ? `blocked: ${who} has no goal in its task.md yet` : `blocked: ${who} raises the version, which stays a person's`;
  }
  const advised = a.next !== undefined;
  if (a.next !== undefined) {
    const n = a.next;
    out += `next: ${n.ref} — ${n.rank} of ${n.count} on ${n.level === "-" ? "the top level" : n.level}, priority ${n.priority === "-" ? "none" : n.priority}, not started\n`;
  }
  switch (a.reason) {
    case "waiting":
      out += "next: none — every queued task waits for a dependency\n";
      break;
    case "taken":
      out += "next: none — every queued task left is taken by another session\n";
      break;
    case "blocked":
      out += `next: none — ${blockedWhy}\n`;
      break;
    case "in_progress":
      out += "next: none — every queued task left is in progress\n";
      break;
    case "paused":
      out += "next: none — every queued task is paused\n";
      break;
    case "empty":
      out += "next: none — the queue holds no task to take\n";
      break;
    case undefined:
      break;
  }
  for (const w of a.waiting) {
    const { holder: h, on } = w;
    switch (w.state) {
      case "broken":
        out += `  ${h} waits for ${on}: broken — jig queue undepend ${h} --on ${on}\n`;
        break;
      case "waiting":
        out += `  ${h} waits for ${on}: its autopilot run is stopped, waiting for an answer or a free slot — jig status\n`;
        break;
      case "not_started":
        out += `  ${h} waits for ${on}: not started — jig task start ${on.slice(on.indexOf(":") + 1)}\n`;
        break;
      case "in_progress":
        out += `  ${h} waits for ${on}: in progress${w.taken === undefined ? "" : `, ${takenWords(w.taken.checkout, w.taken.since, w.taken.idle)}`}\n`;
        break;
      case "paused":
        out += `  ${h} waits for ${on}: paused — jig task resume ${on.slice(on.indexOf(":") + 1)}\n`;
        break;
      case "unknown":
        out += on.startsWith("task:") ? `  ${h} waits for ${on}: unknown — jig housekeeping\n` : `  ${h} waits for ${on}: unknown\n`;
        break;
      default:
        if (!advised) out += `  ${h} waits for ${on}: ${w.state}\n`;
    }
  }
  for (const b of a.blocked) {
    switch (b.kind) {
      case "stopped":
        out += `  ${b.ref} is stopped: its autopilot run waits for a person — jig status\n`;
        break;
      case "not_merged":
        out += `  ${b.ref} ended not merged: its change waits for a person — jig status\n`;
        break;
      case "stub":
        out += `  ${b.ref} has no goal yet: task.md holds only the stub — jig task artifact write ${b.ref.slice(5)} task --from <file>\n`;
        break;
      default:
        out += `  ${b.ref} raises the version: a release stays a person's — start it by hand\n`;
    }
  }
  for (const { ref, taken } of a.taken) out += `  ${ref} is ${takenWords(taken.checkout, taken.since, taken.idle)}\n`;
  const words = (p: string): string => (p === "-" ? "no priority" : `P${p}`);
  if (a.progress.length > 0) out += `in progress: ${a.progress.map((p) => `${p.ref} (${words(p.priority)})`).join(", ")}\n`;
  if (a.resume.length > 0) {
    const parts = a.resume.map((r) => {
      const ago = utcAgo(ctx.clock, r.answeredAt);
      const said = ago === "" ? "answered" : ago === "just now" ? "answered just now" : `answered ${ago} ago`;
      return `${r.ref} (${words(r.priority)}, ${said})`;
    });
    out += `resume first: ${parts.join(", ")}\n`;
  }
  if (notQueued > 0) out += `not queued: ${notQueued} ${notQueued === 1 ? "task" : "tasks"} — jig queue set <id> --priority <p>\n`;
  out += `runner: ${a.runner} (autopilot.runner)\n`;
  if (a.hotfix.length > 0) out += `hotfix: ${a.hotfix.join(", ")} runs alone: finish the runs in flight, start no other task before its knowledge decision\n`;
  out += `slots: ${a.slots.free} of ${a.slots.limit} free (${a.slots.building} building)\n`;
  return out;
}
