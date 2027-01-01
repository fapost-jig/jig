// The `jig verify` runs of a task: one `event` row of kind `verify_run` for each, and the figures `jig metrics` takes from them.
//
// Why `event`: this wave adds no migration, and the `verify_run` table holds only its keys. A row of the table would carry no more
// than the event does; the day a migration gives the table its columns, the events move into it, and `verifyOf` below and `verifyRuns`
// of core/monitor/collect.ts, the two that read them, change.
//
// Why only a checkout with one current task: a run with no task would belong to no row of `jig metrics`, and a clone that has no task
// at all (CI, a fixture) would get a store it has no use for. The cheap test comes first, so such a clone asks neither git nor SQLite.
//
// Why silent: the run is what the command is for. No `err` sink goes to the store, so a store that cannot be written changes neither
// the output nor the exit status of `jig verify`; the run is not recorded, and that is all.

import type { JigCtx } from "../context.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { currentTask } from "../task/current.ts";
import type { Counts } from "../verify/counts.ts";
import { readEvents, recordLines } from "./store.ts";

/** What the caller of `jig verify` knows of one run. */
export interface VerifyRunFacts {
  /** The words after `verify`. */
  readonly args: readonly string[];
  /** The exit status. */
  readonly code: number;
  /** Seconds since the epoch when the run began and when it returned. */
  readonly from: number;
  readonly to: number;
  /** How long the run waited before its checks, or undefined when none started. A run that skipped the queue has one too. */
  readonly waited: number | undefined;
  /** A `--files` run that named only test files; and one that did not wait for the run holding the clone. */
  readonly testFilesOnly?: boolean | undefined;
  readonly skipped?: boolean | undefined;
  /** The tests that passed and failed in it, where the test programs count for Jig (core/verify/counts.ts). */
  readonly tests?: Pick<Counts, "passed" | "failed" | "first"> | undefined;
}

/** The name of an exit status: 0 passes, 1 is red, 3 is "run it again", anything else is none of these. */
const resultOf = (code: number): string => (code === 0 ? "pass" : code === 1 ? "fail" : code === 3 ? "incomplete" : "other");

/** How the arguments narrow the run. */
function scopeOf(args: readonly string[]): string {
  if (args.includes("--files")) return "files";
  if (args.includes("--full")) return "full";
  return args.includes("--changed") || args.includes("--base") ? "changed" : "default";
}

/** Keeps a run of `jig verify` for the task checked out here. Never throws and says nothing. */
export async function recordVerifyRun(ctx: JigCtx, run: VerifyRunFacts): Promise<void> {
  try {
    // A listing and a plan run no checks.
    if (run.args.includes("--list") || run.args.includes("--explain")) return;
    if (taskIdsWithState(ctx).length === 0) return;
    const t = await currentTask(ctx);
    if (t.kind !== "one") return;
    // `source` is left out: a row with one is unique by it, and two runs in one second are two runs.
    recordLines(ctx, [
      {
        kind: "verify_run",
        fields: {
          task: t.id,
          result: resultOf(run.code),
          code: run.code,
          // The wall time of the run, the wait for the clone included.
          seconds: Math.max(0, run.to - run.from),
          seconds_waiting: run.waited ?? null,
          // Checks started: a carried green run, an inert pass or a refusal before the run never come so far.
          checked: run.waited !== undefined,
          scope: scopeOf(run.args),
          // Written on every run, so that an event without them is an older one, of which nothing is known.
          test_files_only: run.testFilesOnly === true,
          queue_skipped: run.skipped === true,
          tests_passed: run.tests?.passed ?? null,
          tests_failed: run.tests?.failed ?? null,
          // The first test that failed, and when, in seconds since the epoch.
          first_failed: run.tests?.first?.name ?? null,
          first_failed_at: run.tests?.first?.at ?? null,
        },
      },
    ]);
  } catch {
    // The measurement is not what the command is for.
  }
}

/** What the runs of one task add up to. */
export interface VerifyFigures {
  readonly runs: number;
  /** The runs that failed; an incomplete run (exit 3) is not red, it asks to be run again. */
  readonly red: number;
  readonly incomplete: number;
  readonly seconds: number;
  /** The seconds spent waiting for the clone, or null when no run knew them. */
  readonly seconds_waiting: number | null;
}

/** The figures of every task that has a run, by task id. */
export function verifyOf(ctx: Pick<JigCtx, "root" | "clock">): Map<string, VerifyFigures> {
  const by = new Map<string, VerifyFigures>();
  for (const e of readEvents(ctx, "verify_run")) {
    if (e.task === null) continue;
    const before = by.get(e.task) ?? { runs: 0, red: 0, incomplete: 0, seconds: 0, seconds_waiting: null };
    const seconds = typeof e.data["seconds"] === "number" ? e.data["seconds"] : 0;
    const waiting = typeof e.data["seconds_waiting"] === "number" ? e.data["seconds_waiting"] : null;
    by.set(e.task, {
      runs: before.runs + 1,
      red: before.red + (e.data["result"] === "fail" ? 1 : 0),
      incomplete: before.incomplete + (e.data["result"] === "incomplete" ? 1 : 0),
      seconds: before.seconds + seconds,
      seconds_waiting: waiting === null ? before.seconds_waiting : (before.seconds_waiting ?? 0) + waiting,
    });
  }
  return by;
}
