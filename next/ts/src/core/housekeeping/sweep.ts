// The findings sweep: housekeeping files one task that takes the oldest deferred findings of purged tasks at once
// (adr-20261231-housekeeping-files-the-findings-sweep). There is nothing to configure: the numbers are the constants below.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { STORE_REL, mustReadFindingLines, mustReadTaskLines, peekFindingsAndTasks } from "../metrics/store.ts";
import type { JournalLine } from "../metrics/store.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { cloneRoot } from "../storage/revision.ts";
import { readStateValue, taskDir, validTaskId } from "../storage/state-read.ts";
import { isSymlink, exists, readText } from "../storage/taskfiles.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { taskNew } from "../task/new.ts";
import { hkLogAt } from "./log.ts";

/** A sweep is filed when this many findings wait, or when the oldest has waited `OLD_DAYS`. */
export const MIN_COUNT = 10;
export const OLD_DAYS = 30;
/** The most one sweep takes. */
export const PER_SWEEP = 15;
/** How long after a sweep was given up no other is filed. */
export const PAUSE_DAYS = 30;

/** The line of task.md that makes a task a sweep; `task new --from` carries it to a task filed again. */
const SWEEP_LINE = "Sweep: deferred findings";

export interface SweepFinding {
  readonly task: string;
  readonly id: string;
  readonly severity: string;
  readonly where: string;
  readonly summary: string;
  /** `YYYY-MM-DD` it was deferred, or empty. */
  readonly date: string;
}

export interface SweepTask {
  readonly id: string;
  readonly status: string;
  readonly brief: string;
  readonly abandonedAt: string;
  readonly abandonedReason: string;
  readonly archivedAt: string;
  readonly updatedAt: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Days from `date` to `day`; NaN when `date` is no `YYYY-MM-DD`. Each caller says what an unknown age means to it. */
const daysFrom = (date: string, day: string): number =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) ? Math.round((Date.parse(day) - Date.parse(date)) / 86_400_000) : Number.NaN;

/**
 * The findings a sweep may take: `deferred`, of a task that left the workspace and is recorded `consolidated`. A task still
 * in the workspace is never taken, whatever its status: `consolidated` does not prove its code landed.
 */
export function eligibleFindings(findings: readonly JournalLine[], tasks: ReadonlyMap<string, JournalLine>, inWorkspace: ReadonlySet<string>): SweepFinding[] {
  const out: SweepFinding[] = [];
  for (const l of findings) {
    const task = str(l["task"]);
    const id = str(l["finding"]);
    if (task === "" || id === "" || l["status"] !== "deferred" || inWorkspace.has(task) || tasks.get(task)?.["status"] !== "consolidated") continue;
    const date = /^\d{4}-\d{2}-\d{2}/.exec(str(l["date"]))?.[0] ?? "";
    out.push({ task, id, severity: str(l["severity"]), where: str(l["where"]) || "-", summary: str(l["summary"]), date });
  }
  return out;
}

/** A finding with no date has no age: it counts towards `MIN_COUNT`, and alone it files nothing. */
export function sweepDue(found: readonly SweepFinding[], day: string): boolean {
  return found.length >= MIN_COUNT || found.some((f) => daysFrom(f.date, day) >= OLD_DAYS);
}

/** `F9` before `F10`. */
const number = (id: string): number => Number(id.replace(/^F/, "")) || 0;

/** The oldest first, those of one day by task and number; a finding with no date waits behind the dated ones. */
export function pickFindings(found: readonly SweepFinding[]): SweepFinding[] {
  return [...found]
    .sort((a, b) => byteCompare(a.date || "~", b.date || "~") || byteCompare(a.task, b.task) || number(a.id) - number(b.id))
    .slice(0, PER_SWEEP);
}

export function isSweep(brief: string): boolean {
  return brief.split("\n").some((l) => l.trimEnd() === SWEEP_LINE);
}

/**
 * Whether the reason names another sweep: this one was filed again under its id, not given up. A task in the workspace
 * is a sweep by its brief; a purged one, whose brief is gone, by its id.
 */
function filedAgain(t: SweepTask, tasks: readonly SweepTask[], known: ReadonlySet<string>): boolean {
  const sweep = (id: string): boolean => {
    if (id === t.id) return false;
    const here = tasks.find((o) => o.id === id);
    return here !== undefined ? isSweep(here.brief) : known.has(id) && id.includes("findings-sweep");
  };
  return t.abandonedReason.split(/[^A-Za-z0-9._-]+/).some((word) => sweep(word) || sweep(word.replace(/^[._-]+|[._-]+$/g, "")));
}

/** Whether a sweep among `tasks` (the workspace's) holds the next one back: a live one, or one given up not long ago. */
export function sweepHeld(tasks: readonly SweepTask[], known: ReadonlySet<string>, day: string): boolean {
  return tasks.some((t) => {
    if (!isSweep(t.brief)) return false;
    if (t.status === "active" || t.status === "ready") return true;
    if (t.status !== "abandoned" && t.status !== "archived") return false;
    // `task set … status abandoned` writes no day; a day nobody can read holds, it does not read as long ago.
    const age = [t.abandonedAt, t.archivedAt, t.updatedAt].map((d) => daysFrom(d, day)).find((n) => !Number.isNaN(n));
    return (age === undefined || age < PAUSE_DAYS) && !filedAgain(t, tasks, known);
  });
}

export function sweepText(id: string, picked: readonly SweepFinding[]): string {
  return `# ${id}

${SWEEP_LINE}

## Goal

The deferred review findings listed below are fixed in one change, or dismissed with a reason.

## How

- The class is at least T2: the route needs a review.
- Check each finding against the code first, then fix it or dismiss it. A P3 on this list is this task's
  work; "a P3 is always deferred" is about what this task's own review finds.
- Dismiss one that is outdated or wrong. One that needs a person's decision, or is as big as a task, is
  filed as its own task and dismissed with that task's id.
- List every dismissal with its reason in plan.md and in the pull request. The reviewer checks each
  against the code.
- Record nothing in the source tasks before the merge: a closed or dismissed finding is never reopened.
  After it, for each finding:
  \`jig task finding set <task> <F-id> closed\`, or
  \`jig task finding set <task> <F-id> dismissed --reason "<why>"\`.
- With nothing to fix there is no merge: record the dismissals once the reviewer has checked them.

## Findings

${picked.map((f) => `- ${f.task} ${f.id} ${f.severity} ${f.where} — ${f.summary}\n`).join("")}`;
}

/** The findings the `## Findings` section of a sweep's task.md lists. */
export function listedFindings(brief: string): Array<{ readonly task: string; readonly finding: string }> {
  const out: Array<{ task: string; finding: string }> = [];
  let inside = false;
  for (const line of brief.split("\n")) {
    if (line.startsWith("## ")) inside = line.trimEnd() === "## Findings";
    else if (inside) {
      const m = /^- (\S+) (F\d+) P[0-3] /.exec(line);
      if (m !== null) out.push({ task: m[1] as string, finding: m[2] as string });
    }
  }
  return out;
}

/** The task.md of a task, or "". */
export const briefOf = (ctx: Pick<JigCtx, "root">, id: string): string => readText(paths.join(taskDir(ctx, id), "task.md")) ?? "";

/**
 * Housekeeping's last word on the tasks: file a sweep when enough is waiting and none holds it back. Only in the clone's
 * main checkout. The task gets no class and no place in the queue. A failure is a warning, never the run's.
 */
export async function fileSweep(ctx: JigCtx, dry: boolean, o: { out(text: string): void; err(text: string): void }): Promise<void> {
  if (!paths.same(cloneRoot(ctx.root), ctx.root)) return;
  try {
    const day = today(ctx.clock);
    // A dry run writes nothing: it reads an existing store as it is, and with none of this schema it has nothing to say.
    let stored;
    try {
      stored = dry ? peekFindingsAndTasks(ctx) : { findings: mustReadFindingLines(ctx), tasks: mustReadTaskLines(ctx) };
    } catch (e) {
      throw new Error(`cannot read ${STORE_REL}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (stored === undefined) return;
    const { findings, tasks } = stored;
    const inWorkspace = new Set(
      findings.map((l) => str(l["task"])).filter((t) => validTaskId(t) && (exists(taskDir(ctx, t)) || isSymlink(taskDir(ctx, t)))),
    );
    const found = eligibleFindings(findings, tasks, inWorkspace);
    if (!sweepDue(found, day)) return;
    const here = taskIdsWithState(ctx);
    const held = here.map((id) => ({
      id,
      status: readStateValue(ctx, id, "status") ?? "",
      brief: briefOf(ctx, id),
      abandonedAt: readStateValue(ctx, id, "abandoned_at") ?? "",
      abandonedReason: readStateValue(ctx, id, "abandoned_reason") ?? "",
      archivedAt: readStateValue(ctx, id, "archived_at") ?? "",
      updatedAt: readStateValue(ctx, id, "updated_at") ?? "",
    }));
    if (sweepHeld(held, new Set([...here, ...tasks.keys()]), day)) return;
    // The id of a sweep already closed and purged today is taken too: the next one would reuse its branch name.
    const id = `findings-sweep-${day}`;
    if (tasks.has(id) || exists(taskDir(ctx, id)) || isSymlink(taskDir(ctx, id))) return;
    const picked = pickFindings(found);
    const said = `${id} (${picked.length} of ${found.length} deferred findings)`;
    if (dry) {
      o.out(`would file ${said}\n`);
      return;
    }
    // Of what filing says, only its warnings belong to a run: that the sweep is in no queue is meant.
    await taskNew(ctx, [id, "--from", "-"], async () => sweepText(id, picked), (t) => {
      if (t.startsWith("jig: warning:")) o.err(t);
    });
    o.out(`filed ${said}\n`);
    hkLogAt(ctx, `sweep=${id} action=file findings=${picked.length}`);
  } catch (e) {
    // Another run filed it in between.
    if (e instanceof JigError && e.code === "already-exists") return;
    o.err(`jig: warning: housekeeping: no findings sweep was filed: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}
