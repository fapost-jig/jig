// A run going in circles (adr-20261216-jig-notices-a-run-going-in-circles): what Jig records of an autopilot run's
// repeated steps, the advice it gives when a step repeats, the stop on the third identical refusal, and the "last sign of
// life" a stalled run is told by.
//
// `.ai/workspace/tasks/<id>/loops` is the record: TSV, `<UTC ISO time>\t<kind>\t<signature>\t<change>\t<text>`, a line
// per event, written only while the task's autopilot run is `on`. The kinds are `refusal` (a `jig task` command that
// refused), `review-refusal` (the same from a review stage's reader, which never stops the run), `red` (a `jig verify`
// that failed) and `repair` (a `jig task autopilot repair`). The window of a run is the
// lines since the journal's last `start` or `resume`. Jig judges by these records and by git, never by what the agent
// says of itself. The deep part is small: `loopsOn`, `noteRefusal`, `noteRed`, `noteRepair`, `stuckLines` and `stalled`.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { captureStage } from "../metrics/capture.ts";
import { recordLines } from "../metrics/store.ts";
import { isReviewStage, lastRun, stageInProgress } from "../metrics/autopilot-journal.ts";
import { notifyAutopilot } from "../notify/autopilot.ts";
import { journalLines } from "../queue/facts.ts";
import { paths } from "../os/paths.ts";
import { pageFlushLater } from "../status/dirty.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { warnTo } from "../storage/taskchange.ts";
import { appendTaskFile, hasState } from "../storage/tasks.ts";
import { mtimeMs, readText } from "../storage/taskfiles.ts";
import { readDir } from "../storage/status.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { taskChangeHash } from "./receipt.ts";
import { taskHelp, taskUsage } from "./usage.ts";

/** What Jig records. */
export type LoopKind = "refusal" | "review-refusal" | "red" | "repair";

export interface LoopRow {
  readonly at: string;
  readonly kind: string;
  readonly signature: string;
  readonly change: string;
  readonly text: string;
}

/** The refusal codes that say "not yet", not "this did not work": they never count as a repeat. */
const WAITING = new Set([
  "write-busy",
  "stale-revision",
  "verify-running",
  "ship-running",
  "ci-pending",
  "forge-unavailable",
  "mergeable-unknown",
  "checkout-in-use",
  "autopilot-running",
  "autopilot-stopped",
]);

/** How long a run may show nothing before it is told apart as stalled: fixed, as the repair limit is. */
export const STALL_SECONDS = 3600;

/** One line, no tab: what a record's field can hold. */
function oneLine(s: string): string {
  return s.replace(/[\t\r\n]+/g, " ").trim();
}

/** A signature's form: digit runs to `#`, white space collapsed, at most 200 characters. */
export function normalize(s: string): string {
  return oneLine(s).replace(/[0-9]+/g, "#").replace(/\s+/g, " ").slice(0, 200);
}

/** Whether the task's run is on: the only time anything is recorded or said. */
export function loopsOn(ctx: JigCtx, id: string): boolean {
  return stateGet(ctx, id, "autopilot") === "on";
}

/** The time of the journal's last `start` or `resume` line, "" when there is none. */
function windowStart(ctx: JigCtx, id: string): string {
  let at = "";
  for (const l of journalLines(readText(paths.join(workspaceDir(ctx, id), "autopilot")))) {
    if (l.terminated && (l.event === "start" || l.event === "resume")) at = l.at;
  }
  return at;
}

/** The rows of the current run, in the order they were written. */
export function windowRows(ctx: JigCtx, id: string): LoopRow[] {
  const raw = readText(paths.join(workspaceDir(ctx, id), "loops"));
  if (raw === undefined) return [];
  const from = windowStart(ctx, id);
  const rows: LoopRow[] = [];
  for (const line of raw.split("\n")) {
    const f = line.split("\t");
    // `>=`: a row written in the second of the run's own start belongs to it (the clock has one-second steps, tests pin it).
    if (f.length < 5 || (f[0] as string) < from) continue;
    rows.push({ at: f[0] as string, kind: f[1] as string, signature: f[2] as string, change: f[3] as string, text: f.slice(4).join(" ") });
  }
  return rows;
}

function append(ctx: JigCtx, id: string, kind: LoopKind, signature: string, change: string, words: string): void {
  const f = [nowUtc(ctx.clock), kind, oneLine(signature) || "-", change || "-", oneLine(words) || "-"];
  appendTaskFile(ctx, id, "loops", `${f.join("\t")}\n`);
}

/** One journal line of the run, as the autopilot's own writes make it. */
function journal(ctx: JigCtx, id: string, event: string, words: string): void {
  appendTaskFile(ctx, id, "autopilot", `${nowUtc(ctx.clock)}\t${event}\t${oneLine(words)}\n`);
}

/** `git hash-object` of nothing: the hash of a task that has no change of its own yet. */
const NO_CHANGE = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/** The hash of the task's own change, `-` when it cannot be told or there is no change to compare. Never throws. */
async function changeOf(ctx: JigCtx, id: string): Promise<string> {
  try {
    const h = await taskChangeHash(ctx, id);
    return h === undefined || h === NO_CHANGE ? "-" : h;
  } catch {
    return "-";
  }
}

// --- refusals ---------------------------------------------------------------------------------------------------------

/**
 * The form of a command a review stage's reader runs, `finding …` or `receipt … --stage`, undefined for any other. The
 * reader is a subagent in the worker's own checkout with nothing that names it, so the command and the run's stage say
 * whose refusal it is.
 */
function reviewerForm(rest: readonly string[]): string | undefined {
  const [verb, action = ""] = rest;
  if (verb === "finding") return (taskHelp(["finding", action, "--help"]) ?? (taskUsage("finding") as string)).replace(/\n+$/, "");
  if (verb !== "receipt" || !rest.includes("--stage") || rest.includes("--fixes") || rest.includes("--evidence")) return undefined;
  return (taskUsage("receipt") as string).split("\n")[0];
}

/** Whether the run's last stage mark is a review stage. */
function inReview(ctx: JigCtx, id: string): boolean {
  return isReviewStage(stageInProgress(lastRun(readText(paths.join(workspaceDir(ctx, id), "autopilot")))) ?? "");
}

/**
 * A refusal of `jig task <verb>`: recorded, and counted among the run's identical ones. The second is advice on stderr
 * and a `stuck` journal line; the third stops the run. Waiting codes and a run that is not on leave no trace. With the
 * `form` of a reviewer's command, during a review stage, it is counted apart and never stops the run: from the second one
 * the form is printed, and one `stuck` line is journalled. Never throws.
 */
export async function noteRefusal(ctx: JigCtx, id: string, verb: string, code: string, message: string, err: (t: string) => void, form?: string): Promise<void> {
  try {
    if (WAITING.has(code) || !loopsOn(ctx, id)) return;
    const first = oneLine(message.split("\n")[0] ?? "").replace(/^jig: error: /, "");
    const signature = `task ${verb}: ${code}: ${normalize(first)}`;
    const change = await changeOf(ctx, id);
    const review = form !== undefined && inReview(ctx, id);
    const kind: LoopKind = review ? "review-refusal" : "refusal";
    append(ctx, id, kind, signature, change, first);
    const same = windowRows(ctx, id).filter((r) => r.kind === kind && r.signature === signature);
    const said = first.replace(/\.$/, "");
    if (review) {
      if (same.length < 2) return;
      if (same.length === 2) journal(ctx, id, "stuck", `a reviewer's command refused the same way again: ${said}`);
      err(
        `jig: stuck: the same refusal again: ${said}. The command's form:\n${form}\nDo what the refusal names; if it refuses once more, say so in your report instead of running it again.\n`,
      );
    } else if (same.length === 2) {
      const still = change !== "-" && (same[0] as LoopRow).change === change ? "Nothing in the task's own files changed since the first. " : "";
      const words = `the same refusal a second time: ${said}`;
      journal(ctx, id, "stuck", words);
      err(
        `jig: stuck: ${words}. ${still}Do not run it again unchanged: do what it names, or take another way; a third identical refusal stops the run.\n`,
      );
    } else if (same.length >= 3) {
      const stop = `going in circles: jig task ${verb} refused three times the same way: ${said}`;
      const writer = await import("../storage/state.ts");
      writer.writeTaskState(ctx, id, { autopilot: "stopped" }, warnTo(err));
      journal(ctx, id, "stop", stop);
      await captureStage(ctx, id, "stop", err);
      notifyAutopilot(ctx, id, "stop", stop);
      pageFlushLater();
      err(`jig: stuck: ${stop}. The autopilot run is stopped; ask the person how to go on.\n`);
    }
  } catch {
    // Recording never fails or slows the command it watches.
  }
}

/** The `jig task` verbs whose refusal an autopilot run's loop record keeps, and where the task id stands after the verb. */
const REFUSAL_WATCHED: Readonly<Record<string, number>> = { ship: 1, set: 1, gate: 1, land: 1, receipt: 1, finding: 2, artifact: 2 };
/** The verbs whose refusal is counted by code in the metrics store: the watched ones, and five that no run repeats and the loop record does not watch. */
const REFUSAL_COUNTED: Readonly<Record<string, number>> = { ...REFUSAL_WATCHED, autopilot: 1, start: 1, pause: 1, resume: 1, waive: 1 };

/**
 * A refused `jig task <verb> <id>`: counted by its code in the metrics store whatever the task is doing, and, for the verbs a run
 * repeats, kept as the run's loop record keeps it (`noteRefusal`), only while the task's run is on. Never for a question
 * (`receipt --check`, `--since-review`, `artifact read`), a malformed id or a task with no state. Never throws.
 */
export async function recordRefusal(project: (() => Promise<JigCtx>) | undefined, rest: readonly string[], code: string, message: string, err: (t: string) => void): Promise<void> {
  try {
    if (project === undefined) return;
    const verb = rest[0] ?? "";
    const at = REFUSAL_COUNTED[verb];
    if (at === undefined) return;
    if (verb === "receipt" && (rest.includes("--check") || rest.includes("--since-review"))) return;
    // `artifact read` is a question, as `receipt --check` is: a reviewer may ask for a missing document more than once.
    if (verb === "artifact" && rest[1] === "read") return;
    const id = rest[at] ?? "";
    if (!validTaskId(id)) return;
    const ctx = await project();
    if (hasState(ctx, id)) recordLines(ctx, [{ kind: "refusal", fields: { task: id, verb, code } }]);
    if (REFUSAL_WATCHED[verb] !== undefined) await noteRefusal(ctx, id, verb, code, message, err, reviewerForm(rest));
  } catch {
    // The record is a courtesy to the run and to the metrics; it never changes what the command answered.
  }
}

/** The lines of a failed `jig verify` that name what failed, as the signature of its red: sorted, `; `-joined, "" if none. */
export function redSignature(output: string): string {
  const lines = new Set<string>();
  for (const raw of output.split("\n")) {
    const m = /^([^:\s][^:]*): ([^:]+): (fail|incomplete)\b/.exec(raw);
    if (m !== null) lines.add(`${m[1]}: ${m[2]}: ${m[3]}`);
    else if (raw.startsWith("FAIL ")) lines.add(normalize(raw));
  }
  return [...lines].sort().join("; ");
}

/** A red `jig verify` of the task whose branch is checked out here: recorded as what repairs are compared against. Never throws. */
export async function noteRed(ctx: JigCtx, id: string, output: string): Promise<void> {
  try {
    if (!loopsOn(ctx, id)) return;
    const signature = redSignature(output);
    if (signature === "") return;
    append(ctx, id, "red", signature, "-", signature);
  } catch {
    // Recording never fails or slows the command it watches.
  }
}

// --- repairs ----------------------------------------------------------------------------------------------------------

/** The highest `F<n>` of a findings ledger, 0 when it has none. */
function highestFinding(ledger: string | undefined): number {
  let top = 0;
  for (const line of (ledger ?? "").split("\n")) {
    const m = /^F([0-9]+)\t/.exec(line);
    if (m !== null) top = Math.max(top, Number(m[1]));
  }
  return top;
}

interface Blocking {
  readonly n: number;
  readonly file: string;
}

/** The P0 and P1 findings of a ledger with their numbers and the file of their `where`. */
function blocking(ledger: string | undefined): Blocking[] {
  const out: Blocking[] = [];
  for (const line of (ledger ?? "").split("\n")) {
    const f = line.split("\t");
    const m = /^F([0-9]+)$/.exec(f[0] ?? "");
    if (m === null || (f[1] !== "P0" && f[1] !== "P1")) continue;
    const file = (f[3] ?? "").split(":")[0] as string;
    if (file !== "" && file !== "-") out.push({ n: Number(m[1]), file });
  }
  return out;
}

/** The mark a repair row carries: the highest `F<n>` at that moment, 0 when `-`. */
const markOf = (r: LoopRow): number => (/^F[0-9]+$/.test(r.signature) ? Number(r.signature.slice(1)) : 0);

/**
 * The words of the signals a repair shows, the current repair being the last `repair` row of `rows`. Nothing for the
 * first repair of a run. In the order: the same edit, the same failing check, the same place in review.
 */
export function repairSignals(rows: readonly LoopRow[], ledger: string | undefined, offset = 0): string[] {
  const reps = rows.map((r, i) => ({ r, i })).filter((x) => x.r.kind === "repair");
  const k = reps.length;
  if (k < 2) return [];
  const cur = reps[k - 1] as { r: LoopRow; i: number };
  const prev = reps[k - 2] as { r: LoopRow; i: number };
  const words: string[] = [];
  // The same edit.
  if (cur.r.change !== "-") {
    if (cur.r.change === prev.r.change) {
      words.push(`Nothing in the task's own files changed since repair ${k - 1 + offset}: the last fix was undone or never written.`);
    } else {
      for (let j = k - 3; j >= 0; j--) {
        if ((reps[j] as { r: LoopRow }).r.change === cur.r.change) {
          words.push(`The task's files are back to what they were at repair ${j + 1 + offset}: an edit is going back and forth.`);
          break;
        }
      }
    }
  }
  // The same failing check: a fresh red since the previous repair that reads like the one before it.
  const lastRed = (before: number): { r: LoopRow; i: number } | undefined => {
    for (let i = before - 1; i >= 0; i--) if ((rows[i] as LoopRow).kind === "red") return { r: rows[i] as LoopRow, i };
    return undefined;
  };
  const nowRed = lastRed(cur.i);
  const thenRed = lastRed(prev.i);
  if (nowRed !== undefined && thenRed !== undefined && nowRed.i > prev.i && nowRed.r.signature !== "" && nowRed.r.signature === thenRed.r.signature) {
    words.push(
      `${nowRed.r.signature} is red again after repair ${k - 1 + offset}. If the failing test is outside your change and asserts what your change altered on purpose, update that expectation in this repair; otherwise the fix missed the cause — read the failure again from its first line.`,
    );
  }
  // The same place in review: a P0/P1 of this round in a file that had one in an earlier round.
  const from = markOf(prev.r);
  const to = markOf(cur.r);
  if (to > from) {
    const all = blocking(ledger);
    const now = all.filter((b) => b.n > from && b.n <= to);
    for (const b of now) {
      const old = all.filter((o) => o.n <= from && o.file === b.file).sort((x, y) => y.n - x.n)[0];
      if (old !== undefined) {
        words.push(`Review found a blocking problem in ${b.file} again (F${old.n}, now F${b.n}). Read both findings together before changing it: the earlier fix may be the cause.`);
        break;
      }
    }
  }
  return words;
}

/**
 * A repair of the run: recorded with the findings mark, the change hash and the reason, then compared with the repairs
 * before it. The words of the signals; empty for a first repair or when nothing repeats. Never throws.
 */
export async function noteRepair(ctx: JigCtx, id: string, reason: string, number: number): Promise<string[]> {
  try {
    if (!loopsOn(ctx, id)) return [];
    const ledger = readText(paths.join(workspaceDir(ctx, id), "findings"));
    const top = highestFinding(ledger);
    append(ctx, id, "repair", top > 0 ? `F${top}` : "-", await changeOf(ctx, id), reason);
    const rows = windowRows(ctx, id);
    // The words count repairs as `repair n/2` does (`autopilot_repairs`), which a resume may have reset before the window.
    return repairSignals(rows, ledger, number - rows.filter((r) => r.kind === "repair").length);
  } catch {
    return [];
  }
}

/** Journals each signal's words as a `stuck` event, for the report. Never throws. */
export function journalStuck(ctx: JigCtx, id: string, words: readonly string[]): void {
  try {
    for (const w of words) journal(ctx, id, "stuck", w);
  } catch {
    // The advice was given; the record of it is a courtesy.
  }
}

// --- no sign of life ----------------------------------------------------------------------------------------------------

export interface Stall {
  /** Seconds since the last sign of life. */
  readonly idle: number;
  /** The journal's last record: its time, its event and its text. */
  readonly at: string;
  readonly event: string;
  readonly text: string;
}

const epochOf = (iso: string): number | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(iso);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000);
};

/** The paths `git status --porcelain` names in a checkout, as they lie on disk. */
async function changedPaths(ctx: JigCtx, wt: string): Promise<string[]> {
  const r = await git(ctx, wt, ["status", "--porcelain", "-uall"]);
  if (r.code !== 0) return [];
  const out: string[] = [];
  for (const line of text(r.stdout).split("\n")) {
    if (line.length < 4 || out.length >= 500) continue;
    let p = line.slice(3);
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4);
    out.push(p.replace(/^"|"$/g, ""));
  }
  return out;
}

/**
 * Whether the run shows no sign of work: the latest of the journal's last line, the files of the task's workspace and
 * the changed files of its worktree is older than `STALL_SECONDS`. A fresh journal answers alone, so the workspace and
 * git are read only for a run that is already quiet. Never throws.
 */
export async function stalled(ctx: JigCtx, id: string, wt: string): Promise<Stall | undefined> {
  try {
    const dir = workspaceDir(ctx, id);
    const lines = journalLines(readText(paths.join(dir, "autopilot"))).filter((l) => l.terminated);
    const last = lines[lines.length - 1];
    if (last === undefined) return undefined;
    const now = ctx.clock.epoch();
    let alive = epochOf(last.at) ?? 0;
    if (now - alive < STALL_SECONDS) return undefined;
    for (const name of readDir(dir) ?? []) {
      const m = mtimeMs(paths.join(dir, name));
      if (m !== undefined) alive = Math.max(alive, Math.floor(m / 1000));
    }
    // A `jig verify` running here refreshes its busy record: a run that waits for its checks is at work.
    const busy = mtimeMs(paths.join(cloneRoot(ctx.root), ".ai", "runtime", "verify", "busy", "run"));
    if (busy !== undefined) alive = Math.max(alive, Math.floor(busy / 1000));
    if (now - alive < STALL_SECONDS) return undefined;
    if (wt !== "") {
      for (const p of await changedPaths(ctx, wt)) {
        const m = mtimeMs(paths.join(wt, p));
        if (m !== undefined) alive = Math.max(alive, Math.floor(m / 1000));
      }
    }
    if (now - alive < STALL_SECONDS) return undefined;
    return { idle: now - alive, at: last.at, event: last.event, text: last.text };
  } catch {
    return undefined;
  }
}

/** `2 h 10 min`, `45 min`. */
export function idleWords(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const h = Math.floor(min / 60);
  return h > 0 ? `${h} h ${min % 60} min` : `${min} min`;
}
