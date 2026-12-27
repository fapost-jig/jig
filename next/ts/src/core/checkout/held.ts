// Whether another task may take this checkout's HEAD (adr-20261227-a-pause-frees-the-checkout): the one question `jig task
// start`, `jig checkout task` and the `checkout held by:` line of `jig status` ask, so what the report says is what the
// commands do. Read only.

import type { JigCtx } from "../context.ts";
import { currentBranch } from "../git/read.ts";
import { cfgBool } from "../housekeeping/branches.ts";
import { parkedIds } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { checkoutOccupants } from "./occupants.ts";
import type { Occupant } from "./occupants.ts";

/** `_task_parked_ids_here`: on the staging flow, the tasks parked on the branch checked out here. */
async function parkedHere(ctx: JigCtx): Promise<Set<string>> {
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return new Set();
  const here = (await currentBranch(ctx)) ?? "";
  if (here === "") return new Set();
  const ids = taskIdsWithState(ctx).filter((id) => validTaskId(id) && readStateValue(ctx, id, "branch") === here && readStateValue(ctx, id, "status") === "ready");
  if (ids.length === 0) return new Set();
  return parkedIds(ctx, ids);
}

/**
 * The tasks that hold this checkout against `id` ("" for any other task). None where the project works on one branch by
 * choice (`git.branch_per_task: false`): a start there moves no HEAD.
 */
export async function checkoutHolders(ctx: JigCtx, id: string): Promise<Occupant[]> {
  if (!cfgBool(ctx, "git.branch_per_task", true)) return [];
  return checkoutOccupants(ctx, id, await parkedHere(ctx));
}
