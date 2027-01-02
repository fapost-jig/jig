// The capture at the end of a stage: `jig task autopilot <id> stage|stop|end|handover` calls it after its own line is in the
// autopilot journal. It closes the stretch since the run's previous point: the time is read from that journal, the tokens from
// the runtime's transcripts, and the result is one `stage` row of the metrics store (core/metrics/store.ts). At `end` it also keeps the size of the
// task's change in the workspace, for the day the branch is gone.
//
// A capture never throws and changes no exit status or state: the measurement is not what the command is for. When the store cannot
// be written it says so in one line on stderr (the `err` it is given), and goes on.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isFile, makeDirs, writeViaTemp } from "../storage/files.ts";
import { readAutopilotJournal } from "../storage/taskfiles.ts";
import { stateGet, workspaceDir } from "../task/read.ts";
import { lastRun, segments } from "./autopilot-journal.ts";
import { changeSize } from "../measure/change.ts";
import { RUN_SOURCE, ensureClone, recordLines } from "./store.ts";
import { afterPrFields } from "./ships.ts";
import { windowFacts } from "./activity.ts";
import { NO_ROOT_SOURCE, PICKUP_SOURCE_PREFIX, combineTokens, startContext } from "./transcripts.ts";
import { codexWindowTokens } from "./codex.ts";
import { executorGap, repairedSince, stretchExecutors } from "./executor.ts";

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
export async function captureStage(ctx: JigCtx, id: string, event: "stage" | "stop" | "end" | "handover", err?: (text: string) => void): Promise<void> {
  try {
    const run = lastRun(readAutopilotJournal(ctx, id));
    const last = run[run.length - 1];
    if (last === undefined || last.event !== event) return;
    if (event === "end") await keepChange(ctx, id, false);
    const seg = segments(run).find((s) => s.closedBy === run.length - 1);
    if (seg === undefined) return;
    const facts = windowFacts(ctx, { task: id, from: seg.from, to: seg.to }, seg.seconds, "autopilot");
    const codex = codexWindowTokens(ctx, { task: id, from: seg.from, to: seg.to });
    let got = combineTokens(ctx, facts.got, codex);
    // No agent of the task marked this stretch and the coordinator picked the run up before closing it: whatever the session
    // of the coordinator spent is not the task's, so the line says so instead of a reason that reads as a fault.
    if (got.tokens === null && got.source === NO_ROOT_SOURCE && run.slice(0, -1).some((e) => e.event === "pickup")) {
      got = { tokens: null, source: `${PICKUP_SOURCE_PREFIX}, whose tokens are not the task's` };
    }
    // A stage another runtime's process did is not the coordinator's tokens. A runtime is found when its own logs found the task.
    const found = new Set<string>();
    if (facts.got.tokens !== null) found.add("claude");
    if (codex.tokens !== null) found.add("codex");
    got = executorGap(got, stretchExecutors(ctx, id, seg.stage, repairedSince(run, seg.closedBy)), found);
    // The stretch before the first stage is the agent's start: the size of the context it began with is what the line adds. It is
    // read from the run's own start, not the stretch's: a run that stopped before its first stage and resumed has a second one.
    const context = seg.stage === "start" ? startContext(ctx, { task: id, from: run[0]?.at ?? seg.from }) : undefined;
    await ensureClone(ctx);
    recordLines(
      ctx,
      [
        {
          kind: "stage",
          fields: {
            task: id,
            stage: seg.stage,
            from: seg.from,
            to: seg.to,
            seconds: seg.seconds,
            tokens: got.tokens,
            tokens_source: got.source,
            ...facts.fields,
            // Unknown tokens, an executor's stretch among them, leave no agents: the coordinator's alone are a part.
            ...(got.tokens === null ? { agents: null } : {}),
            source: RUN_SOURCE,
            ...(context === undefined ? {} : { context_start: context.tokens, context_start_source: context.source }),
            ...afterPrFields(ctx, id, seg, got, "autopilot"),
          },
        },
      ],
      err,
    );
  } catch {
    // Never the command's failure.
  }
}
