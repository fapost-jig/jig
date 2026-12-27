// What a pause says of the checkout it leaves (adr-20261227-a-pause-frees-the-checkout): the same words whether a person paused the
// task or a stage honoured a request for it (pause.ts, pause-request.ts, core/context/resolve.ts).

import { checkoutHolders } from "../checkout/held.ts";
import { verifyHere } from "../checkout/leave.ts";
import { checkoutAgo, othersOn, takenBegin } from "../checkout/taken.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { currentBranch } from "../git/read.ts";
import { cfgBool } from "../housekeeping/branches.ts";
import { worktreeTask } from "../housekeeping/worktree.ts";
import { cloneRoot } from "../storage/revision.ts";
import { stateGet } from "./read.ts";
import { warn } from "./write.ts";
import type { Say } from "./write.ts";

/**
 * What a pause says of the checkout that is on the task's branch: the first thing that keeps another task from starting here, or
 * that none does (adr-20261227-a-pause-frees-the-checkout). "" where the branch is not checked out here.
 */
async function look(ctx: JigCtx, id: string): Promise<string> {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "" || branch !== (await currentBranch(ctx))) return "";
  if (worktreeTask(ctx) === id) return `checkout: this worktree stays ${id}'s; start another task in ${cloneRoot(ctx.root)}\n`;
  // Whether a start moves this checkout to a branch of its own: only then does anything here change under it, or go along.
  const moves = cfgBool(ctx, "git.branch_per_task", true);
  const st = await git(ctx, ctx.root, ["status", "--porcelain"]);
  const lines = (st.code === 0 ? text(st.stdout) : "").split("\n").filter((l) => l !== "");
  const loose = lines.filter((l) => l.startsWith("??")).length;
  const again = `\`jig task resume ${id}\`, then \`jig task pause ${id} --stash\``;
  if (lines.length > loose) return `checkout: not free for another task: ${lines.length - loose} file(s) here have uncommitted changes; commit them, or set them aside: ${again}\n`;
  if (moves && loose > 0) return `checkout: ${loose} untracked file(s) here would go along to the next task's branch; to set them aside: ${again}\n`;
  if (moves && verifyHere(ctx)) return "checkout: `jig verify` is running here; another task starts once it ends\n";
  const holder = (await checkoutHolders(ctx, id))[0];
  if (holder !== undefined) return `checkout: task ${holder.name} works here too; another task starts once it is paused or done\n`;
  return `checkout: another task may start here; this checkout stays on ${branch}\n`;
}

/** The other live sessions on a task being paused, which nothing tells of the pause: each warned about, the ones Jig can see. */
function warnOthers(ctx: JigCtx, id: string, err: Say): void {
  for (const o of othersOn(takenBegin(ctx), id)) {
    warn(
      err,
      `task pause: another session works on ${id} too (\`jig ${o.command}\`, ${checkoutAgo(o.idle)} ago in ${o.checkout}); it does not know of this pause, and once another task starts in that checkout, its edits and commits land on that task's branch`,
    );
  }
}

/**
 * The `checkout:` line of a pause already made, or "", with the warnings about other sessions said on `err`. Never throws: a look
 * that fails is a warning, since the pause stands whatever it finds.
 */
export async function pausedCheckout(ctx: JigCtx, id: string, err: Say): Promise<string> {
  try {
    const line = await look(ctx, id);
    warnOthers(ctx, id, err);
    return line;
  } catch (e) {
    warn(err, `task pause: ${id} is paused, but what that leaves of this checkout cannot be told: ${e instanceof Error ? e.message : String(e)}`);
    return "";
  }
}
