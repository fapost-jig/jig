// Taking a task's pause request out of the queue at a stage boundary (`_task_pause_take_request` of scripts/lib/task.sh,
// adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary): what `jig task autopilot <id> stage` and `jig context
// resolve --stage` both do before they pause the task. Each caller phrases the outcome its own way: the stage dies where
// the context warns.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { pauseRequest } from "../queue/read.ts";
import { cancelPauseRequest } from "../queue/write.ts";
import { readQueueLines } from "../storage/queue.ts";
import { revisionRead } from "../storage/revision.ts";
import { stateGet } from "./read.ts";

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

/**
 * A stash recorded by an earlier pause, dropped before a pause made for a request, which never stashes: a Jig up to 1.6.0
 * left the record after the resume that applied it, and the next resume would apply it again. Writes nothing without one.
 */
export async function dropEarlierStash(ctx: JigCtx, id: string): Promise<void> {
  if (stateGet(ctx, id, "paused_stash") === "") return;
  const { dropTaskStateKeys } = await import("../storage/state.ts");
  dropTaskStateKeys(ctx, id, ["paused_stash"]);
}

/**
 * `_task_honour_pause_request <id> <stage>`: the task paused for the request `taken`, as three writes of one key each
 * (`set`, the caller's writer), the journal told when an autopilot run is on (`journal`, given the line's text), and
 * the lines the caller prints, the checkout's included; what is only a warning goes to `err`.
 */
export async function honourPauseRequest(
  ctx: JigCtx,
  id: string,
  stage: string,
  taken: { readonly at: string; readonly reason: string },
  set: (key: "paused" | "paused_at" | "paused_reason", value: string) => void | Promise<void>,
  journal: (text: string) => void,
  err: (text: string) => void,
): Promise<string> {
  const why = taken.reason === "" ? `pause requested at ${taken.at}` : `pause requested at ${taken.at}: ${taken.reason}`;
  await dropEarlierStash(ctx, id);
  await set("paused", "true");
  await set("paused_at", today(ctx.clock));
  await set("paused_reason", why);
  if (stateGet(ctx, id, "autopilot") === "on") journal(`${stage} not entered: ${why}`);
  const { pausedCheckout } = await import("./pause-checkout.ts");
  return `paused: ${id} (${why}); stage ${stage} not entered\n${await pausedCheckout(ctx, id, err)}`;
}
