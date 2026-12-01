// What a queue reference names and where the item belongs (`_queue_ref`, `_queue_ref_form`, `_queue_level` of
// scripts/lib/queue.sh, over `jig_task_epic`).

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { validTaskId } from "../storage/state-read.ts";
import { readRoadmap, readTaskMd } from "../storage/taskfiles.ts";
import { hasState } from "../storage/tasks.ts";
import { specEpic, specLink } from "./facts.ts";

/** A reference taken apart: `task:<id>` or `epic:<id>`. */
export interface QueueRef {
  readonly kind: "task" | "epic";
  readonly id: string;
  readonly ref: string;
}

/** `_queue_ref_form`: the grammar alone, `usage` when the text is not a reference. A bare id is a task. */
export function refForm(text: string, what: string): QueueRef {
  let kind: "task" | "epic" = "task";
  let id = text;
  if (text.startsWith("task:")) id = text.slice(5);
  else if (text.startsWith("epic:")) {
    kind = "epic";
    id = text.slice(5);
  } else if (text.includes(":")) throw new JigError("usage", `queue: ${what} is not task:<id>, epic:<id> or <id>: ${text}`);
  if (!validTaskId(id)) throw new JigError("usage", `queue: ${what} is not a valid id: ${text}`);
  return { kind, id, ref: `${kind}:${id}` };
}

/**
 * `_queue_ref`: the reference, and `not-found` when it names no task of this clone (a state file in the workspace) or no
 * epic (a spec of this checkout whose roadmap declares one).
 */
export function queueRef(ctx: JigCtx, text: string, what: string): QueueRef {
  const r = refForm(text, what);
  if (r.kind === "task") {
    if (!hasState(ctx, r.id)) throw new JigError("not-found", `queue: no task ${r.id} in this clone`);
    return r;
  }
  const roadmap = readRoadmap(ctx, r.id);
  if (roadmap === undefined) throw new JigError("not-found", `queue: no spec ${r.id} in this checkout`);
  if (specEpic(roadmap).kind !== "epic") throw new JigError("not-found", `queue: spec ${r.id} declares no epic (one Epic: line in its roadmap)`);
  return r;
}

/**
 * `_queue_level`: `-` for an epic and for a task built on no epic, `epic:<spec>` for a task built on its spec's open
 * epic. A task whose record makes that a guess (two Spec: lines, two Epic: lines) is refused. A spec this checkout does
 * not have and a finished epic put the task on the top level.
 */
export function queueLevel(ctx: JigCtx, kind: "task" | "epic", id: string): string {
  if (kind !== "task") return "-";
  const md = readTaskMd(ctx, id);
  if (md === undefined) return "-";
  const link = specLink(md);
  if (link.kind === "conflict") throw new JigError("failed", `queue: task ${id} links to more than one spec; keep one Spec: line`);
  if (link.kind === "none") return "-";
  const roadmap = readRoadmap(ctx, link.id);
  if (roadmap === undefined) return "-";
  const epic = specEpic(roadmap);
  if (epic.kind === "conflict") throw new JigError("failed", `queue: spec ${link.id} declares more than one epic; keep one Epic: line`);
  return epic.kind === "epic" && epic.state === "open" ? `epic:${link.id}` : "-";
}
