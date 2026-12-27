// `jig checkout task <id>`: this checkout back on the branch of a task that was set aside, the pair of `jig checkout base`
// (adr-20261227-a-pause-frees-the-checkout). HEAD moves and nothing else does: the task's state is left as it is, its stash is
// left for `jig task resume`, nothing is fetched and nothing is forced. Every refusal comes before HEAD moves. Also here: where a
// task's branch is, seen from this checkout, which `jig task resume` says.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { currentBranch, headNow } from "../git/read.ts";
import { taskWorktrees, worktreeFor, worktreeTask } from "../housekeeping/worktree.ts";
import { cloneRoot } from "../storage/revision.ts";
import { physicalDir } from "../storage/status.ts";
import { validTaskId } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { stateGet } from "../task/read.ts";
import { recordChanged } from "../task/written.ts";
import { checkoutHolders } from "./held.ts";
import { verifyHere } from "./leave.ts";

export const CHECKOUT_TASK_USAGE = "usage: jig checkout task <id>";

const VERB = "checkout task";

/** Where the branch of a task is, seen from this checkout. */
export interface Place {
  /** The branch checked out here, "" when HEAD is detached. */
  readonly here: string;
  /** The task's branch. */
  readonly branch: string;
  /** The checkout that has the task's branch out, "" when none does. */
  readonly path: string;
  /** Whether that is this checkout. */
  readonly ready: boolean;
  /** The other task Jig made this checkout for, a worktree, "" when there is none. */
  readonly owner: string;
}

/** The place of `branch`, the branch of task `id`. */
export async function placeOf(ctx: JigCtx, id: string, branch: string): Promise<Place> {
  const here = (await currentBranch(ctx)) ?? "";
  const ready = here === branch;
  const path = ready ? (physicalDir(ctx.root) ?? ctx.root) : worktreeFor(branch, await taskWorktrees(ctx));
  const owner = worktreeTask(ctx);
  return { here, branch, path, ready, owner: owner === id ? "" : owner };
}

/** The words after "switch to <branch> first": the command, where it would not refuse to begin with. */
export const returnHint = (id: string, p: Place): string => (p.owner === "" && p.here !== "" ? `: jig checkout task ${id}` : "");

/** What `jig task resume` says of a checkout that is not on the task's branch, or "" when it is. */
export function placeLine(id: string, p: Place): string {
  if (p.ready) return "";
  if (p.path !== "") return `checkout: ${p.branch} is checked out in ${p.path}; work on it there\n`;
  const hint = returnHint(id, p);
  return `checkout: this checkout is on ${p.here === "" ? "no branch" : p.here}, not on ${p.branch}${hint === "" ? "" : `; to work on it here${hint}`}\n`;
}

const NAMED = 5;

/** The refusal over what `git status` lists, the files named; undefined for a clean tree. */
async function dirtyRefusal(ctx: JigCtx): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["status", "--porcelain"]);
  if (r.code !== 0) return "cannot read the state of this checkout (git status failed)";
  const lines = text(r.stdout).split("\n").filter((l) => l !== "");
  if (lines.length === 0) return undefined;
  const names = lines.slice(0, NAMED).map((l) => l.slice(3));
  const more = lines.length > NAMED ? ` and ${lines.length - NAMED} more` : "";
  const loose = lines.some((l) => l.startsWith("??"))
    ? "; an untracked file may be another task's, left by its pause: `jig task pause --stash` of the task here would take it into this task's stash"
    : "";
  return `this checkout has uncommitted files: ${names.join(", ")}${more}; commit them or set them aside first${loose}`;
}

export async function checkoutTask(project: () => Promise<JigCtx>, args: readonly string[], err: (t: string) => void): Promise<string> {
  const id = args[0];
  if (id === undefined || id.startsWith("-")) throw new JigError("usage", CHECKOUT_TASK_USAGE);
  if (args.length > 1) throw new JigError("usage", `${VERB}: unexpected argument: ${args[1]}; ${CHECKOUT_TASK_USAGE}`);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  const ctx = await project();
  if (!hasState(ctx, id)) throw new JigError("not-found", `${VERB}: unknown task: ${id}`);
  const refuse = (why: string): JigError => die(`${VERB}: ${why}`);

  const status = stateGet(ctx, id, "status");
  if (status === "consolidated" || status === "abandoned" || status === "archived") throw refuse(`${id} is ${status}; its branch is not worked on any more`);
  const branch = stateGet(ctx, id, "branch");
  if (branch === "" || stateGet(ctx, id, "base_commit") === "") throw refuse(`${id} is not started; begin it with jig task start ${id}`);
  const place = await placeOf(ctx, id, branch);
  if (place.ready) return `checkout: this checkout is on ${branch} already\n`;
  if (place.owner !== "") throw refuse(`this checkout is the worktree of task ${place.owner}; run it in the main checkout: ${cloneRoot(ctx.root)}`);
  if (place.path !== "") throw refuse(`${branch} is checked out in ${place.path}; work on ${id} there`);
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code !== 0) throw refuse(`there is no branch ${branch} in this clone`);
  if (place.here === "") throw refuse("HEAD is detached, and its commits may be on no branch; put it on a branch first");
  const dirty = await dirtyRefusal(ctx);
  if (dirty !== undefined) throw refuse(dirty);
  if (verifyHere(ctx)) throw refuse("`jig verify` is running in this checkout, and a switch would change the files under it; wait until it ends");
  const holder = (await checkoutHolders(ctx, id))[0];
  if (holder !== undefined) {
    throw refuse(`this checkout is in use: ${holder.why}; if nobody is working on it: jig task pause ${holder.name}`);
  }

  // HEAD read again right before git is asked: another session may have moved it since the guards looked.
  const now = await headNow(ctx);
  if (now !== place.here) throw refuse(`this checkout is on ${now === "" ? "no branch" : now}, not on ${place.here}, any more; look again and retry`);
  const sw = await git(ctx, ctx.root, ["switch", "--quiet", "--no-guess", branch]);
  if (sw.code !== 0) throw refuse(`git cannot switch to ${branch}: ${text(sw.stderr).trim()}`);
  recordChanged(ctx, err);
  const next = stateGet(ctx, id, "paused") === "true" ? `${id} is paused; make it current with jig task resume ${id}\n` : "";
  return `checkout: switched from ${place.here} to ${branch}\n${next}`;
}
