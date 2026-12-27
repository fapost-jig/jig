// Who holds a task: `jig_checkout_taken_begin`, `jig_checkout_taken` and `jig_checkout_ago` of scripts/lib/checkout.sh.
// Read only. The newest live record of the task's taken directory holds it; a record of the caller's own session never
// counts as another's.

import type { JigCtx } from "../context.ts";
import { recordValue, takenRecordsOfTask } from "../storage/checkout.ts";
import { validTaskId } from "../storage/state-read.ts";
import { busySeconds } from "./record.ts";
import { checkoutSession } from "./session.ts";

/** What every `takenBy` call compares with, read once per command (`jig_checkout_taken_begin`). */
export interface TakenReader {
  readonly self: string;
  readonly ttl: number;
  /** The real clock, against a file's mtime. */
  readonly now: number;
  readonly ctx: JigCtx;
}

export function takenBegin(ctx: JigCtx): TakenReader {
  return { self: checkoutSession(ctx), ttl: busySeconds(ctx), now: Math.floor(Date.now() / 1000), ctx };
}

/** Another session's hold on a task; `-` stands for a key the record does not hold. */
export interface Taken {
  readonly checkout: string;
  readonly since: string;
  readonly idle: number;
  readonly command: string;
}

/** What the record `file` says of its hold, idle for `idle` seconds. */
function heldAs(file: string, idle: number): Taken {
  const key = (k: string): string => {
    const v = recordValue(file, k);
    return v !== undefined && v !== "" ? v : "-";
  };
  return { checkout: key("checkout"), since: key("since"), idle, command: key("command") };
}

/** `jig_checkout_taken <id>`: the hold of another session on task `id`, or undefined when nobody, or the caller itself, holds it. */
export function takenBy(reader: TakenReader, id: string): Taken | undefined {
  if (!validTaskId(id)) return undefined;
  const records = takenRecordsOfTask(reader.ctx, id);
  if (records === undefined) return undefined;
  let best = -1;
  let bestFile = "";
  let bestName = "";
  for (const r of records) {
    if (!validTaskId(r.name)) continue;
    const age = reader.now < r.mtime ? 0 : reader.now - r.mtime;
    if (age > reader.ttl) continue;
    if (recordValue(r.file, "ended") !== undefined) continue;
    if (r.mtime > best || (r.mtime === best && reader.self !== "" && r.name === reader.self)) {
      best = r.mtime;
      bestFile = r.file;
      bestName = r.name;
    }
  }
  if (bestFile === "") return undefined;
  if (reader.self !== "" && bestName === reader.self) return undefined;
  return heldAs(bestFile, reader.now < best ? 0 : reader.now - best);
}

/** Every live hold on task `id` but the caller's own, whichever worked it last, by the name of its record. */
export function othersOn(reader: TakenReader, id: string): Taken[] {
  if (!validTaskId(id)) return [];
  const out: Taken[] = [];
  for (const r of takenRecordsOfTask(reader.ctx, id) ?? []) {
    if (!validTaskId(r.name) || (reader.self !== "" && r.name === reader.self)) continue;
    const idle = reader.now < r.mtime ? 0 : reader.now - r.mtime;
    if (idle > reader.ttl || recordValue(r.file, "ended") !== undefined) continue;
    out.push(heldAs(r.file, idle));
  }
  return out;
}

/** `jig_checkout_ago`: "40s", "12m" or "3h"; whole units only. */
export function checkoutAgo(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.trunc(seconds / 60)}m`;
  return `${Math.trunc(seconds / 3600)}h`;
}
