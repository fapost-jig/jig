// The writes of the queue after their arguments were checked: `set`, `move`, `depend`, `undepend`, `remove`, `request`
// and `cancel` (`_queue_write` of scripts/lib/queue.sh), the answer each prints, and the guards a pause request asks of
// the task's own state (`jig_pause_request_state_refusal`, `jig_pause_request_refusal`).

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { makeDirs } from "../storage/files.ts";
import { paths } from "../os/paths.ts";
import { queueFile, readQueueLines, readQueueText } from "../storage/queue.ts";
import { revisionRead } from "../storage/revision.ts";
import { readStateValue } from "../storage/state-read.ts";
import { QUEUE_FORMAT, queueApply } from "./apply.ts";
import type { QueueOp, QueueRefusal } from "./apply.ts";
import { itemJson } from "./list.ts";
import { queueItems } from "./items.ts";
import { pauseRequest } from "./read.ts";
import { queueLevel, queueRef, refForm } from "./refs.ts";
import type { QueueRef } from "./refs.ts";
import { commitQueueText } from "./write.ts";
import { pageFlushLater } from "../status/dirty.ts";

/** What the command line asked for, its words checked (cli/queue.ts). */
export interface WriteRequest {
  readonly sub: "set" | "move" | "depend" | "undepend" | "remove" | "request" | "cancel";
  readonly target: string;
  /** `pause` for `request` and `cancel`, else empty. */
  readonly kind: string;
  /** `--revision`, or undefined for the revision read here. */
  readonly revision: number | undefined;
  /** `0`..`5` or `-`. */
  readonly priority: string;
  readonly place: "top" | "bottom" | "before" | "after" | "";
  readonly anchor: string;
  readonly on: string;
  readonly reason: string;
}

/** `jig_pause_request_state_refusal`: why the task's own state refuses a pause request, or nothing. */
export function pauseStateRefusal(ctx: JigCtx, id: string): string {
  const status = readStateValue(ctx, id, "status") ?? "";
  if (status === "consolidated" || status === "abandoned" || status === "archived") return `queue request: task ${id} is ${status}`;
  if ((readStateValue(ctx, id, "paused") ?? "") === "true") return `queue request: task ${id} is already paused`;
  return "";
}

/** The refusal of an `apply` that said no, by the awk's exit status (`_queue_write`'s `case "$rc"`). */
function refusal(ctx: JigCtx, status: QueueRefusal, w: WriteRequest, ref: string, anchor: string, on: string): JigError {
  switch (status) {
    case 3:
      return new JigError("not-found", `queue move: ${anchor} is not in the queue`);
    case 4:
      return new JigError("usage", `queue move: ${anchor} is on another level of the queue than ${ref}`);
    case 5:
      return new JigError("usage", `queue ${w.sub}: ${ref} cannot be placed against or depend on itself`);
    case 6:
      return new JigError("failed", `queue: ${queueFile(ctx)} is in another format than this jig writes (${QUEUE_FORMAT}); upgrade jig`);
    case 7:
      return new JigError("usage", `queue depend: ${on} already waits for ${ref}; the dependency would close a cycle`);
    case 8:
      if (w.sub === "undepend") return new JigError("not-found", `queue undepend: ${ref} does not wait for ${on}`);
      if (w.sub === "cancel") return new JigError("not-found", `queue cancel: no ${w.kind} of ${ref} is requested`);
      return new JigError("not-found", `queue ${w.sub}: ${ref} is not in the queue`);
    case 9:
      return new JigError("already-exists", `queue request: a ${w.kind} of ${ref} is already requested`);
  }
}

/** `_queue_request_json`: the first request of the pair in the file, as the producer's data. */
function requestJson(text: string, ref: string, kind: string): string {
  let found: { at: string; reason: string } | undefined;
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f[0] === "request" && f[1] === ref && f[2] === kind && f.length >= 4) {
      found = { at: f[3] as string, reason: f[4] ?? "" };
      break;
    }
  }
  const request =
    found === undefined
      ? "null"
      : `{"kind":${jsonQuote(kind)},"requested_at":${jsonQuote(found.at)},"reason":${jsonStrOrNull(found.reason)}}`;
  return `{"ref":${jsonQuote(ref)},"request":${request}}\n`;
}

/**
 * One write of the queue: the references resolved, the change rendered, landed against the revision, and what it prints.
 * The status page is not redrawn (`jig_status_page_flush`). `warn` takes what raising the revision could not do.
 */
export function queueWrite(ctx: JigCtx, w: WriteRequest, asJson: boolean, warn: (text: string) => void): string {
  // The revision this write is checked against: the caller's, or the one read here before the queue is.
  const expected = w.revision ?? revisionRead(ctx.root);
  let target: QueueRef;
  let level = "-";
  let at = "";
  if (w.sub === "remove" || w.sub === "undepend" || w.sub === "cancel") {
    // Taking something out needs nothing behind the reference: the task may be gone, and the item must still go.
    target = refForm(w.target, "<ref>");
  } else if (w.sub === "request") {
    target = queueRef(ctx, w.target, "<ref>");
  } else {
    target = queueRef(ctx, w.target, "<ref>");
    level = queueLevel(ctx, target.kind, target.id);
  }
  const ref = target.ref;
  if (w.kind !== "") {
    if (target.kind !== "task") throw new JigError("usage", `queue ${w.sub}: a ${w.kind} is asked of a task, not of ${ref}`);
    if (w.sub === "request") {
      // The task's state is refused before the request's presence, so a paused or closed task that still holds a request reads `failed`.
      const state = pauseStateRefusal(ctx, target.id);
      if (state !== "") throw new JigError("failed", state);
      const asked = pauseRequest(readQueueLines(ctx), target.id);
      if (asked !== undefined) throw new JigError("already-exists", `queue request: a pause of task:${target.id} is already requested, at ${asked.at}`);
      at = nowUtc(ctx.clock);
    }
  }
  const anchor = w.anchor === "" ? "" : queueRef(ctx, w.anchor, `--${w.place}`).ref;
  let on = w.on;
  if (on !== "") on = (w.sub === "depend" ? queueRef(ctx, on, "--on") : refForm(on, "--on")).ref;

  const file = queueFile(ctx);
  if (!makeDirs(paths.dirname(file))) throw new JigError("failed", `queue: cannot create ${paths.dirname(file)}`);
  const op = changeOf(w, ref, level, anchor, on, at);
  const applied = queueApply(readQueueText(ctx) ?? "", op);
  if (applied.kind === "refused") throw refusal(ctx, applied.status, w, ref, anchor, on);
  const landed = commitQueueText(ctx, applied.text, expected);
  if (landed.kind === "stale") {
    throw new JigError("stale-revision", `queue: the clone changed since revision ${expected}; read the queue again and retry`);
  }
  if (landed.kind === "failed") throw new JigError("failed", landed.why);
  if (landed.warning !== undefined) warn(landed.warning);
  // A landed write redraws the status page, which shows each task's place in the queue.
  pageFlushLater();

  const text = readQueueText(ctx) ?? "";
  if (asJson) {
    if (w.kind !== "") return requestJson(text, ref, w.kind);
    const item = queueItems(text, ref)[0];
    return `{"ref":${jsonQuote(ref)},"item":${item === undefined ? "null" : itemJson(item)}}\n`;
  }
  switch (w.sub) {
    case "request":
      return `queue: ${w.kind} of ${ref} requested at ${at}\n`;
    case "cancel":
      return `queue: ${w.kind} request of ${ref} cancelled\n`;
    case "remove":
      return `queue: ${ref} removed\n`;
    case "undepend":
      return `queue: ${ref} no longer waits for ${on}\n`;
    case "depend":
      return `queue: ${ref} waits for ${on}\n`;
    default: {
      // `_queue_item_line`
      const item = queueItems(text, ref)[0];
      if (item === undefined) throw new JigError("failed", "queue: the item is not in the queue");
      return `queue: ${item.ref} at ${item.position} on ${item.level === "-" ? "the top level" : item.level}, priority ${item.priority === "-" ? "none" : item.priority}\n`;
    }
  }
}

function changeOf(w: WriteRequest, ref: string, level: string, anchor: string, on: string, at: string): QueueOp {
  switch (w.sub) {
    case "set":
      return { op: "set", ref, level, priority: w.priority };
    case "move":
      return { op: "move", ref, level, place: w.place as "top" | "bottom" | "before" | "after", anchor };
    case "depend":
      return { op: "depend", ref, level, on, reason: w.reason };
    case "undepend":
      return { op: "undepend", ref, on };
    case "remove":
      return { op: "remove", ref };
    case "request":
      return { op: "request", ref, kind: w.kind, at, reason: w.reason };
    case "cancel":
      return { op: "cancel", ref, kind: w.kind };
  }
}
