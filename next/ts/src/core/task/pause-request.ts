// Taking a task's pause request out of the queue at a stage boundary (`_task_pause_take_request` of scripts/lib/task.sh,
// adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary): what `jig task autopilot <id> stage` and `jig context
// resolve --stage` both do before they pause the task. Each caller phrases the outcome its own way: the stage dies where
// the context warns.

import type { JigCtx } from "../context.ts";
import { pauseRequest } from "../queue/read.ts";
import { cancelPauseRequest } from "../queue/write.ts";
import { readQueueLines } from "../storage/queue.ts";
import { revisionRead } from "../storage/revision.ts";

export type TakeResult =
  /** No request of this task stands, or somebody cancelled it first. */
  | { readonly kind: "none" }
  /** The request left the queue; `said` holds the warnings to print, each a whole line without its newline. */
  | { readonly kind: "taken"; readonly at: string; readonly reason: string; readonly said: readonly string[] }
  /** The request stays: `message` is the refusal, without `jig: error: `. */
  | { readonly kind: "refused"; readonly message: string };

/**
 * `_task_pause_take_request <id> <verb>`: while the queue holds a pause request of `id`, take it out (`jig queue cancel`),
 * read again and retried up to three times when another write lands in between. A cancel that failed for another reason
 * may still have landed: a request that is gone counts as taken out, with a warning that names the failure.
 */
export function takePauseRequest(ctx: JigCtx, id: string, verb: string): TakeResult {
  for (let tries = 0; ; ) {
    const asked = pauseRequest(readQueueLines(ctx), id);
    if (asked === undefined) return { kind: "none" };
    // the revision is read before the queue, as `jig queue` reads it
    const r = cancelPauseRequest(ctx, id, revisionRead(ctx.root));
    if (r.kind === "taken") return { kind: "taken", at: r.at, reason: r.reason, said: [] };
    if (r.kind === "none") return { kind: "none" };
    if (r.kind === "failed") {
      if (pauseRequest(readQueueLines(ctx), id) !== undefined) {
        return { kind: "refused", message: `${verb}: cannot take the pause request of ${id} out of the queue: exit 1: ${r.why}` };
      }
      return {
        kind: "taken",
        at: asked.at,
        reason: asked.reason,
        said: [`jig: warning: ${verb}: the pause request of ${id} left the queue, but jig queue cancel failed: exit 1: ${r.why}`],
      };
    }
    if (++tries >= 3) return { kind: "refused", message: `${verb}: the queue kept changing; the pause request of ${id} stays` };
  }
}
