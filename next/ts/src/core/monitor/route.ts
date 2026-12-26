// The stages of a task as the screen shows them: the route its class and depth give it, where it stands on it, how long each
// stage took, and how long a stage usually takes in this project.

import type { Ctx } from "../context.ts";
import { latest, segments, stageInProgress } from "../metrics/autopilot-journal.ts";
import type { RunEvent } from "../metrics/autopilot-journal.ts";
import { openDbReadOnly } from "../storage/sqlite.ts";
import type { Db } from "../storage/sqlite.ts";
import { isFile } from "../storage/monitor-files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { SCHEMA_VERSION, STORE_REL } from "../metrics/store.ts";
import { lowerMedian } from "../measure/stats.ts";
import { paths } from "../os/paths.ts";

export interface StageRow {
  readonly name: string;
  /** `unrecorded`: the task is past it and nothing says it was entered. */
  readonly state: "done" | "now" | "next" | "unrecorded";
  /** How long it took, or has taken so far; undefined when nothing was measured. */
  readonly seconds: number | undefined;
  /** How long the stage usually takes; undefined with too few records. */
  readonly usual: number | undefined;
  /** How many times a stage the task is past was entered; undefined for once, and for a stage it is in or has ahead. */
  readonly rounds?: number | undefined;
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
export function stageRows(route: readonly string[], events: readonly RunEvent[], now: string, usual: ReadonlyMap<string, number>, gate = ""): StageRow[] {
  const names = route.map(key);
  const current = stageInProgress(events);
  const entered: string[] = events.filter((e) => e.event === "stage").map((e) => e.text);
  // The stretch that is still going on ends now; after a stop nobody works, and the wait is no part of the stage.
  const run = latest(events);
  const spent = [...runsBefore(events), [...run, { at: now, event: "end", text: "" }]].flatMap((r) => segments(r));
  const sum = (name: string, from = ""): number | undefined => {
    const own = spent.filter((s) => same(s.stage, name) && s.from >= from);
    return own.length === 0 ? undefined : own.reduce((n, s) => n + s.seconds, 0);
  };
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
  return names.map((name, i): StageRow => {
    const label = name.replaceAll("-", " ");
    const typical = [...usual].find(([k]) => k === name)?.[1] ?? [...usual].find(([k]) => same(k, name))?.[1];
    if (i === at) return { name: label, state: "now", seconds: sum(name, since) ?? 0, usual: typical };
    if (i > position || (i === position && at < 0)) return { name: label, state: "next", seconds: undefined, usual: typical };
    const known = entered.some((e) => same(e, name)) || (name === "human-gate" && gate === "approved");
    const rounds = roundsOf(events, name);
    return { name: label, state: known ? "done" : "unrecorded", seconds: sum(name), usual: typical, ...(rounds > 1 ? { rounds } : {}) };
  });
}

/** How many times a stage was entered: marks of it that follow each other with nothing between them are one time. */
const roundsOf = (events: readonly RunEvent[], name: string): number => {
  const its = (e: RunEvent | undefined): boolean => e?.event === "stage" && same(e.text, name);
  return events.filter((e, i) => its(e) && !its(events[i - 1])).length;
};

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
