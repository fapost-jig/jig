// The runs of tests of a task: the steps that ran them (follow.ts) put together with what `jig verify` recorded of itself, in the store
// when it ended and in its own record while it runs. A run is counted once, whichever of the two knows of it.

import type { JigCtx } from "../context.ts";
import { STORE_REL } from "../metrics/store.ts";
import { parse } from "../metrics/transcripts.ts";
import { paths } from "../os/paths.ts";
import { mtimeMs } from "../storage/monitor-files.ts";
import { cloneRoot } from "../storage/revision.ts";
import type { Counts, FailedTest } from "../verify/counts.ts";
import type { Step } from "./follow.ts";
import { without, covered, fromStore } from "./route.ts";
import type { Span } from "./route.ts";
import type { LastStep, Result, TestRuns } from "./snapshot.ts";
import type { RunResult } from "./tests.ts";
import { oneLine } from "./words.ts";

/** How far the times of a step and of the record of the `jig verify` it ran may lie apart, in milliseconds: a record knows seconds. */
const APART_MS = 2000;
/** How long the record of a check that is over may take to be written, in milliseconds. */
const RECORD_MS = 10_000;

/** What `jig verify` recorded of one run of a task. */
export interface VerifyRun {
  /** When it began and when it ended, in milliseconds. */
  readonly at: number;
  readonly end: number;
  readonly run: RunResult | undefined;
  readonly passed: number | undefined;
  readonly failed: number;
  /** It was told which files to check: it stands for no stage. Undefined for one that was stopped and left no word of it. */
  readonly narrow: boolean | undefined;
  /** How long it waited for the clone before it began to check, in milliseconds. */
  readonly waited: number;
  readonly first: FailedTest | undefined;
}

/** A run of the checks. */
export interface Check {
  /** `runs`; `waits` for its turn; `stopped` before it finished, a while ago: that is no work any more. */
  readonly state: "runs" | "waits" | "stopped";
  readonly who: "jig verify" | "tests/run.sh";
  readonly task: string | undefined;
  /** The name of the folder it checks. */
  readonly where: string;
  readonly seconds: number;
  readonly counts: Counts | undefined;
  /** The part of the check that goes on, `lint` or `tests`; "" where that is not known. */
  readonly part?: string;
  /** Whose run it waits for, in words: `the verify of T-1`. */
  readonly waitsFor?: string;
}

/** The runs `jig verify` recorded, by task; asked again when the store has changed. */
export class VerifyRuns {
  private readonly ctx: JigCtx;
  private readonly kept = new Map<string, { readonly stamp: string; readonly value: readonly VerifyRun[] }>();
  /** The checks that were seen to run, or to have been cut off, each with its process. */
  private seen: Array<{ readonly process: string; readonly task: string; readonly at: number; end: number; cut: boolean }> = [];

  constructor(ctx: JigCtx) {
    this.ctx = ctx;
  }

  of(id: string): readonly VerifyRun[] {
    const store = paths.join(cloneRoot(this.ctx.root), STORE_REL);
    const stamp = `${mtimeMs(store)} ${mtimeMs(`${store}-wal`)}`;
    const kept = this.kept.get(id);
    if (kept?.stamp === stamp) return kept.value;
    const number = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const names: Readonly<Record<string, RunResult>> = { pass: "passed", fail: "failed", incomplete: "not finished" };
    const value = fromStore<readonly VerifyRun[]>(this.ctx, [], (db) =>
      (db.prepare("SELECT at, data FROM event WHERE kind = 'verify_run' AND task = ? ORDER BY at").all(id) as Array<Record<string, unknown>>).flatMap((r) => {
        const data = parse(String(r["data"])) ?? {};
        // It started no checks: refused before them, nothing to check, or a green run carried over.
        if (data["checked"] === false) return [];
        const end = Date.parse(String(r["at"]));
        const name = data["first_failed"];
        const first = typeof name === "string" && name !== "" ? { name, at: number(data["first_failed_at"]) ?? end / 1000 } : undefined;
        return { at: end - (number(data["seconds"]) ?? 0) * 1000, end, run: names[String(data["result"])], passed: number(data["tests_passed"]), failed: number(data["tests_failed"]) ?? 0, narrow: data["scope"] === "files", waited: (number(data["seconds_waiting"]) ?? 0) * 1000, first };
      }),
    );
    this.kept.set(id, { stamp, value });
    return value;
  }

  /**
   * The check of a task in `process` was at work from `at` to `end`, in milliseconds: it goes on, or was `cut` off then. A later check
   * may have the same process id: it begins after the one before was last seen.
   */
  saw(process: string, task: string, at: number, end: number, cut = false): void {
    const known = this.seen.find((r) => r.process === process && at <= r.end);
    if (known === undefined) this.seen.push({ process, task, at, end, cut });
    else {
      known.end = Math.max(known.end, end);
      known.cut = cut;
    }
  }

  /**
   * The checks of a task that were seen to run and then stopped, which leave no record: those of a step in `verifies` that is over, `gone`
   * for those nobody tells the end of. Until then the record may still come. One of no step that is known is over when it was seen cut off.
   */
  stopped(id: string, now: number, verifies: readonly Step[], gone: ReadonlyMap<Step, number>): VerifyRun[] {
    return [...this.seen].flatMap((run) => {
      const { task, at, end, cut } = run;
      if (task !== id || end >= now) return [];
      const step = ranBy({ at, end }, verifies);
      const over = step?.end ?? ((step === undefined ? cut : gone.has(step)) ? now : undefined);
      // The check of a command that was cut off may go on without it, and is given a moment to write its record.
      if (over === undefined || (over < end && now - end < RECORD_MS)) return [];
      if (this.recorded(task, at, end)) {
        // Its record tells of it from now on.
        this.seen = this.seen.filter((r) => r !== run);
        return [];
      }
      return [{ at, end, run: cut || step?.run === "not finished" ? "not finished" : undefined, passed: undefined, failed: 0, narrow: undefined, waited: 0, first: undefined }];
    });
  }

  /**
   * Whether a run recorded for the task held the clone, or ran beside its holder, between these moments. Of one task only: two checks
   * of one checkout never run together, but a run of test files alone may go beside the check of another (verify.test_files_skip_wait).
   */
  private recorded(task: string, from: number, to: number): boolean {
    return fromStore(this.ctx, false, (db) =>
      (db.prepare("SELECT at, data FROM event WHERE kind = 'verify_run' AND task = ? AND at >= ?").all(task, new Date(from).toISOString().slice(0, 19)) as Array<Record<string, unknown>>).some((r) => {
        const data = parse(String(r["data"])) ?? {};
        const end = Date.parse(String(r["at"]));
        const began = end - (Number(data["seconds"]) - Number(data["seconds_waiting"] ?? 0)) * 1000;
        return data["checked"] !== false && (Math.abs(began - from) <= APART_MS || Math.min(end, to) > Math.max(began, from));
      }),
    );
  }
}

/** What there is of the runs of one task. */
export interface Ran {
  /** The steps that ran tests, of everybody who worked on it but its reviewers. */
  readonly steps: readonly Step[];
  /** Those of its reviewers: what came of them is no word on the task, for a reviewer breaks things to see a test fail, but the time went. */
  readonly reviewed: readonly Step[];
  readonly recorded: readonly VerifyRun[];
  /** Those of the steps whose end nobody told, for their agent is gone: when each was last known to be alive, in milliseconds. */
  readonly lost: ReadonlyMap<Step, number>;
  /** The steps of the task that ran `jig verify`, its reviewers' too, wherever they ran it: whose a recorded run is. */
  readonly verifies: readonly Step[];
}

/**
 * The step that ran a recorded `jig verify`: of those it began and ended in, the one that began last; undefined when none did. Of a
 * command that was cut off the run may go on by itself: then it is the step it began in.
 */
export function ranBy(r: Pick<VerifyRun, "at" | "end">, verifies: readonly Step[]): Step | undefined {
  const last = (of: readonly Step[]): Step | undefined => of.reduce<Step | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
  const began = verifies.filter((s) => r.at >= s.at - APART_MS && r.at <= (s.end ?? Infinity));
  return last(began.filter((s) => r.end <= (s.end ?? Infinity) + APART_MS)) ?? last(began);
}

/** The recorded runs that are of the task's own: of its steps, or of none that is known. One that a reviewer ran is the reviewer's. */
export const ownRuns = ({ steps, recorded, verifies }: Ran): VerifyRun[] => recorded.filter((r) => [undefined, ...steps].includes(ranBy(r, verifies)));

/**
 * Whether the check that runs is known to be one of the whole task: every `jig verify` among `steps`, those that run for the task, that
 * may have begun it checks the whole. The record of a check does not say which files it was given.
 */
export function ofWhole(check: Check, steps: readonly Step[], now: number): boolean {
  const began = (now - check.seconds) * 1000;
  const may = steps.filter((s) => s.verify !== false && s.end === undefined && s.at <= began + APART_MS);
  return check.who === "jig verify" && may.length > 0 && may.every((s) => s.whole);
}

/**
 * What came of a finished run of tests. For `jig verify` that is what it recorded itself: its output may have gone to a file, or
 * only its end been printed. More failures in the output than in the record are of tests that ran beside it.
 */
export function outcome(s: Step, { recorded, verifies }: Pick<Ran, "recorded" | "verifies">, ended = s.end !== undefined): Result {
  const said = { verdict: s.verdict, run: s.run };
  if (!s.verify || !ended) return said;
  const mine = recorded.filter((r) => ranBy(r, verifies) === s);
  // The output of the tests beside it says nothing of its own.
  if (mine.length === 0) return s.verify === "beside" && s.run === "passed" ? { ...said, run: undefined } : said;
  const how = (["failed", "not finished", "passed"] as const).find((x) => mine.some((r) => r.run === x));
  // Beside another run of tests in the same command, or one that left no record, its record says only that this one passed.
  const run = how === undefined || (how === "passed" && (s.verify === "beside" || mine.some((r) => r.run === undefined))) ? s.run : how;
  if (mine.some((r) => r.passed === undefined)) return { verdict: s.verdict, run };
  const passed = mine.reduce((n, r) => n + (r.passed ?? 0), 0);
  const failed = mine.reduce((n, r) => n + r.failed, 0);
  return { verdict: s.verdict !== undefined && s.verdict.failed > failed ? s.verdict : { passed, failed }, run };
}

/** What is known beside the runs. */
export interface Present {
  /** The check of the task that goes on. */
  readonly check: Check | undefined;
  /** Whether that one is known to be of the whole task. */
  readonly whole: boolean;
  /** Only its reviewers wait for that one: the time counts, what comes of it is no word on the task. */
  readonly theirs?: boolean;
  /** Whether a `jig verify` waits for its turn where another run holds the clone. */
  readonly waits: boolean;
  /** When the run that holds the clone now began, of whatever task, in milliseconds. */
  readonly held?: number | undefined;
  /** When a file the tests are of was last written. */
  readonly changed: number | undefined;
  readonly slept: readonly Span[];
  readonly now: number;
}

/**
 * The runs of a task as its row of tests tells them: its steps, and the runs `jig verify` recorded beside those, which a script started
 * or somebody whose steps are not known.
 */
export function testRuns(ran: Ran, { check, whole, theirs = false, waits, held, changed, slept, now }: Present): TestRuns {
  const { steps, recorded, verifies, lost } = ran;
  const until = now * 1000;
  const records = (of: Step | undefined): VerifyRun[] => recorded.filter((r) => ranBy(r, verifies) === of);
  const alone = records(undefined);
  /** When a step ended, or was last alive; undefined while it runs. */
  const endOf = (s: Step): number | undefined => s.end ?? (lost.has(s) ? Math.max(lost.get(s) ?? 0, ...records(s).map((r) => r.end)) : undefined);

  // The wait for the clone is no run of tests: of a `jig verify` counts what is known to be a check, by its record, by the check that
  // goes on, or by what it printed. Other tests in its command are known to run, and count but for the wait it tells of.
  const checked = (of: readonly VerifyRun[]): Span[] => of.map((r) => ({ at: r.at + r.waited, end: r.end }));
  const present: Span[] = check === undefined ? [] : [{ at: until - check.seconds * 1000, end: until }];
  const spansOf = (s: Step): Span[] => {
    const mine = records(s);
    const end = endOf(s);
    const all = [...without([{ at: s.at, end: end ?? until }], mine.map((r) => ({ at: r.at, end: r.at + r.waited }))), ...checked(mine)];
    if (s.verify === false || !waits) return all;
    if (mine.length > 0) return s.verify === "alone" ? checked(mine) : all;
    const others = s.verify === "beside" && !s.leads;
    if (end !== undefined) {
      // One that ended by itself and left no record ran the other tests of its command, and one that was cut off those before it.
      const known = s.wait?.over === true || others || (s.verify === "beside" && s.end !== undefined && s.run !== "not finished");
      return known ? [{ at: Math.min(end, s.at + (s.wait?.ms ?? 0)), end }] : [];
    }
    // The other tests of the command, up to where another run took the clone and its `jig verify` may have begun to wait.
    return others ? [{ at: s.at, end: held !== undefined && held > s.at ? Math.min(until, held) : until }] : [];
  };
  const lasted = (spans: readonly Span[]): number => Math.round(covered(without(spans, slept)) / 1000);

  // A `jig verify` that waits for its turn is no run yet, and one that was refused, or cut off before its turn came, was none.
  const ranTests = steps.filter((s) => s.verify === false || spansOf(s).length > 0);
  const own = theirs ? undefined : check;
  const going = ranTests.filter((s) => endOf(s) === undefined).sort((a, b) => a.at - b.at);
  // The step that waits for the check is the check: one run.
  const beside = own !== undefined && !going.some((s) => s.verify !== false);
  /** Whether a step checked the whole task: its record says it, and its command only of a check that is known to have begun and left none. */
  const checkedAll = (s: Step): boolean => {
    const mine = records(s);
    if (mine.some((r) => r.narrow === false)) return true;
    const began = mine.some((r) => r.narrow === undefined) || (mine.length === 0 && (s.verify === "alone" || (own !== undefined && whole && endOf(s) === undefined)));
    return s.whole && began;
  };
  const ended = [
    ...ranTests.flatMap((s) => {
      // How one ended that nobody told the end of is known only where it left a record.
      const mine = records(s);
      const end = s.end ?? (mine.length > 0 ? endOf(s) : undefined);
      return end === undefined ? [] : [{ at: s.at, end: Math.max(end, ...mine.map((r) => r.end)), ...outcome(s, ran, true) }];
    }),
    ...alone.map((r) => ({ at: r.at, end: r.end, verdict: r.passed === undefined ? undefined : { passed: r.passed, failed: r.failed }, run: r.run })),
  ].sort((a, b) => a.end - b.end);
  const told = (r: Result): boolean => r.verdict !== undefined || r.run !== undefined;
  const last = ended.at(-1);
  const before = last === undefined || told(last) ? undefined : ended.findLast(told);
  const row = ({ end, verdict, run }: (typeof ended)[number]): NonNullable<TestRuns["last"]> => ({ at: end, verdict, run });

  return {
    runs: ranTests.length + alone.length + (beside ? 1 : 0),
    whole: ranTests.filter(checkedAll).length + alone.filter((r) => r.narrow === false).length + (beside && whole ? 1 : 0),
    seconds: lasted([...[...steps, ...ran.reviewed].flatMap(spansOf), ...checked(alone), ...present]),
    // Of a check its own time: the command that runs it may have begun with something else.
    running: own !== undefined ? { seconds: lasted(present), verdict: own.counts } : going[0] !== undefined ? { seconds: lasted(spansOf(going[0])), verdict: undefined } : undefined,
    last: last === undefined ? undefined : row(last),
    ...(before === undefined ? {} : { before: row(before) }),
    ...(last !== undefined && changed !== undefined && changed > last.at ? { changed: changed > last.end ? ("since" as const) : ("meanwhile" as const) } : {}),
  };
}

/** A step as the list of last steps has it. Tests in the background stand twice: when they were sent there, and when they ended. */
export function lastStep(s: Step, who: LastStep["who"], of: (s: Step) => Result): LastStep[] {
  const seconds = s.end === undefined ? undefined : Math.round((s.end - s.at) / 1000);
  const step = { at: s.at, who, text: s.text, test: s.test };
  if (!s.background || !s.test) return [{ ...step, seconds, ...of(s) }];
  return [{ ...step, seconds: undefined, verdict: undefined, event: "sent" }, ...(s.end === undefined ? [] : [{ ...step, at: s.end, seconds, ...of(s), event: "ended" as const }])];
}

/** The first test that failed in a run, as a line of its own: the name is somebody's text. */
export const failure = ({ name, at }: FailedTest): LastStep => ({ at: at * 1000, who: "", text: oneLine(name), test: false, seconds: undefined, verdict: undefined, event: "failure" });
