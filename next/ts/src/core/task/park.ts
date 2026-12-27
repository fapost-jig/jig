// `jig task park <id>`: a task taken back from parking for a fix (`jig task resume`) waits at the staging branch again, its fix
// having got there by other hands than `jig task ship` (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-
// status). The person, or their agent, says the fix is done; what Jig can check of it in git it checks, from this clone and with
// no network. The one thing written is `park_resumed_at`, removed, and parking is derived from git as ever. Also here: what a
// refused `jig task start` can say of the task that holds the checkout.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { placeOf } from "../checkout/task.ts";
import { git, text } from "../exec.ts";
import { worktreeTask } from "../housekeeping/worktree.ts";
import { parkedOnceDone, stagingInUse, stagingStates } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { taskBase } from "./current.ts";
import { stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { guard, rewriteStateRemove } from "./write.ts";
import type { Say } from "./write.ts";

const VERB = "task park";

/** Whether all of the task's own work is on origin's staging branch as last fetched; undefined off the staging flow. */
async function allOnStaging(ctx: JigCtx, id: string): Promise<{ staging: string; all: boolean } | undefined> {
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return undefined;
  const branch = stateGet(ctx, id, "branch");
  return { staging, all: (await stagingStates(ctx, staging, [{ id, branch, base: taskBase(ctx, id) }])).get(id) === "on" };
}

/** Why `jig task park` refuses this task, or "": the one guard the command and the refusal that offers it both ask. */
export async function parkRefusal(ctx: JigCtx, id: string): Promise<string> {
  if (stateGet(ctx, id, "park_resumed_at") === "") return `${id} was not taken back from parking for a fix; there is nothing to end`;
  if (stateGet(ctx, id, "autopilot") === "on") return `its autopilot run is on; end it first: jig task autopilot ${id} end --reason "<how it ended>"`;
  const status = stateGet(ctx, id, "status");
  if (status !== "ready") return `${id} is ${status}; run jig verify, then jig task set ${id} status ready`;
  const branch = stateGet(ctx, id, "branch");
  const where = (await placeOf(ctx, id, branch)).path;
  if (where !== "") {
    const r = await git(ctx, where, ["status", "--porcelain"]);
    if (r.code !== 0) return `cannot read the state of ${where} (git status failed)`;
    const n = text(r.stdout).split("\n").filter((l) => l !== "").length;
    if (n > 0) return `${n} uncommitted file(s) in ${where}, where ${branch} is checked out; commit and land them, or take them away`;
  }
  if ((await parkedOnceDone(ctx, id)) === "signal") return "";
  const on = await allOnStaging(ctx, id);
  if (on === undefined) return "this project has no staging branch in use; no task is parked";
  if (!on.all) return `not all of the work of ${id} is on origin/${on.staging} as last fetched; land the fix, git fetch, then run it again`;
  const base = taskBase(ctx, id);
  const main = cfg(ctx, ctx.keys, "git.base_branch", "main");
  return base === main ? `the work of ${id} is on its way into ${base} already; it does not wait at ${on.staging}` : `${id} goes into ${base}; only a task that goes into ${main} waits at ${on.staging}`;
}

/** What is known of a task that holds a checkout, and the ways to free it, for a refusal to print. */
export async function holderWords(ctx: JigCtx, id: string): Promise<string> {
  const facts = [stateGet(ctx, id, "status")];
  if (stateGet(ctx, id, "paused") === "true") facts.push("paused");
  const resumed = stateGet(ctx, id, "park_resumed_at") !== "";
  if (resumed) facts.push("taken back for a fix");
  const on = await allOnStaging(ctx, id);
  if (on !== undefined) facts.push(`${on.all ? "all" : "not all"} of its work on origin/${on.staging} as last fetched`);
  // Its own worktree is the task's while it is open (core/checkout/occupants.ts): neither command is a way out there.
  if (worktreeTask(ctx) === id) return `${id} is ${facts.join(", ")}`;
  const park = resumed && (await parkRefusal(ctx, id)) === "" ? `if its fix is done: jig task park ${id}; ` : "";
  return `${id} is ${facts.join(", ")}; ${park}if nobody is working on it: jig task pause ${id}`;
}

/** `jig task park <id>`; what it prints on stdout. */
export async function taskPark(ctx: JigCtx, args: readonly string[], err: Say): Promise<string> {
  const id = args[0];
  if (id === undefined || id.startsWith("-")) throw usageError(taskUsage("park") as string);
  if (args.length > 1) throw new JigError("usage", `${VERB}: unknown argument: ${args[1]}`);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  if (!hasState(ctx, id)) throw new JigError("not-found", `${VERB}: unknown task: ${id}`);
  await guard(ctx, id, VERB);
  const refusal = await parkRefusal(ctx, id);
  if (refusal !== "") throw die(`${VERB}: ${refusal}`);
  await rewriteStateRemove(ctx, id, VERB, "park_resumed_at", err);
  return `${VERB}: ${id} waits at staging again: all of its work is on it\n`;
}
