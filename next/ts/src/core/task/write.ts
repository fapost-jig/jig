// What the writes of a task's lifecycle share (scripts/lib/task.sh): a state file rewritten with a key set or keys
// dropped (`_task_state_set_into`, `_task_state_without_into`, `_task_rewrite_state`, `_task_rewrite_state_remove`),
// the claim of the clone revision a checked write lands under (`_task_claim_or_refuse`), the finished task taken out
// of the queue (`_task_queue_prune`, which bash runs as a nested `jig queue prune --json`) and the reminder for a live
// task that is not queued (`_task_not_queued_hint`).
//
// A state is changed under the task's lock (storage/taskchange.ts): an edit is given the state as it is then, and reads what
// it decides on from that text.
//
// Every landed write raises the clone's revision and marks the status page, as `jig_record_changed` does right after it.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { queuePlace } from "../queue/read.ts";
import { queuePrune } from "../queue/prune.ts";
import { lines, stateValue, trimStart } from "../storage/flat.ts";
import { queueFile, readQueueLines } from "../storage/queue.ts";
import { revisionBump, revisionClaim, revisionDir } from "../storage/revision.ts";
import { changeTask, warnTo } from "../storage/taskchange.ts";
import { isFile, readText } from "../storage/taskwrite.ts";
import { pageDirty } from "../status/dirty.ts";
import { workspaceDir } from "./read.ts";
import { workspaceRoot } from "./workspace.ts";

/** Where a write's message goes: standard error. */
export type Say = (text: string) => void;

/** `jig_info`: a line on stderr unless JIG_QUIET is set. */
export function info(ctx: Pick<JigCtx, "env">, err: Say, text: string): void {
  if ((ctx.env["JIG_QUIET"] ?? "") === "") err(`jig: ${text}\n`);
}

/** `jig_warn`. */
export function warn(err: Say, text: string): void {
  err(`jig: warning: ${text}\n`);
}

/**
 * `_task_state_set_into`: the state with `key` set and `updated_at` refreshed — every line of the key rewritten in place,
 * a key that is not there put before the first `created_at:` line, or last. (storage/state.ts has the same writer
 * behind its schema; this one takes no schema, so the port's task writes run without the schema library.)
 */
export function stateSet(text: string, key: string, value: string, day: string): string {
  // A read takes the blanks after the colon off (storage/flat.ts), so they are not written: what is written is what is read.
  // writeTaskState (storage/state.ts) refuses such a value instead.
  value = trimStart(value);
  const out: string[] = [];
  let done = false;
  for (const line of lines(text)) {
    if (line.startsWith(`${key}:`)) {
      out.push(`${key}: ${value}`);
      done = true;
    } else if (!done && line.startsWith("created_at:")) {
      out.push(`${key}: ${value}`, line);
      done = true;
    } else if (line.startsWith("updated_at:")) out.push(`updated_at: ${day}`);
    else out.push(line);
  }
  if (!done) out.push(`${key}: ${value}`);
  return out.map((l) => `${l}\n`).join("");
}

/** `_task_state_without_into`: the state without every line of the keys, `updated_at` refreshed. */
export function stateWithout(text: string, keys: readonly string[], day: string): string {
  const out: string[] = [];
  for (const line of lines(text)) {
    const colon = line.indexOf(":");
    if (colon >= 0 && keys.includes(line.slice(0, colon))) continue;
    out.push(line.startsWith("updated_at:") ? `updated_at: ${day}` : line);
  }
  return out.map((l) => `${l}\n`).join("");
}

/** A key of a state's text, "" when it has none. */
export function valueIn(text: string, key: string): string {
  return stateValue(text, key) ?? "";
}

/** The state file of a task, as `task_dir` builds its path. */
export function stateOf(ctx: Pick<JigCtx, "root">, id: string): string {
  return paths.join(workspaceDir(ctx, id), "state");
}

/** The state's text; empty when it cannot be read, as awk reads a missing file. */
export function stateText(ctx: Pick<JigCtx, "root">, id: string): string {
  return readText(stateOf(ctx, id)) ?? "";
}

/** An edit of the state: the state as it is now in, the new one out, undefined to leave it; throws to refuse. */
export type StateEdit = (text: string) => string | undefined;

/**
 * The state read again under the task's lock, edited and put in place, then `jig_record_changed`. `refuseAs` names a command
 * that has done nothing yet (storage/taskchange.ts). False when the edit left the state as it was.
 */
export function landState(ctx: JigCtx, id: string, edit: StateEdit, err: Say, refuseAs?: string): boolean {
  const written = changeTask(ctx, id, { refuse: refuseAs, warn: warnTo(err) }, (e) => {
    const next = edit(e.read("state") ?? "");
    if (next === undefined) return false;
    e.put("state", next);
    return true;
  });
  if (written) recordChanged(ctx, err);
  return written;
}

/** `jig_record_changed`: raise the clone's revision and mark the status page; a revision that cannot be raised is a warning. */
export function recordChanged(ctx: JigCtx, err: Say): void {
  const r = revisionBump(ctx.root, ctx.clock);
  if (r.warning !== undefined) warn(err, r.warning);
  pageDirty();
}

/** `_task_guard_dir`: the workspace check of a low-level writer, naming the running subcommand. */
export async function guard(ctx: JigCtx, id: string, verb: string): Promise<void> {
  await workspaceRoot(ctx, id, verb);
}

/** `_task_rewrite_state`: one key set, as one write. */
export async function rewriteState(ctx: JigCtx, id: string, verb: string, key: string, value: string, err: Say): Promise<void> {
  await guard(ctx, id, verb);
  const day = today(ctx.clock);
  landState(ctx, id, (t) => stateSet(t, key, value, day), err);
}

/** `_task_rewrite_state_remove`: one key dropped, as one write (a missing key still refreshes `updated_at`). */
export async function rewriteStateRemove(ctx: JigCtx, id: string, verb: string, key: string, err: Say): Promise<void> {
  await guard(ctx, id, verb);
  const day = today(ctx.clock);
  landState(ctx, id, (t) => stateWithout(t, [key], day), err);
}

/**
 * A state write checked against a revision: `text` was built from `checked`, the state the command looked at. Under the
 * task's lock the state must still be that one; the new one is written beside it (a write that cannot be made refuses
 * before anything is claimed), the revision claimed, and only then is the file moved into place. `claimed` runs in between.
 */
export function landClaimed(ctx: JigCtx, id: string, checked: string, text: string, who: string, expected: number, err: Say, claimed?: () => void): void {
  changeTask(ctx, id, { refuse: who, warn: warnTo(err) }, (e) => {
    if ((e.read("state") ?? "") !== checked) throw stale(who, expected);
    e.put("state", text, () => {
      claimOrRefuse(ctx, who, expected);
      claimed?.();
    });
  });
  recordChanged(ctx, err);
}

function stale(who: string, expected: number): JigError {
  return new JigError("stale-revision", `${who}: the clone changed since revision ${expected}; read again and retry`);
}

/** `_task_claim_or_refuse <who> <expected>`: claim the revision above `expected`, or refuse. */
export function claimOrRefuse(ctx: JigCtx, who: string, expected: number): void {
  switch (revisionClaim(ctx.root, ctx.clock, expected)) {
    case "claimed":
      return;
    case "stale":
      throw stale(who, expected);
    default:
      throw die(`${who}: cannot claim the clone revision in ${revisionDir(ctx.root)}`);
  }
}

/**
 * `_task_queue_prune <id> <verb>`: take the finished tasks out of the queue, best effort. A stale revision is another
 * write landing in between: up to three tries. Nothing is asked of a clone with no queue.
 */
export async function queuePruneAfter(ctx: JigCtx, id: string, verb: string, err: Say): Promise<void> {
  if (!isFile(queueFile(ctx))) return;
  let tries = 0;
  for (;;) {
    let out: string;
    try {
      out = await queuePrune(ctx, { dryRun: false, revision: undefined }, true, () => undefined);
    } catch (e) {
      if (!(e instanceof JigError) || e.code !== "stale-revision") {
        warn(err, `${verb}: ${id} stays in the queue; take it out with jig queue prune`);
        return;
      }
      tries++;
      if (tries >= 3) {
        warn(err, `${verb}: the queue kept changing; ${id} stays in it — jig queue prune`);
        return;
      }
      continue;
    }
    if (out.includes(`"ref":"task:${id}","status"`)) info(ctx, err, `${verb}: task:${id} left the queue`);
    return;
  }
}

/** `_task_not_queued_hint`: the reminder for a live task that is not in the queue. */
export function notQueuedHint(ctx: JigCtx, id: string, err: Say): void {
  if (queuePlace(readQueueLines(ctx), id) !== undefined) return;
  info(ctx, err, `not queued: ${id} — jig queue set ${id} --priority <0-5>; the scale is in the jig-task skill`);
}

/** `_task_finding_valid_field`: one line, no tab. */
export function validField(v: string): boolean {
  return !/[\n\t]/.test(v);
}

/** `jig_revision_valid`. */
export function validRevision(v: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(v);
}
