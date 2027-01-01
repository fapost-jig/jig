// What every writer of a task's workspace does once its write landed: `jig_record_changed` (the clone's revision
// raised, the status page marked) and `_task_touch_state` (a write that changed the workspace without changing a key
// of the state still refreshes its `updated_at`: the text to write, in the same entry as what changed).

import type { Ctx } from "../context.ts";
import { pageDirty } from "../status/dirty.ts";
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

/** `_task_touch_state`: every `updated_at:` line of a state rewritten to `day`, the rest as it is. */
export function touched(state: string, day: string): string {
  return awkRecords(state)
    .map((l) => (l.startsWith("updated_at:") ? `updated_at: ${day}\n` : `${l}\n`))
    .join("");
}
