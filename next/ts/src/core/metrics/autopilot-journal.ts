// A task's autopilot journal read for its timing. The journal is Jig's own record of a run (`<UTC time>\t<event>\t<text>`),
// so the time of a stage is read from it and not asked of the agent. Pure functions over its text; nothing here reads a file.

import { type Runner, isRunner } from "../config/registry.ts";
import { journalLines } from "../queue/facts.ts";

export interface RunEvent {
  readonly at: string;
  readonly event: string;
  readonly text: string;
}

export interface Segment {
  readonly stage: string;
  readonly from: string;
  readonly to: string;
  readonly seconds: number;
  /** The index (in the run's events) of the event that closed the segment. */
  readonly closedBy: number;
}

/** The events that start or end a stretch of the run; the others (repair, approve, answer…) happen inside one. */
const POINTS: ReadonlySet<string> = new Set(["start", "stage", "resume", "stop", "end", "handover"]);
/** The stretches a stage can be running in: after one of these the agent works. */
const WORKING: ReadonlySet<string> = new Set(["start", "stage", "resume"]);
/** The stages a review round is counted by. */
const REVIEWS: ReadonlySet<string> = new Set(["review", "architecture-review", "independent-review"]);

/** Whether a stage is a review: entering one starts a review round. */
export const isReviewStage = (stage: string): boolean => REVIEWS.has(stage);

export const seconds = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

/** The events of every run in the journal, from its first `start` on, a run after a run. Empty when it never started. */
export function allRuns(journal: string | undefined): RunEvent[] {
  const events = journalLines(journal)
    .filter((l) => l.terminated && Number.isFinite(Date.parse(l.at)))
    .map((l) => ({ at: l.at, event: l.event, text: l.text }));
  const start = events.findIndex((e) => e.event === "start");
  return start < 0 ? [] : events.slice(start);
}

/** The events of the journal's last run: from its last `start` to the end. Empty when it never started. */
export function lastRun(journal: string | undefined): RunEvent[] {
  return latest(allRuns(journal));
}

/** Of the events of several runs those of the last one; all of them where none names a start. */
export const latest = (events: readonly RunEvent[]): RunEvent[] => events.slice(Math.max(0, events.findLastIndex((e) => e.event === "start")));

/** The instant of the journal's first `start`: where a task's time to its pull request is counted from. Undefined when it never started. */
export function firstStart(journal: string | undefined): string | undefined {
  return journalLines(journal).find((l) => l.terminated && l.event === "start" && Number.isFinite(Date.parse(l.at)))?.at;
}

/**
 * The stretches of the run in which the agent worked on a stage. A stretch runs from one point to the next and belongs to the
 * stage entered last before it (`start` for the time before the first stage). A stretch that begins at a `stop` is a wait
 * for a person, not a stage, and a zero-length one is nothing: neither is a segment.
 */
export function segments(run: readonly RunEvent[]): Segment[] {
  const out: Segment[] = [];
  let prev: RunEvent | undefined;
  let stage = "start";
  run.forEach((e, i) => {
    if (!POINTS.has(e.event)) return;
    if (prev !== undefined && WORKING.has(prev.event)) {
      const s = seconds(prev.at, e.at);
      if (s > 0) out.push({ stage, from: prev.at, to: e.at, seconds: s, closedBy: i });
    }
    if (e.event === "stage") stage = e.text;
    prev = e;
  });
  return out;
}

/** How many review stages the run entered: the review rounds it has had so far. */
export function reviewRounds(run: readonly RunEvent[]): number {
  return run.filter((e) => e.event === "stage" && isReviewStage(e.text)).length;
}

/** The stage the run is in: the text of its last `stage` event, undefined when it entered none or an `end` or `handover` came after it. */
export function stageInProgress(run: readonly RunEvent[]): string | undefined {
  let stage: string | undefined;
  for (const e of run) {
    if (e.event === "stage") stage = e.text;
    else if (e.event === "end" || e.event === "handover") stage = undefined;
  }
  return stage;
}

export interface RunFacts {
  readonly mode: string;
  readonly started: string;
  readonly ended: string | null;
  readonly end_reason: string | null;
  readonly stops: Array<{ at: string; reason: string }>;
  readonly repairs: number;
  readonly resumes: number;
  readonly decides: number;
  readonly approves: number;
  readonly total: number | null;
  readonly waiting_person: number;
  readonly review_rounds: number;
  /** Where the coordinator of a set ran the task: the last `runner` line's text when it is one of the two, else null. */
  readonly runner: Runner | null;
  /** How many times the coordinator finished what the run left undone (`pickup` lines). */
  readonly pickups: number;
}

/** What the last run did, counted from its events. */
export function runFacts(run: readonly RunEvent[]): RunFacts | undefined {
  const start = run[0];
  if (start === undefined) return undefined;
  const count = (event: string): number => run.filter((e) => e.event === event).length;
  const over = [...run].reverse().find((e) => e.event === "end" || e.event === "handover");
  let waiting = 0;
  let stoppedAt: string | undefined;
  for (const e of run) {
    if (e.event === "stop" && stoppedAt === undefined) stoppedAt = e.at;
    else if (stoppedAt !== undefined && (e.event === "answer" || e.event === "resume" || e.event === "handover")) {
      waiting += Math.max(0, seconds(stoppedAt, e.at));
      stoppedAt = undefined;
    }
  }
  const named = [...run].reverse().find((e) => e.event === "runner")?.text;
  return {
    mode: start.text.startsWith("unattended") ? "unattended" : "attended",
    started: start.at,
    ended: over?.at ?? null,
    end_reason: over === undefined ? null : over.event === "handover" ? "handover" : over.text === "" ? null : over.text,
    stops: run.filter((e) => e.event === "stop").map((e) => ({ at: e.at, reason: e.text })),
    repairs: count("repair"),
    resumes: count("resume"),
    decides: count("decide"),
    approves: count("approve"),
    total: over === undefined ? null : seconds(start.at, over.at),
    waiting_person: waiting,
    review_rounds: reviewRounds(run),
    runner: isRunner(named) ? named : null,
    pickups: count("pickup"),
  };
}
