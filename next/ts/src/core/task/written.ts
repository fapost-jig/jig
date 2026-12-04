// What every writer of a task's workspace does once its write landed: `jig_record_changed` (the clone's revision
// raised, the status page marked) and `_task_touch_state` (a write that changed the workspace without changing a key
// of the state still refreshes its `updated_at`).

import type { Ctx } from "../context.ts";
import { today } from "../clock.ts";
import { paths } from "../os/paths.ts";
import { pageDirty } from "../status/dirty.ts";
import { isFile, readText, replaceTaskFile } from "../storage/taskfiles.ts";
import { revisionBump } from "../storage/revision.ts";

/** The records `awk` reads from a file's text: its lines, the last one whether or not a newline ends it. */
export function awkRecords(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** `jig_record_changed`: a Jig write landed. The status page's redraw waits for the status port. */
export function recordChanged(ctx: Pick<Ctx, "root" | "clock">, err: (t: string) => void): void {
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  if (!raised.raised && raised.warning !== undefined) err(`jig: warning: ${raised.warning}\n`);
}

/**
 * `_task_touch_state <dir>`: every `updated_at:` line of the state in the (already guarded) workspace `dir` rewritten
 * to today, the rest as it is; nothing when the state is gone.
 */
export function touchState(ctx: Pick<Ctx, "root" | "clock">, dir: string, err: (t: string) => void): void {
  const file = paths.join(dir, "state");
  if (!isFile(file)) return;
  const text = readText(file) ?? "";
  const day = today(ctx.clock);
  const out = awkRecords(text).map((l) => (l.startsWith("updated_at:") ? `updated_at: ${day}\n` : `${l}\n`));
  replaceTaskFile(file, out.join(""));
  recordChanged(ctx, err);
}
