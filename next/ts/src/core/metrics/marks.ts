// The stage marks of a task that has no autopilot run. A run's own journal says when each stage began; without one, the stages are told by the
// call every stage skill makes on entering, `jig context resolve --task <id> --stage <s>`, which writes a line of the workspace file `stages`
// (`<UTC time>\t<event>\t<text>`, the journal's format, so that its readers work on it as they are) and closes the stretch before it as a
// `stage` row of the metrics store. A `jig task ship` that commits writes `end`. A run's journal is never written here: the marks are
// for the task a run does not cover, and a run that is on or stopped is the source of its own stages.
//
// Plan and design have no resolve of their own, so their time is the previous stage's. A mark never throws and changes no exit status or
// output: the measurement is not what the command is for.

import type { JigCtx } from "../context.ts";
import { nowUtc } from "../clock.ts";
import { journalLines } from "../queue/facts.ts";
import { paths } from "../os/paths.ts";
import { appendTaskFile, hasState } from "../storage/tasks.ts";
import { taskDir, validTaskId } from "../storage/state-read.ts";
import { readAutopilotJournal, readText } from "../storage/taskfiles.ts";
import { stateGet } from "../task/read.ts";
import { allRuns, lastRun, reviewRounds, seconds, segments, stageInProgress } from "./autopilot-journal.ts";
import type { RunEvent, Segment } from "./autopilot-journal.ts";
import { windowFacts } from "./activity.ts";
import { executorGap, stretchExecutors } from "./executor.ts";
import { afterPrFields } from "./ships.ts";
import { ensureClone, recordLines } from "./store.ts";

/** The workspace file of the marks. */
export const MARKS_FILE = "stages";
/** What a `stage` row written for a mark says it came from. */
export const MARKS_SOURCE = "stage marks";
/** What a stage row of a run says it came from. */
export const RUN_SOURCE = "autopilot journal";

/** Every terminated line of the task's marks that has a time; a `start` is not asked for, since a task with no run has none. */
export function readMarks(ctx: Pick<JigCtx, "root">, id: string): RunEvent[] {
  if (!validTaskId(id)) return [];
  const text = readText(paths.join(taskDir(ctx, id), MARKS_FILE));
  return journalLines(text)
    .filter((l) => l.terminated && Number.isFinite(Date.parse(l.at)))
    .map((l) => ({ at: l.at, event: l.event, text: l.text }));
}

/**
 * The marks that count: all of them for a task with no run, and for a task whose run a person took over only those at or after the
 * handover. A resolve of the route's first stage comes before `autopilot start`, so a run can follow a mark; that mark's stretch is
 * the run's, never closed by a mark written after the handover.
 */
function scopedMarks(ctx: Pick<JigCtx, "root">, id: string): RunEvent[] {
  const marks = readMarks(ctx, id);
  if (stateGet(ctx, id, "autopilot_handover") === "") return marks;
  const over = [...lastRun(readAutopilotJournal(ctx, id))].reverse().find((e) => e.event === "handover");
  return over === undefined ? marks : marks.filter((m) => m.at >= over.at);
}

/**
 * The marks written after a person took the task's run over (the task goes on without autopilot); none for a task whose run is on,
 * stopped or ended by itself, and for a task with no run, whose marks are its only source (`readMarks`).
 */
export function marksAfterRun(ctx: Pick<JigCtx, "root">, id: string): RunEvent[] {
  if (stateGet(ctx, id, "autopilot") !== "done" || stateGet(ctx, id, "autopilot_handover") === "") return [];
  return scopedMarks(ctx, id);
}

/**
 * The record of a task's stages `jig monitor` reads: the journal of its autopilot runs, or the marks where no run, or none
 * any more, keeps them. All its runs: a task that was taken up again went through the stages of the run before too.
 */
export function stageRecord(ctx: Pick<JigCtx, "root">, id: string): RunEvent[] {
  const runs = allRuns(readAutopilotJournal(ctx, id));
  if (runs.length === 0) return readMarks(ctx, id);
  return [...runs, ...marksAfterRun(ctx, id)];
}

/** The same record with the marks made before the first run too: the stage a task entered before `autopilot start`. */
export function stageTrail(ctx: Pick<JigCtx, "root">, id: string): RunEvent[] {
  const record = stageRecord(ctx, id);
  if (allRuns(readAutopilotJournal(ctx, id)).length === 0) return record;
  const marks = readMarks(ctx, id);
  return [...marks.slice(0, marks.length - marksAfterRun(ctx, id).length), ...record];
}

/** Where the review round of a finding recorded now comes from: the run's journal when the task has one, else the marks. */
export function roundSource(ctx: Pick<JigCtx, "root">, id: string): string {
  if (lastRun(readAutopilotJournal(ctx, id)).length === 0) return "the stage marks";
  return marksAfterRun(ctx, id).length > 0 ? "the autopilot journal and the stage marks" : "the autopilot journal";
}

/**
 * Whether a task's marks are written: it has state, and either it never had a run or a person took its run over (the task goes on
 * without autopilot). A run that is on or stopped is the source of its own stages, and after a run's own `end` a resolve is the
 * coordinator closing the task, whose transcript is not the task's.
 */
function marking(ctx: JigCtx, id: string): boolean {
  if (!hasState(ctx, id)) return false;
  const run = stateGet(ctx, id, "autopilot");
  return run === "" || (run === "done" && stateGet(ctx, id, "autopilot_handover") !== "");
}

/** Closes the stretch the marks' last line ended, as one `stage` row of the store. */
async function capture(ctx: JigCtx, id: string, err?: (text: string) => void): Promise<void> {
  const marks = scopedMarks(ctx, id);
  const seg = segments(marks).find((s) => s.closedBy === marks.length - 1);
  if (seg === undefined) return;
  const facts = windowFacts(ctx, { task: id, from: seg.from, to: seg.to }, seg.seconds, "marks");
  const { fields } = facts;
  // Marks read no Codex log and record no repair, so a stage handed to Codex is unknown here, and a fix after a review is not seen.
  const got = executorGap(facts.got, stretchExecutors(ctx, id, seg.stage, false), new Set(facts.got.tokens === null ? [] : ["claude"]));
  await ensureClone(ctx);
  recordLines(ctx, [{ kind: "stage", fields: { task: id, stage: seg.stage, from: seg.from, to: seg.to, seconds: seg.seconds, tokens: got.tokens, tokens_source: got.source, ...fields, source: MARKS_SOURCE, ...afterPrFields(ctx, id, seg, got, "marks") } }], err);
}

/**
 * Marks the entry of a stage and closes the stretch before it. A stage already in progress is no new mark (a second reader of the
 * review, a delegated implementer), and after an `end` a mark starts a new stretch. Never throws.
 */
export async function markStage(ctx: JigCtx, id: string, stage: string, err?: (text: string) => void): Promise<void> {
  try {
    if (!/^[A-Za-z0-9._-]+$/.test(stage) || !marking(ctx, id)) return;
    if (stage === stageInProgress(scopedMarks(ctx, id))) return;
    appendTaskFile(ctx, id, MARKS_FILE, `${nowUtc(ctx.clock)}\tstage\t${stage}\n`);
    await capture(ctx, id, err);
  } catch {
    // The measurement is not what the command is for.
  }
}

/** Marks the end of the task's work, at a ship that committed, and closes its last stretch. Never throws. */
export async function markEnd(ctx: JigCtx, id: string, err?: (text: string) => void): Promise<void> {
  try {
    if (!marking(ctx, id)) return;
    const last = scopedMarks(ctx, id).at(-1);
    if (last === undefined || last.event === "end") return;
    appendTaskFile(ctx, id, MARKS_FILE, `${nowUtc(ctx.clock)}\tend\t\n`);
    await capture(ctx, id, err);
  } catch {
    // The measurement is not what the command is for.
  }
}

export interface MarkFacts {
  readonly stages: Segment[];
  /** First mark to the last `end`, whatever marks trail it (a resolve that closes the task after it landed); null when there is no `end`. */
  readonly total: number | null;
  readonly rounds: number;
}

/** What the task's marks say of it, or undefined when it has none. */
export function markFacts(ctx: Pick<JigCtx, "root">, id: string): MarkFacts | undefined {
  const marks = readMarks(ctx, id);
  const first = marks[0];
  if (first === undefined) return undefined;
  const end = marks.findLast((m) => m.event === "end");
  return { stages: segments(marks), total: end === undefined ? null : seconds(first.at, end.at), rounds: reviewRounds(marks) };
}
