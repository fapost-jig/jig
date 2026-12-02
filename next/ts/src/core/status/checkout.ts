// Other work going on in this checkout (`_status_checkout` of scripts/lib/status.sh, with `jig_checkout_busy`,
// `jig_checkout_here_task` and `jig_checkout_session_problem` of scripts/lib/checkout.sh): one `working here:` line per
// live record of another piece of work, and a `sessions:` line when nobody's sessions can be seen here.

import type { JigCtx } from "../context.ts";
import { busySeconds } from "../checkout/record.ts";
import { checkoutSession } from "../checkout/session.ts";
import { checkoutAgo } from "../checkout/taken.ts";
import { currentBranch, worktreeList } from "../git/read.ts";
import { textLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDir } from "../storage/status.ts";
import { adaptersDir } from "../storage/adapters.ts";
import { mtimeSeconds, recordValue } from "../storage/checkout.ts";
import { stateFile, validTaskId } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";

/** `_jig_checkout_name_from_head`: the live task whose branch is checked out here. */
function hereTask(ctx: JigCtx, head: string): string {
  if (head === "") return "";
  for (const id of taskIdsWithState(ctx)) {
    if (!validTaskId(id)) continue;
    if ((recordValue(stateFile(ctx, id), "branch") ?? "") !== head) continue;
    const status = recordValue(stateFile(ctx, id), "status") ?? "";
    if (status === "active" || status === "ready") return id;
  }
  return "";
}

/** `_status_checkout`. */
export async function checkoutLines(ctx: JigCtx): Promise<string[]> {
  const out: string[] = [];
  const head = (await currentBranch(ctx)) ?? "";
  const here = hereTask(ctx, head);
  const working = paths.join(ctx.root, ".ai", "runtime", "working");
  const names = (readDir(working) ?? []).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (names.length > 0) {
    const ttl = busySeconds(ctx);
    const self = checkoutSession(ctx);
    const now = Math.floor(Date.now() / 1000);
    const list = await worktreeList(ctx);
    const listed = new Set(textLines(list));
    for (const name of names) {
      const f = paths.join(working, name);
      const mtime = mtimeSeconds(f);
      if (mtime === undefined || !isFile(f)) continue;
      if (!validTaskId(name) || name === here) continue;
      if (self !== "" && name === self) continue;
      if (isFile(stateFile(ctx, name))) {
        const branch = recordValue(stateFile(ctx, name), "branch");
        if (branch !== undefined && branch !== "" && list !== "" && branch !== head && listed.has(`branch refs/heads/${branch}`)) continue;
      }
      const age = now < mtime ? 0 : now - mtime;
      if (age > ttl) continue;
      if (recordValue(f, "ended") !== undefined) continue;
      const cmd = recordValue(f, "command") || "jig";
      const label = isFile(stateFile(ctx, name)) ? `task ${name}` : "another session";
      out.push(`working here: ${label} (jig ${cmd}, ${checkoutAgo(age)} ago)`);
    }
  }
  if (adaptersDir(ctx, ctx.lib) === undefined) {
    out.push("sessions: not observable (the framework source that holds the adapters is not on this machine)");
  } else if (checkoutSession(ctx) === "") {
    out.push("sessions: not observable (no active runtime names its sessions here)");
  }
  return out;
}
