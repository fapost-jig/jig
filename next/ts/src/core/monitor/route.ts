// The stages of a task as the screen shows them: the route its class and depth give it, where it stands on it, how long each
// stage took, and how long a stage usually takes in this project.
//
// Where a stage began and ended is the journal's word. How long it took is how long somebody worked in it, where the transcripts of the
// task's people are there to say so: a night, a pause or a task set aside is no stage's time.

import type { Ctx } from "../context.ts";
import { isReviewStage, latest, segments, stageInProgress } from "../metrics/autopilot-journal.ts";
import type { RunEvent } from "../metrics/autopilot-journal.ts";
import { openDbReadOnly } from "../storage/sqlite.ts";
import type { Db } from "../storage/sqlite.ts";
import { isFile } from "../storage/monitor-files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { SCHEMA_VERSION, STORE_REL } from "../metrics/store.ts";
import { lowerMedian } from "../measure/stats.ts";
import { paths } from "../os/paths.ts";
import type { RunResult } from "./tests.ts";

export interface StageRow {
  readonly name: string;
  /** `unrecorded`: the task is past it and nothing says it was entered. */
  readonly state: "done" | "now" | "next" | "unrecorded";
  /** How long it took, or has taken so far; undefined when nothing was measured. */
  readonly seconds: number | undefined;
  /** How long the stage usually takes; undefined with too few records. */
  readonly usual: number | undefined;
  /** How many times it was entered; undefined for once, and for a stage ahead. */
  readonly rounds?: number | undefined;
  /** Of the stage the task is in, entered more than once: how long the present round has taken. */
  readonly round?: number | undefined;
  /** The review found something, and that is being mended: the review's own time stands. */
  readonly mending?: boolean;
  /** Nothing says when the stage was entered, but the document it ends with is there. */
  readonly written?: boolean;
  /** The task is in this review and no reviewer works, nor is anything mended; `silent`: one has written nothing for so many seconds; `finished`: some worked in this round. */
  readonly away?: { readonly silent?: number | undefined; readonly finished: boolean };
  /** The run of `jig verify` that is on or `waits` for its turn, or the last one of the stage `verify`: `at` is when it ended, in milliseconds. */
  readonly check?: { readonly result: "runs" | "waits" | RunResult; readonly at: number; readonly seconds: number } | undefined;
}

/** What else is known of a task, beside its journal. */
export interface StageFacts {
  /** The state's `gate`. */
  readonly gate?: string;
  /** When somebody worked on the task, in milliseconds; undefined where that is not known, and the journal's time is all there is. */
  readonly work?: readonly Span[] | undefined;
  /** Of somebody who took the task there is no transcript: where nobody is seen to work, that is not known to be so. */
  readonly partly?: boolean;
  /** For how long a `jig verify` of the whole task has run, in seconds; undefined where none is known to. */
  readonly checking?: number | undefined;
  /** A `jig verify` of the whole task waits for its turn. */
  readonly waits?: boolean;
  /** The runs of `jig verify` that ended, oldest first, but for those told which files to check. */
  readonly checked?: ReadonlyArray<Span & { readonly run: RunResult | undefined }>;
  /** When a reviewer began on the task, in milliseconds, in order: with it the mending of what the review before found is over. */
  readonly reviews?: readonly number[];
  /** When a reviewer worked on the task, oldest first; undefined where that is not known, and a review is then as any other stage. */
  readonly reviewing?: readonly Span[] | undefined;
  /** For how long the only reviewer there is has written nothing, in seconds. */
  readonly silent?: number | undefined;
  /** The stages whose document is there. */
  readonly written?: ReadonlySet<string>;
  /** The pull request is open and the knowledge decision recorded: nothing of `consolidate` is left to do. */
  readonly consolidated?: boolean;
}

export interface Span {
  readonly at: number;
  readonly end: number;
}

/** The names a stage goes by: the route says `architecture review`, a journal `architecture-review`. */
const key = (name: string): string => name.trim().replaceAll(" ", "-");
const REVIEWS: ReadonlySet<string> = new Set(["review", "architecture-review", "independent-review"]);
/** Two names of one stage. A review is called by its kind in the route, and by the plain word in some journals. */
const same = (a: string, b: string): boolean => a === b || (REVIEWS.has(a) && REVIEWS.has(b));

/**
 * The rows of a route. `route` is the names in order (task/route.ts, for the task's class and depth); `events` the journal of the
 * runs or the stage marks, whichever records this task; `now` the time in ISO form. A stage the task entered that is not on its
 * route stands after the furthest stage it had passed. A finished run or a finished task has no current stage.
 */
export function stageRows(route: readonly string[], events: readonly RunEvent[], now: string, usual: ReadonlyMap<string, number>, known: StageFacts = {}): StageRow[] {
  const names = route.map(key);
  const current = stageInProgress(events);
  const entered: string[] = events.filter((e) => e.event === "stage").map((e) => e.text);
  // The stretch that is still going on ends now; after a stop nobody works, and the wait is no part of the stage.
  const run = latest(events);
  const present = [...run, { at: now, event: "end", text: "" }];
  const spent = [...runsBefore(events).flatMap((r) => stretches(r, known)), ...stretches(present, known, true)];
  const total = (of: ReturnType<typeof stretches>, name: string): number | undefined => {
    const own = of.filter((s) => same(s.stage, name));
    return own.length === 0 ? undefined : Math.round(own.reduce((n, s) => n + s.seconds, 0));
  };
  const sum = (name: string): number | undefined => total(spent, name);
  for (const e of entered) {
    if (names.some((n) => same(n, e))) continue;
    const before = entered.slice(0, entered.indexOf(e));
    const after = names.reduce((at, n, i) => (before.some((b) => same(b, n)) ? i : at), -1);
    names.splice(after + 1, 0, e);
  }
  const at = current === undefined ? -1 : names.findIndex((n) => same(n, current));
  const reached = names.reduce((m, n, i) => (run.some((e) => e.event === "stage" && same(e.text, n)) ? i : m), -1);
  const position = at >= 0 ? at : reached + 1;
  const since = events.findLast((e) => e.event === "stage")?.at ?? "";
  const row = (name: string, i: number): StageRow => {
    const label = name.replaceAll("-", " ");
    const typical = [...usual].find(([k]) => k === name)?.[1] ?? [...usual].find(([k]) => same(k, name))?.[1];
    const over = name === "consolidate" && known.consolidated === true && (at < 0 || i === at);
    if (i === at && !over) {
      const seconds = sum(name) ?? 0;
      const begun = roundsOf(events, name, known);
      const rounds = begun.length;
      const round = total(stretches(present, known, true, begun.at(-1)), name) ?? 0;
      const its = { name: label, state: "now", usual: typical, ...(rounds > 1 ? { rounds, round } : {}) } as const;
      if (mending(events, known)) return { ...its, seconds, mending: true };
      if (!isReviewStage(name) || known.reviewing === undefined || known.reviewing.some((s) => s.end >= Date.parse(now))) return { ...its, seconds };
      return { ...its, seconds: seconds === 0 ? undefined : seconds, away: { silent: known.silent, finished: round > 0 } };
    }
    if (!over && (i > position || (i === position && at < 0))) return { name: label, state: "next", seconds: undefined, usual: typical };
    const passed = over || entered.some((e) => same(e, name)) || (name === "human-gate" && known.gate === "approved");
    if (!passed && known.written?.has(name) === true) return { name: label, state: "done", seconds: undefined, usual: typical, written: true };
    const rounds = roundsOf(events, name, known).length;
    return { name: label, state: passed ? "done" : "unrecorded", seconds: sum(name), usual: typical, ...(rounds > 1 ? { rounds } : {}) };
  };
  return names.map((name, i) => {
    const r = row(name, i);
    if (name !== "verify") return r;
    if (known.checking !== undefined) return { ...r, check: { result: "runs", at: Date.parse(now), seconds: known.checking } };
    if (known.waits === true) return { ...r, check: { result: "waits", at: Date.parse(now), seconds: 0 } };
    // One that ended before the stage was entered is not the stage's, and one ahead of it does not pass it.
    const last = r.state === "next" ? undefined : known.checked?.findLast((c) => c.run !== undefined && (r.state !== "now" || c.end >= Date.parse(since)));
    return last?.run === undefined ? r : { ...r, check: { result: last.run, at: last.end, seconds: Math.round((last.end - last.at) / 1000) } };
  });
}

/** Whether the review a task is in found something, and nobody reviews it anew yet. */
const mending = (events: readonly RunEvent[], { reviews = [] }: StageFacts): boolean => {
  const entered = events.findLastIndex((e) => e.event === "stage");
  const repair = events.slice(entered + 1).findLast((e) => e.event === "repair");
  return repair !== undefined && isReviewStage(events[entered]?.text ?? "") && !reviews.some((at) => at >= Date.parse(repair.at));
};

/**
 * The stretches of a run with the time somebody worked in each; `present`: its last event is now. What a review found is mended after
 * it: that is not the review's time. `since`: only what was worked from then on, in milliseconds.
 */
function stretches(run: readonly RunEvent[], known: StageFacts, present = false, since = 0): Array<{ readonly stage: string; readonly seconds: number }> {
  const { work, partly, reviews = [], reviewing } = known;
  return segments(run).map(({ stage, from, to, closedBy }) => {
    const until = Math.max(Date.parse(from), Date.parse(to));
    const parts: Span[] = [];
    let at = Date.parse(from);
    for (const e of isReviewStage(stage) ? run : []) {
      const repair = Date.parse(e.at);
      if (e.event !== "repair" || repair < at || repair >= until) continue;
      parts.push({ at, end: repair });
      at = Math.min(until, reviews.find((r) => r >= repair) ?? until);
    }
    parts.push({ at, end: until });
    for (const [i, p] of parts.entries()) parts[i] = { at: Math.max(p.at, since), end: Math.max(p.end, since) };
    const passed = parts.reduce((n, p) => n + p.end - p.at, 0);
    const by = (spans: readonly Span[]): number => parts.reduce((n, p) => n + overlap(spans, p.at, p.end), 0);
    // A review takes as long as its reviewers work. One that had none was somebody's own, once it is over.
    const reviewed = isReviewStage(stage) && reviewing !== undefined ? by(reviewing) : 0;
    const waits = isReviewStage(stage) && reviewing !== undefined && present && closedBy === run.length - 1 && !mending(run, known);
    if (reviewed > 0 || waits) return { stage, seconds: reviewed / 1000 };
    const worked = work === undefined ? undefined : by(work);
    return { stage, seconds: (worked === undefined || (worked === 0 && partly === true) ? passed : worked) / 1000 };
  });
}

/** How much of the time from `at` to `end` the spans cover, each moment once; they stand by when they began. */
function overlap(spans: readonly Span[], at: number, end: number): number {
  let sum = 0;
  let upTo = at;
  for (const s of spans) {
    const from = Math.max(upTo, s.at);
    const to = Math.min(end, s.end);
    if (to <= from) continue;
    sum += to - from;
    upTo = to;
  }
  return sum;
}

/** How long the spans last together, each moment once. */
export const covered = (spans: readonly Span[]): number => overlap([...spans].sort((a, b) => a.at - b.at), -Infinity, Infinity);

/** The spans without others: the time the machine slept, or a wait. */
export function without(spans: readonly Span[], others: readonly Span[]): Span[] {
  return others.reduce<readonly Span[]>((of, z) => of.flatMap((s) => (s.end <= z.at || s.at >= z.end ? [s] : [{ at: s.at, end: z.at }, { at: z.end, end: s.end }].filter((x) => x.end > x.at))), spans).slice();
}

/** Whether the event at `i` enters a stage: marks of it that follow each other with nothing between them are one time. */
const entersAnew = (events: readonly RunEvent[], name: string, e: RunEvent, i: number): boolean => {
  const its = (x: RunEvent | undefined): boolean => x?.event === "stage" && same(x.text, name);
  return its(e) && !its(events[i - 1]);
};
/**
 * When each round of a stage began, in milliseconds. What a review found is mended and reviewed anew: that round begins with its first
 * reviewer, whether or not the stage is marked once more for it.
 */
function roundsOf(events: readonly RunEvent[], name: string, { reviews = [] }: StageFacts): number[] {
  const out = new Set<number>();
  const leaves = (e: RunEvent): boolean => e.event === "start" || (e.event === "stage" && !same(e.text, name));
  /** When the first reviewer began after the last repair, before the stage was left. */
  let anew: number | undefined;
  for (const [i, e] of events.entries()) {
    if (leaves(e)) anew = undefined;
    else if (entersAnew(events, name, e, i)) out.add(anew ?? Date.parse(e.at));
    else if (e.event === "repair" && isReviewStage(name) && same(events.slice(0, i).findLast((x) => x.event === "stage")?.text ?? "", name)) {
      const left = Date.parse(events.slice(i).find(leaves)?.at ?? "");
      anew = reviews.find((at) => at >= Date.parse(e.at) && !(at >= left));
      if (anew !== undefined) out.add(anew);
    }
  }
  return [...out];
}

/** The runs before the last one, each by itself: what lies between two of them is no stage's time. */
function runsBefore(events: readonly RunEvent[]): RunEvent[][] {
  const out: RunEvent[][] = [];
  for (const e of events.slice(0, events.length - latest(events).length)) {
    if (e.event === "start" || out.length === 0) out.push([]);
    out.at(-1)?.push(e);
  }
  return out;
}

/** Fewer records than this say nothing of what is usual. */
export const USUAL_MIN = 3;

/** The median length of each stage, the time a person was waited for left out; nothing for a stage with fewer than three records. */
export function usualSeconds(rows: ReadonlyArray<{ readonly stage: string; readonly seconds: number; readonly person: number }>): Map<string, number> {
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const s = r.seconds - r.person;
    if (s > 0) by.set(r.stage, [...(by.get(r.stage) ?? []), s]);
  }
  const out = new Map<string, number>();
  for (const [stage, list] of by) {
    if (list.length >= USUAL_MIN) out.set(stage, lowerMedian(list));
  }
  return out;
}

/**
 * What is usual by the project's metrics store. The store is opened only to be read: it is neither made, nor brought up to this
 * version, nor given the lines of the journal, as the readers of core/metrics/store.ts do on their way; what it cannot tell is not known. A store of
 * a newer Jig says nothing either: what its columns mean is not known here.
 */
export function readUsual(ctx: Pick<Ctx, "root">): Map<string, number> {
  return fromStore(ctx, new Map(), (db) => {
    const rows = db.prepare("SELECT stage, seconds, extra FROM stage WHERE stage IS NOT NULL AND seconds IS NOT NULL").all() as Array<Record<string, unknown>>;
    return usualSeconds(rows.map((r) => ({ stage: String(r["stage"]), seconds: Number(r["seconds"]), person: personOf(r["extra"]) })));
  });
}

/** What the store answers, or `none`. */
export function fromStore<T>(ctx: Pick<Ctx, "root">, none: T, ask: (db: Db) => T): T {
  const file = paths.join(cloneRoot(ctx.root), STORE_REL);
  if (!isFile(file)) return none;
  let db: Db | undefined;
  try {
    db = openDbReadOnly(file);
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    return version > SCHEMA_VERSION ? none : ask(db);
  } catch {
    return none;
  } finally {
    try {
      db?.close();
    } catch {
      // Nothing to do about a handle that will not close.
    }
  }
}

function personOf(extra: unknown): number {
  try {
    const v = (JSON.parse(String(extra)) as { person_seconds?: unknown } | null)?.person_seconds;
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}
