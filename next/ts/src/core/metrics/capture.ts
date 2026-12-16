// The capture at the end of a stage: `jig task autopilot <id> stage|stop|end|handover` calls it after its own line is in the
// autopilot journal. It closes the stretch since the run's previous point: the time is read from that journal, the tokens from
// the runtime's transcripts, and the result is one `stage` line of the extract journal. At `end` it also keeps the size of the
// task's change in the workspace, for the day the branch is gone.
//
// A capture never throws, prints nothing and changes no exit status or state: the measurement is not what the command is for.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isFile, makeDirs, writeViaTemp } from "../storage/files.ts";
import { readAutopilotJournal } from "../storage/taskfiles.ts";
import { stateGet, workspaceDir } from "../task/read.ts";
import { lastRun, segments } from "./autopilot-journal.ts";
import { changeSize } from "../measure/change.ts";
import { appendJournal } from "./journal.ts";
import { windowTokens } from "./transcripts.ts";

/** The workspace file that keeps the change size: `<commits> <files> <added> <deleted>`. */
export const CHANGE_FILE = "change";

/**
 * Keeps the size of the task's change in its workspace, when its branch is still there. `overwrite` false leaves a file that is
 * already there (the end of a run is a fallback to what a ship kept). Never throws.
 */
export async function keepChange(ctx: JigCtx, id: string, overwrite: boolean): Promise<void> {
  try {
    const dir = workspaceDir(ctx, id);
    const file = paths.join(dir, CHANGE_FILE);
    if (!overwrite && isFile(file)) return;
    const size = await changeSize(ctx, stateGet(ctx, id, "base_commit"), stateGet(ctx, id, "branch"));
    if (size === undefined) return;
    makeDirs(dir);
    writeViaTemp(file, `${size.commits} ${size.files} ${size.added} ${size.deleted}\n`);
  } catch {
    // The measurement is not what the command is for.
  }
}

/** Closes the stretch the journal's last line ended (`event` names that line). */
export async function captureStage(ctx: JigCtx, id: string, event: "stage" | "stop" | "end" | "handover"): Promise<void> {
  try {
    const run = lastRun(readAutopilotJournal(ctx, id));
    const last = run[run.length - 1];
    if (last === undefined || last.event !== event) return;
    if (event === "end") await keepChange(ctx, id, false);
    const seg = segments(run).find((s) => s.closedBy === run.length - 1);
    if (seg === undefined) return;
    const got = windowTokens(ctx, { task: id, from: seg.from, to: seg.to });
    appendJournal(ctx, "stage", {
      task: id,
      stage: seg.stage,
      from: seg.from,
      to: seg.to,
      seconds: seg.seconds,
      tokens: got.tokens,
      tokens_source: got.source,
    });
  } catch {
    // Never the command's failure.
  }
}
