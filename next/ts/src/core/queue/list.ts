// `jig queue list`: the queue for a person, and as data (`_queue_list`, `_queue_list_json`, `_queue_item_*` of
// scripts/lib/queue.sh).

import { checkoutAgo, takenBegin, takenBy } from "../checkout/taken.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonIntOrNull, jsonQuote } from "../jsontext.ts";
import { queueFile, readQueueText } from "../storage/queue.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { queueApply, QUEUE_FORMAT } from "./apply.ts";
import type { QueueItem } from "./items.ts";
import { queueItems } from "./items.ts";

/** `_queue_taken_words`: who holds a task and since when, for a person. `-` is a key the record does not hold. */
export function takenWords(checkout: string, since: string, idle: number): string {
  let words = "taken by another session";
  if (checkout !== "-") words += ` in ${checkout}`;
  if (since !== "-") words += `, since ${since}`;
  return `${words}, last active ${checkoutAgo(idle)} ago`;
}

/** `_queue_item_begin`/`_dep`/`_end`: the object a write answers with and the listing prints for each item. */
export function itemJson(item: QueueItem): string {
  const sep = item.ref.indexOf(":");
  const kind = sep < 0 ? item.ref : item.ref.slice(0, sep);
  const id = sep < 0 ? item.ref : item.ref.slice(sep + 1);
  const level = item.level === "-" ? "null" : jsonQuote(item.level);
  const deps = item.waits.map((w) => `{"on":${jsonQuote(w.on)},"reason":${jsonQuote(w.reason)}}`).join(",");
  return `{"ref":${jsonQuote(item.ref)},"kind":${jsonQuote(kind)},"id":${jsonQuote(id)},"level":${level},"position":${jsonIntOrNull(item.position)},"priority":${jsonIntOrNull(item.priority)},"depends_on":[${deps}]}`;
}

/** The queue in the writer's canonical order (`Q_OP=read _queue_apply`), or `die` when it is of another format. */
function canonicalQueue(ctx: JigCtx): { text: string } | { empty: true } {
  const text = readQueueText(ctx);
  if (text === undefined) return { empty: true };
  const applied = queueApply(text, { op: "read" });
  if (applied.kind === "refused") throw new JigError("failed", `queue: ${queueFile(ctx)} is in another format than this jig reads (${QUEUE_FORMAT}); upgrade jig`);
  return { text: applied.text };
}

/** `jig queue list [--json]` after the arguments were checked and the project is known to be initialised. */
export function queueList(ctx: JigCtx, asJson: boolean): string {
  const canonical = canonicalQueue(ctx);
  if ("empty" in canonical) return asJson ? '{"items":[]}\n' : "queue: empty\n";
  const items = queueItems(canonical.text);
  if (asJson) return `{"items":[${items.map(itemJson).join(",")}]}\n`;
  // Who holds each active task, the same answer `jig queue next` skips a task by.
  const reader = takenBegin(ctx);
  const taken = new Map<string, string>();
  for (const item of items) {
    if (!item.ref.startsWith("task:")) continue;
    const id = item.ref.slice(5);
    if (!validTaskId(id) || !hasState(ctx, id)) continue;
    if (readStateValue(ctx, id, "status") !== "active") continue;
    const t = takenBy(reader, id);
    if (t !== undefined) taken.set(item.ref, takenWords(t.checkout, t.since, t.idle));
  }
  return listText(items, taken);
}

/** The awk of `_queue_list`: the top level in order, each epic's tasks indented under it, then the levels no item stands for. */
export function listText(items: readonly QueueItem[], taken: ReadonlyMap<string, string>): string {
  if (items.length === 0) return "queue: empty\n";
  let out = "";
  const show = (item: QueueItem, indent: string): void => {
    out += `${indent}${item.ref}  ${item.priority === "-" ? "-" : `P${item.priority}`}\n`;
    const words = taken.get(item.ref);
    if (words !== undefined) out += `${indent}    ${words}\n`;
    for (const w of item.waits) out += `${indent}    waits for ${w.on}: ${w.reason}\n`;
  };
  const queued = new Set(items.map((i) => i.ref));
  for (const item of items) {
    if (item.level !== "-") continue;
    show(item, "");
    for (const k of items) if (k.level === item.ref) show(k, "  ");
  }
  const head = new Set<string>();
  for (const item of items) {
    if (item.level === "-" || queued.has(item.level) || head.has(item.level)) continue;
    head.add(item.level);
    out += `${item.level}  (not queued)\n`;
    for (const k of items) if (k.level === item.level) show(k, "  ");
  }
  return out;
}
