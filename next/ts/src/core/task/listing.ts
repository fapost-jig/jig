// What a listing of tasks as data reads once, not once per task (`_task_list_json`, `_task_json_one`,
// `_task_list_staging_read` of scripts/lib/task.sh): the worktrees, the forge cache, the housekeeping flags that still
// stand, and on the staging flow where each task's work is, the base ref with the branches in and not in it, and which
// tasks are parked. Local reads only: no fetch, no forge.

import type { JigCtx } from "../context.ts";
import { git } from "../exec.ts";
import { baseRef } from "../git/read.ts";
import { taskFlags } from "../housekeeping/flagged.ts";
import { outputLines } from "../os/lines.ts";
import { cfg } from "../storage/config.ts";
import { readForgeCache } from "../staging/forgecache.ts";
import { parkedRead, stagingInUse, stagingStates } from "../staging/parked.ts";
import type { Parked } from "../staging/parked.ts";
import { worktrees } from "../status/world.ts";
import { taskBase } from "./current.ts";
import { stateGet } from "./read.ts";

/** The staging flow as a listing read it (`_TASK_LIST_STAGING_*`, `_TASK_LIST_BASE_REF`, `_TASK_LIST_REFS_*`, `_TASK_PARKED`). */
export interface StagingRead {
  /** The project is on a sound staging flow. */
  readonly on: boolean;
  /** The staging branch, "" off the flow. */
  readonly branch: string;
  readonly states: ReadonlyMap<string, "on" | "behind">;
  /** The ref of the project's base, "" when it has none here. */
  readonly baseRef: string;
  /** The local and origin branches the base holds, and those it does not. */
  readonly merged: ReadonlySet<string>;
  readonly unmerged: ReadonlySet<string>;
  readonly parked: ReadonlyMap<string, Parked>;
}

export interface Listing {
  /** `<branch> -> <path>` of every worktree but this checkout's. */
  readonly worktrees: ReadonlyMap<string, string>;
  /** The forge cache the objects read: the listing's own copy. */
  readonly cache: readonly string[];
  /** The forge cache the table of actions reads. */
  readonly tableCache: readonly string[];
  /** The housekeeping flags that still stand, by task. */
  readonly flags: ReadonlyMap<string, readonly string[]>;
  /** undefined where nothing of the staging flow was read (`task new --json`): the object carries none of its fields. */
  readonly staging: StagingRead | undefined;
}

const NO_STAGING: StagingRead = { on: false, branch: "", states: new Map(), baseRef: "", merged: new Set(), unmerged: new Set(), parked: new Map() };

async function refNames(ctx: JigCtx, args: readonly string[]): Promise<Set<string>> {
  const r = await git(ctx, ctx.root, args);
  return new Set(r.code === 0 ? outputLines(r.stdout).filter((l) => l !== "") : []);
}

/** `_task_list_staging_read <ids>`: off a sound staging flow nothing is read. */
export async function stagingRead(ctx: JigCtx, ids: readonly string[]): Promise<StagingRead> {
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return NO_STAGING;
  const ref = await baseRef(ctx, cfg(ctx, ctx.keys, "git.base_branch", "main"));
  let merged = new Set<string>();
  let unmerged = new Set<string>();
  if (ref !== "") {
    merged = await refNames(ctx, ["for-each-ref", "--format=%(refname)", `--merged=${ref}`, "refs/heads", "refs/remotes/origin"]);
    unmerged = await refNames(ctx, ["for-each-ref", "--format=%(refname)", `--no-merged=${ref}`, "refs/heads", "refs/remotes/origin"]);
  }
  const rows = [];
  for (const id of ids) {
    const branch = stateGet(ctx, id, "branch");
    if (branch !== "") rows.push({ id, branch, base: taskBase(ctx, id) });
  }
  const states = await stagingStates(ctx, staging, rows);
  const parked = await parkedRead(ctx, ids);
  return { on: true, branch: staging, states, baseRef: ref, merged, unmerged, parked };
}

/** What a listing of <ids> reads once: `_task_list_json`'s reads, which `_task_json_one` makes for one task. */
export async function listingRead(ctx: JigCtx, ids: readonly string[]): Promise<Listing> {
  const wts = await worktrees(ctx);
  const cache = await readForgeCache(ctx);
  const flags = taskFlags(ctx);
  const staging = await stagingRead(ctx, ids);
  return { worktrees: wts, cache, tableCache: cache, flags, staging };
}

/** A task just filed (`task new --json`): no worktree, no flag, no listing cache, nothing of the staging flow. */
export async function filedListing(ctx: JigCtx): Promise<Listing> {
  return { worktrees: new Map(), cache: [], tableCache: await readForgeCache(ctx), flags: new Map(), staging: undefined };
}
