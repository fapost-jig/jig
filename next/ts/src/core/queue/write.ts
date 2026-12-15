// How a rendered queue lands (`_queue_commit` of scripts/lib/queue.sh): the file is rendered as `_queue_apply` renders it
// (queue/apply.ts) into a temporary beside the file, as `_queue_write` does, and landed with the revision read before the
// queue claimed (`revisionClaim`), the file replaced, the revision raised once more. A queue that cannot be written
// claims no revision. `cancelPauseRequest` is the one write `context` makes: taking a pause request out.

import type { Ctx } from "../context.ts";
import { dropQueueText, landQueueText, readQueueText, stageQueueText } from "../storage/queue.ts";
import { applyOp, parseQueue, QUEUE_FORMAT, renderQueue } from "./apply.ts";
import { revisionClaim, revisionDir, revisionBump } from "../storage/revision.ts";
import { pageDirty } from "../status/dirty.ts";

/** `beforeClaim` is a seam for tests: it runs between the queue's reading and the revision's claim, where another write can land. */
export type QueueCtx = Pick<Ctx, "root" | "clock"> & { readonly beforeQueueClaim?: (() => void) | undefined };

/** How a queue write ended. `stale`: another write landed since the revision was read. */
export type CommitResult =
  | { readonly kind: "landed"; readonly warning?: string }
  | { readonly kind: "stale" }
  | { readonly kind: "failed"; readonly why: string };

/**
 * `_queue_commit` over a rendered queue: the text is staged beside the file; the revision above `expected` is claimed (a
 * claim that loses is `stale`, the queue untouched); the file is replaced; the revision is raised once more (the claim
 * raised it before the write landed, so a read in between took the old queue with it). `warning` is what the raise said
 * when it could not be made.
 */
export function commitQueueText(ctx: QueueCtx, text: string, expected: number): CommitResult {
  const staged = stageQueueText(ctx, text);
  if (staged === undefined) return { kind: "failed", why: "queue: cannot write the queue file" };
  ctx.beforeQueueClaim?.();
  switch (revisionClaim(ctx.root, ctx.clock, expected)) {
    case "stale":
      dropQueueText(staged);
      return { kind: "stale" };
    case "unwritable":
      dropQueueText(staged);
      return { kind: "failed", why: `queue: cannot claim the clone revision in ${revisionDir(ctx.root)}` };
    case "claimed":
      break;
  }
  if (!landQueueText(ctx, staged)) return { kind: "failed", why: "queue: cannot write the queue file" };
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  return raised.warning === undefined ? { kind: "landed" } : { kind: "landed", warning: raised.warning };
}

/** How one attempt to take the request out ended. */
export type CancelResult =
  | { readonly kind: "taken"; readonly at: string; readonly reason: string }
  | { readonly kind: "none" }
  | { readonly kind: "stale" }
  | { readonly kind: "failed"; readonly why: string };

/**
 * One `jig queue cancel task:<id> pause` against `expected`, the revision its caller read before the queue (as
 * `_queue_commit` takes it): the queue is rendered without the request and committed (`commitQueueText`).
 */
export function cancelPauseRequest(ctx: QueueCtx, id: string, expected: number): CancelResult {
  const text = readQueueText(ctx);
  if (text === undefined) return { kind: "none" };
  const ref = `task:${id}`;
  const q = parseQueue(text);
  if (q === 6) return { kind: "failed", why: `queue: the queue is in another format than this jig writes (${QUEUE_FORMAT}); upgrade jig` };
  const request = q.requests.find((r) => r.sub === ref && r.kind === "pause");
  if (request === undefined) return { kind: "none" };
  const refused = applyOp(q, { op: "cancel", ref, kind: "pause" });
  if (refused !== undefined) return { kind: "none" };
  const r = commitQueueText(ctx, renderQueue(q), expected);
  if (r.kind === "landed") return { kind: "taken", at: request.at, reason: request.reason };
  return r;
}
