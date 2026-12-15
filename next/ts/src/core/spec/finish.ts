// How an epic is finished on the staging flow (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-
// finishing-task): by a task cut from the epic whose base is the base branch, so that it ships to staging, is tested there
// and is promoted as any task is. `jig spec ship` then opens no final pull request of its own.

import type { JigCtx } from "../context.ts";
import { cfg } from "../storage/config.ts";
import { configValue } from "../storage/flat.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { taskBase } from "../task/current.ts";
import { baseRef, showPath } from "./git.ts";
import { AI_DIR, baseBranch } from "./project.ts";

/** What to do with an epic that changes the project's git flow. */
export const FLOW_FIRST = "Change the git flow in a task of its own, cut from the base branch, and merge the base into the epic once it is there.";

/** The task of this checkout that is on <here> and goes into the base branch, or "". */
export function finishingTask(ctx: JigCtx, here: string): string {
  const def = baseBranch(ctx);
  if (here === def) return "";
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status");
    if ((status === "active" || status === "ready") && readStateValue(ctx, id, "branch") === here && taskBase(ctx, id) === def) return id;
  }
  return "";
}

/**
 * Whether an epic is finished here by a task, and what to do next: "" on the direct flow, where `jig spec ship` opens the
 * final pull request. <step> `finish` is also "" on the finishing task's own branch, the one place `--finish` runs. The flow
 * is read as written, so a fault in the other flow settings never sends an epic past staging; nor does an epic that changes
 * the flow itself, which is refused either way.
 */
export async function finishByTask(ctx: JigCtx, step: "finish" | "ship", id: string, epic: string, here: string): Promise<string> {
  const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
  const base = baseBranch(ctx);
  const committed = await showPath(ctx, await baseRef(ctx, base), ".ai/config.yaml");
  const its = committed === undefined ? flow : configValue(committed, "git.flow") || "direct";
  if (flow !== its && (flow === "staging" || its === "staging")) return `${epic} has git.flow: ${flow}, and ${base} has ${its}. ${FLOW_FIRST}`;
  if (flow !== "staging") return "";
  const task = finishingTask(ctx, here);
  if (task !== "" && step === "finish") return "";
  const why = `on the staging flow ${epic} reaches ${baseBranch(ctx)} through ${cfg(ctx, ctx.keys, "git.staging_branch", "") || "the staging branch"}, as a task`;
  if (task !== "") return `${why}; ship this branch with \`jig task ship ${task} --message-file <file>\``;
  return (
    `${why}. File one whose task.md has the line \`Spec: ${AI_DIR}/specs/${id}/\`, start it with \`jig task start <id> --finish-epic\`, ` +
    `and on its branch run \`jig spec epic ${id} --finish\`, then \`jig task ship <id>\``
  );
}
