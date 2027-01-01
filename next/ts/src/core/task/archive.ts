// `jig task archive <id>` and `jig task unarchive <id>` (_task_archive_move_body, _task_archive_build,
// _task_unarchive_build and _task_unarchive_hint of scripts/lib/task.sh), their text form: a person's archive of a task
// nobody will finish now (adr-20261027-a-task-nobody-finished-is-archived-not-purged), and its return to the status it
// had. The new state is built whole and lands under one revision claim; an archived task leaves the queue, an
// unarchived live one is reminded it is not queued. Under `--json` cli/task.ts
// prints the task after the write as `task list --json` lists it (json.ts).

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { isFile } from "../storage/taskwrite.ts";
import { usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { guard, landClaimed, landState, notQueuedHint, queuePruneAfter, stateOf, stateSet, stateText, stateWithout, validRevision, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

/** `_task_archive_build <id> <reason>`: <state> archived, whole; the refusals of the move. */
function archived(id: string, state: string, day: string, reason = "manual"): string {
  const status = valueIn(state, "status");
  if (status === "archived") throw new JigError("already-archived", `task archive: task ${id} is already archived`);
  if (status !== "active" && status !== "ready" && status !== "abandoned") {
    throw new JigError("wrong-status", `task archive: task ${id} is ${status}; only an unfinished task is archived`);
  }
  let s = stateSet(state, "archived_from", status, day);
  s = stateSet(s, "archived_reason", reason, day);
  s = stateSet(s, "archived_at", day, day);
  return stateSet(s, "status", "archived", day);
}

/** `_task_unarchive_build <id>`: <state> back at the status it had; `not-archived` for a task that is not. */
function unarchived(id: string, state: string, day: string): string {
  if (valueIn(state, "status") !== "archived") throw new JigError("not-archived", `task unarchive: task ${id} is not archived`);
  let from = valueIn(state, "archived_from");
  if (from !== "active" && from !== "ready" && from !== "abandoned") from = "active";
  return stateWithout(stateSet(state, "status", from, day), ["archived_from", "archived_reason", "archived_at", "absorbed_into"], day);
}

/**
 * `_task_archive <id> <reason>`: the archive another command makes (`task merge`'s `absorbed`), checked against no
 * revision: the state built as the command builds it, moved into place, the task taken out of the queue.
 */
export async function archiveWithReason(ctx: JigCtx, id: string, reason: string, err: Say): Promise<void> {
  await guard(ctx, id, "task archive");
  const day = today(ctx.clock);
  landState(ctx, id, (t) => archived(id, t, day, reason), err);
  await queuePruneAfter(ctx, id, "task archive", err);
}

/** `jig task archive|unarchive <id> [--revision <n>]` in its text form; prints nothing on stdout. */
export async function taskArchiveMove(ctx: JigCtx, verb: "archive" | "unarchive", args: readonly string[], err: Say): Promise<void> {
  const usage = (): JigError => {
    const e = usageError(taskUsage(verb) as string);
    return new JigError("usage", e.message);
  };
  if (args.length < 1 || (args[0] as string).startsWith("-")) throw usage();
  const id = args[0] as string;
  let rev: string | undefined;
  for (let i = 1; i < args.length; ) {
    if (args[i] !== "--revision") throw usage();
    if (i + 1 >= args.length) throw new JigError("usage", `task ${verb}: --revision requires a value`);
    rev = args[i + 1] as string;
    i += 2;
  }
  if (rev === "") throw new JigError("usage", `task ${verb}: --revision is empty`);
  if (rev !== undefined && !validRevision(rev)) throw new JigError("usage", `task ${verb}: --revision is not a revision: ${rev}`);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  const expected = rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  if (!isFile(stateOf(ctx, id))) throw new JigError("not-found", `task ${verb}: unknown task: ${id}`);
  await guard(ctx, id, `task ${verb}`);
  // The state this write is made from: it must still be the one when it lands.
  const checked = stateText(ctx, id);
  const day = today(ctx.clock);
  const state = verb === "archive" ? archived(id, checked, day) : unarchived(id, checked, day);
  const from = verb === "archive" ? "" : valueIn(checked, "archived_from");
  landClaimed(ctx, id, checked, state, `task ${verb}`, expected, err);
  if (verb === "archive") await queuePruneAfter(ctx, id, "task archive", err);
  else if (from !== "abandoned") notQueuedHint(ctx, id, err);
}
