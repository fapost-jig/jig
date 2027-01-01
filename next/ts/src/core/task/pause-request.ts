// Taking a task's pause request out of the queue at a stage boundary (`_task_pause_take_request` of scripts/lib/task.sh,
// adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary): what `jig task autopilot <id> stage` and `jig context
// resolve --stage` both do before they pause the task. Each caller phrases the outcome its own way: the stage dies where
// the context warns.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { queueWrite } from "../queue/change.ts";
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

/** The request a failed pause took out goes back to the queue, or a warning says it could not. */
export function putRequestBack(ctx: JigCtx, id: string, reason: string, err: (text: string) => void): void {
  const warn = (text: string): void => err(`jig: warning: task pause: ${text}\n`);
  for (let tries = 1; ; tries++) {
    try {
      queueWrite(
        ctx,
        { sub: "request", target: `task:${id}`, kind: "pause", revision: undefined, priority: "", place: "", anchor: "", on: "", reason },
        false,
        () => undefined,
      );
    } catch (e) {
      // Asked again meanwhile: the request stands, which is what was wanted.
      if (!(e instanceof JigError && e.code === "already-exists")) {
        if (tries < 3) continue;
        warn(`the pause request of ${id} could not be put back in the queue; request it again with jig queue request task:${id} pause`);
        return;
      }
    }
    warn(`the pause request of ${id} is back in the queue`);
    return;
  }
}

/**
 * `_task_honour_pause_request <id> <stage>`: the task paused for the request `taken`, as one write, the journal told when
 * an autopilot run is on (`journal`, given the line's text), and the lines the caller prints, the checkout's included;
 * what is only a warning goes to `err`. A busy task does not stop it: the request has left the queue. A write that fails
 * puts the request back and throws; a pause made meanwhile keeps its own keys and its stash.
 */
export async function honourPauseRequest(
  ctx: JigCtx,
  id: string,
  stage: string,
  taken: { readonly at: string; readonly reason: string },
  journal: (text: string) => void,
  err: (text: string) => void,
): Promise<string> {
  const why = taken.reason === "" ? `pause requested at ${taken.at}` : `pause requested at ${taken.at}: ${taken.reason}`;
  try {
    const { landState, stateSet, stateWithout, valueIn } = await import("./write.ts");
    const day = today(ctx.clock);
    landState(
      ctx,
      id,
      (state) => {
        if (valueIn(state, "paused") === "true") return undefined;
        // A stash an earlier pause recorded is not this one's, which never stashes: the next resume would apply it again.
        const next = stateSet(stateSet(stateWithout(state, ["paused_stash"], day), "paused", "true", day), "paused_at", day, day);
        return stateSet(next, "paused_reason", why, day);
      },
      err,
    );
  } catch (e) {
    putRequestBack(ctx, id, taken.reason, err);
    throw e;
  }
  if (stateGet(ctx, id, "autopilot") === "on") journal(`${stage} not entered: ${why}`);
  const { pausedCheckout } = await import("./pause-checkout.ts");
  return `paused: ${id} (${why}); stage ${stage} not entered\n${await pausedCheckout(ctx, id, err)}`;
}
