// The stages of a route read against the record of the stages a task entered: how two names of a stage compare, and the state
// of each stage as `jig monitor` draws it. `jig task list` reads the same facts (core/task/routejson.ts) under its own rules,
// since it lists finished tasks too. Pure functions.

import { latest, stageInProgress } from "./autopilot-journal.ts";
import type { RunEvent } from "./autopilot-journal.ts";

/** The names a stage goes by: the route says `architecture review`, a journal `architecture-review`. */
export const stageKey = (name: string): string => name.trim().replaceAll(" ", "-");
const REVIEWS: ReadonlySet<string> = new Set(["review", "architecture-review", "independent-review"]);
/** Two names of one stage. A review is called by its kind in the route, and by the plain word in some journals. */
export const sameStage = (a: string, b: string): boolean => a === b || (REVIEWS.has(a) && REVIEWS.has(b));
/** The stages the record says were entered, in order. */
export const stageEntries = (events: readonly RunEvent[]): string[] => events.filter((e) => e.event === "stage").map((e) => e.text);

export interface StageStateRow {
  /** The stage's name, hyphenated. */
  readonly name: string;
  /** `unrecorded`: the task is past it and nothing says it was entered. */
  readonly state: "done" | "now" | "next" | "unrecorded";
  /** Nothing says when the stage was entered, but the document it ends with is there. */
  readonly written?: boolean;
}

export interface StageStateFacts {
  /** The state's `gate`. */
  readonly gate?: string;
  /** The pull request is open and the knowledge decision recorded: nothing of `consolidate` is left to do. */
  readonly consolidated?: boolean;
  /** The stages whose document is there. */
  readonly written?: ReadonlySet<string>;
}

/**
 * The stages of the screen and their states. `route` is the names in order; `events` the journal of the runs or the stage marks.
 * A stage the task entered that is not on its route stands after the furthest stage it had passed. A finished run or a
 * finished task has no current stage.
 */
export function stageStates(route: readonly string[], events: readonly RunEvent[], known: StageStateFacts): StageStateRow[] {
  const names = route.map(stageKey);
  const current = stageInProgress(events);
  const entered = stageEntries(events);
  for (const e of entered) {
    if (names.some((n) => sameStage(n, e))) continue;
    const before = entered.slice(0, entered.indexOf(e));
    const after = names.reduce((at, n, i) => (before.some((b) => sameStage(b, n)) ? i : at), -1);
    names.splice(after + 1, 0, e);
  }
  const at = current === undefined ? -1 : names.findIndex((n) => sameStage(n, current));
  const run = latest(events);
  const reached = names.reduce((m, n, i) => (run.some((e) => e.event === "stage" && sameStage(e.text, n)) ? i : m), -1);
  const position = at >= 0 ? at : reached + 1;
  return names.map((name, i) => {
    const over = name === "consolidate" && known.consolidated === true && (at < 0 || i === at);
    if (i === at && !over) return { name, state: "now" };
    if (!over && (i > position || (i === position && at < 0))) return { name, state: "next" };
    const passed = over || entered.some((e) => sameStage(e, name)) || (name === "human-gate" && known.gate === "approved");
    if (!passed && known.written?.has(name) === true) return { name, state: "done", written: true };
    return { name, state: passed ? "done" : "unrecorded" };
  });
}
