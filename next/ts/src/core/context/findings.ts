// What review already found in the files of a call, as `finding:` lines of `jig context` (adr-20261216-past-findings-reach-the-agent-in-context).
// Two local sources: the `finding` rows of the metrics store, `.ai/runtime/jig.db` (closed tasks) and the findings ledgers of live tasks; for one
// (task, finding id) the live ledger wins. A finding is named when it is another task's, not dismissed, P0-P2, at most 90 days
// old, and its place is one of the files of the call. A call gets at most 3 findings per file and 10 in all, the worst and the
// newest first, and a line that counts the rest. Reading for `jig context` is best-effort: whatever cannot be read is
// skipped, nothing throws. `jig task findings` counts what it prints, so it asks `collectWhole`, which refuses instead.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { mustReadLedger, readLedger } from "../metrics/ledger.ts";
import type { LedgerLine } from "../metrics/ledger.ts";
import { STORE_REL, mustReadFindingLines, readFindingLines } from "../metrics/store.ts";
import type { JournalLine } from "../metrics/store.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { mustReadTaskIds, taskIdsWithState } from "../storage/tasks.ts";
import { cut } from "../text.ts";

/** The most findings named for one file, and in one call. */
export const PER_FILE = 3;
export const PER_CALL = 10;
/** How old a finding may be and still be named, in days. */
export const MAX_AGE_DAYS = 90;
/** The longest summary, the ellipsis of a cut one included. */
export const SUMMARY_CHARS = 160;

const LABEL = "finding:".padEnd(10);
const SEVERITIES = ["P0", "P1", "P2"];
const DAY_MS = 86_400_000;

export interface Finding {
  readonly task: string;
  readonly id: string;
  readonly severity: string;
  readonly status: string;
  readonly where: string;
  readonly summary: string;
  /** `YYYY-MM-DD`, or empty when the finding has no date. */
  readonly date: string;
  /** Who found it (`metrics/ledger.ts`, `FINDERS`), empty when nobody said. */
  readonly finder: string;
}

/** A place or a file as it is compared: `/` between parts, no leading `./`. */
function normalise(p: string): string {
  return paths.cleanRel(p.replaceAll("\\", "/"));
}

/** The file of a `where` (`path`, `path:12`, `path:12:3`, `path:12-20`), normalised. */
function fileOf(where: string): string {
  return normalise(where.replace(/:\d+(?:[:-]\d+)?$/, ""));
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function dateOf(s: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m === null ? "" : (m[1] as string);
}

/** Every finding of the two sources, one per (task, finding id): the store's rows, then each live task's ledger over them. */
function merge(rows: readonly JournalLine[], tasks: readonly string[], ledger: (task: string) => readonly LedgerLine[]): Finding[] {
  const byKey = new Map<string, Finding>();
  for (const l of rows) {
    const task = str(l["task"]);
    const id = str(l["finding"]);
    if (task === "" || id === "") continue;
    byKey.set(`${task}\t${id}`, {
      task,
      id,
      severity: str(l["severity"]),
      status: str(l["status"]),
      where: str(l["where"]),
      summary: str(l["summary"]),
      date: dateOf(str(l["date"])) || dateOf(l.at),
      finder: str(l["finder"]),
    });
  }
  for (const task of tasks) {
    for (const f of ledger(task)) {
      if (f.id === "") continue;
      byKey.set(`${task}\t${f.id}`, { task, id: f.id, severity: f.severity, status: f.status, where: f.where, summary: f.summary, date: dateOf(f.date), finder: f.finder });
    }
  }
  return [...byKey.values()];
}

/** What can be read of the two sources: a store or a ledger that cannot be is left out, without a word. */
export function collect(ctx: JigCtx): Finding[] {
  return merge(readFindingLines(ctx), taskIdsWithState(ctx), (task) => readLedger(ctx, task));
}

/** What could not be read, named by the path the person knows it by. */
function unread<T>(what: string, read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw new Error(`cannot read ${what}: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim()}`);
  }
}

/** Every finding of the two sources, or a throw that names the one that cannot be read: a part of them is not given. */
export function collectWhole(ctx: JigCtx): Finding[] {
  const rows = unread(STORE_REL, () => mustReadFindingLines(ctx));
  const tasks = unread(".ai/workspace/tasks", () => mustReadTaskIds(ctx));
  return merge(rows, tasks, (task) => unread(`.ai/workspace/tasks/${task}/findings`, () => mustReadLedger(ctx, task)));
}

/** The first line of a summary, cut to `SUMMARY_CHARS` characters with an ellipsis. */
function shortSummary(s: string): string {
  return cut((s.split(/\r?\n/)[0] ?? "").trim(), SUMMARY_CHARS);
}

const severityRank = (s: string): number => SEVERITIES.indexOf(s);

/**
 * The `finding:` lines for the files of a call, `\n`-terminated each; empty when there is nothing to name. `task` is the task
 * the call is about (its own findings are left out), empty for none.
 */
export function pastFindingLines(ctx: JigCtx, files: readonly string[], task: string): string {
  try {
    const wanted = [...new Set(files.filter((f) => f !== "").map(normalise))];
    if (wanted.length === 0) return "";
    const now = Date.parse(today(ctx.clock));
    const eligible: { f: Finding; file: string }[] = [];
    for (const f of collect(ctx)) {
      if (f.task === task || f.status === "dismissed" || severityRank(f.severity) < 0 || f.date === "" || f.where === "" || f.where === "-") continue;
      const age = (now - Date.parse(f.date)) / DAY_MS;
      if (!(age <= MAX_AGE_DAYS)) continue;
      const place = fileOf(f.where);
      const file = wanted.find((w) => paths.same(w, place));
      if (file !== undefined) eligible.push({ f, file });
    }
    eligible.sort(
      (a, b) =>
        severityRank(a.f.severity) - severityRank(b.f.severity) ||
        byteCompare(b.f.date, a.f.date) ||
        byteCompare(a.f.task, b.f.task) ||
        byteCompare(a.f.id, b.f.id),
    );
    const perFile = new Map<string, number>();
    let text = "";
    let shown = 0;
    for (const { f, file } of eligible) {
      const n = perFile.get(file) ?? 0;
      if (n >= PER_FILE || shown >= PER_CALL) continue;
      perFile.set(file, n + 1);
      shown += 1;
      text += `${LABEL} ${f.severity} ${f.where.replaceAll("\\", "/")}  ${shortSummary(f.summary)}  [${f.task} ${f.id}, ${f.date}]\n`;
    }
    if (eligible.length > shown) text += `${LABEL} ${eligible.length - shown} more not shown\n`;
    return text;
  } catch {
    return "";
  }
}
