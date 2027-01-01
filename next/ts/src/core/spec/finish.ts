// How an epic is finished by a task cut from the epic whose base is the base branch: on the staging flow it ships to
// staging, is tested there and is promoted as any task is, and `jig spec ship` opens no final pull request of its own
// (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task); on the direct flow `jig spec ship`
// from its branch opens it. Both flows ask the check of an epic's finish, defined here and kept in core/task
// (adr-20261216-an-epic-is-finished-only-over-reviewed-work).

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

/** What an epic's finish asks of the audit core/task keeps (core/task/epic-audit.ts): the epic, where it is finished from and over what. */
export interface EpicFinishAsk {
  readonly spec: string;
  readonly epic: string;
  /** The commit whose work is audited, as git names it: `HEAD`. */
  readonly head: string;
  /** The freshest default branch the epic's work is counted from. */
  readonly baseRef: string;
  /** The branch checked out: a finishing task's, or the epic's or one cut from it. */
  readonly here: string;
  /** `finish` is `jig spec epic --finish`; `ship` is `jig spec ship`'s final pull request, which also holds a finishing task's gates. */
  readonly step: "finish" | "ship";
  /** The finishing task, when a caller knows it better than the branch does (`jig task ship`). */
  readonly finishing?: string;
  /** Where the finishing task's `hooks.ship` say what they say, at the `ship` step. */
  readonly say?: (t: string) => void;
}

/**
 * The check an epic's finish runs, handed to `jig spec epic` and `jig spec ship` by cli/spec.ts (as `issueFromId` is):
 * core/spec takes helpers from core/task but not a task's route, whose gates the check runs. "" to go on, else the
 * refusal that names what is missing (adr-20261216-an-epic-is-finished-only-over-reviewed-work).
 */
export type EpicFinishCheck = (ctx: JigCtx, ask: EpicFinishAsk) => Promise<string>;

/**
 * The finishing task's share of `jig spec ship` on the direct flow, handed in by cli/spec.ts: a P0 or P1 recorded refuses it
 * (on `finish/<id>` the task is the one whose `finishes_epic` is <epic>), its P2/P3 still open are
 * deferred, as `task ship` defers them, and the `Deferred findings:` lines of its ledger come back ([] without a finishing
 * task on <here>) (adr-20261217-only-p0-and-p1-block-a-ship).
 */
export type FinishingDeferral = (ctx: JigCtx, here: string, say: (t: string) => void, epic: string) => Promise<string[]>;

/** The live task that finishes <epic>, by its `finishes_epic` key, or "". */
export function taskFinishing(ctx: JigCtx, epic: string): string {
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status");
    if ((status === "active" || status === "ready") && readStateValue(ctx, id, "finishes_epic") === epic) return id;
  }
  return "";
}

/** The task of this checkout that is on <here> and goes into the base branch, or "". */
export function finishingTask(ctx: JigCtx, here: string): string {
  const def = baseBranch(ctx);
  if (here === def) return "";
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status");
    if ((status === "active" || status === "ready") && readStateValue(ctx, id, "branch") === here && taskBase(ctx, id) === def && (readStateValue(ctx, id, "branch_adopted") ?? "") === "") return id;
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
