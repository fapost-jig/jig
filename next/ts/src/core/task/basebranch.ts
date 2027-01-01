// Which branch is the base branch for a pull request that goes into <into>. `git.base_branch` is read from the checkout, so a
// branch that renames it would decide by that which rules its own way in is held to: the branch the pull request goes into
// is asked too, and so is the config the task started on, which still names the base of a task whose base was renamed since.
// Used by `jig task ship` and `jig task merge-pr`.

import type { JigCtx } from "../context.ts";
import { baseRef, mergeBase, showPath } from "../git/refs.ts";
import { cfg } from "../storage/config.ts";
import { configValue } from "../storage/flat.ts";

/**
 * `git.base_branch` as <into>'s config names it (`main` when the config does not). Where <into> has no config, the one at
 * the fork point of <head> from it; where neither has one, this checkout's.
 */
export async function namedBase(ctx: JigCtx, into: string, head = "HEAD"): Promise<string> {
  const ref = await baseRef(ctx, into);
  let config = ref === "" ? undefined : await showPath(ctx, ref, ".ai/config.yaml");
  if (config === undefined && ref !== "") {
    const fork = await mergeBase(ctx, head, ref);
    if (fork !== "") config = await showPath(ctx, fork, ".ai/config.yaml");
  }
  return config === undefined ? cfg(ctx, ctx.keys, "git.base_branch", "main") : configValue(config, "git.base_branch") || "main";
}

/** Whether <into> is the base branch by this checkout or by <into> itself: a rename on either side does not take it past staging. */
export async function isBase(ctx: JigCtx, into: string, head = "HEAD"): Promise<boolean> {
  return into === cfg(ctx, ctx.keys, "git.base_branch", "main") || into === (await namedBase(ctx, into, head));
}

/**
 * Whether <into> is the base branch, or was when the task started: the config at <fork>, its `base_commit`, named it. A
 * rename made since leaves the task with the old name, and its work is no less unlanded.
 */
export async function isOrWasBase(ctx: JigCtx, into: string, fork: string, head = "HEAD"): Promise<boolean> {
  if (await isBase(ctx, into, head)) return true;
  const config = fork === "" ? undefined : await showPath(ctx, fork, ".ai/config.yaml");
  return config !== undefined && into === (configValue(config, "git.base_branch") || "main");
}

/** Why a ship leaves the merge of a pull request into <base> to the human on the staging flow; `merge-pr` says the same. */
export const promotionWords = (base: string): string => `on the staging flow a pull request into ${base} is a promotion, and what this ship adds was not on the staging branch; merging it is the human's`;

/**
 * Whether merging the pull request of <head> into <into> is the human's: <into> is on the staging flow and is or was the base
 * branch, and <head> did not change the flow itself. Judged by the two branches, since `merge-pr` runs from any checkout; a
 * head this clone lacks is held.
 */
export async function mergeIsHumans(ctx: JigCtx, into: string, head: string, fork: string): Promise<boolean> {
  const ref = await baseRef(ctx, into);
  const target = ref === "" ? undefined : await showPath(ctx, ref, ".ai/config.yaml");
  if (target === undefined || configValue(target, "git.flow") !== "staging") return false;
  const flowOf = (config: string): string => `${configValue(config, "git.flow") || "direct"} ${configValue(config, "git.staging_branch")}`;
  const mine = await showPath(ctx, head, ".ai/config.yaml");
  const from = await mergeBase(ctx, head, ref);
  const before = from === "" ? undefined : await showPath(ctx, from, ".ai/config.yaml");
  if (mine !== undefined && before !== undefined && flowOf(mine) !== flowOf(before)) return false;
  return isOrWasBase(ctx, into, fork, head);
}
