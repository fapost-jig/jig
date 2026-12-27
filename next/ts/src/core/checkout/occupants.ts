// Who occupies this checkout's HEAD (`jig_checkout_busy` and `jig_checkout_occupants` of scripts/lib/checkout.sh): the
// live records of other work here, narrowed to the started, unfinished tasks whose branch is the one checked out and that are
// not paused; in a worktree Jig made for a task, that task, whatever its records say. The one rule every command that moves HEAD here refuses on; held.ts asks it for a task that is to begin here.
// Read only.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { worktreeTask } from "../housekeeping/worktree.ts";
import { textLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { isDirectory, isRegularFile, mtimeSeconds, recordValue, runtimeDir } from "../storage/checkout.ts";
import { stateFile, validTaskId } from "../storage/state-read.ts";
import { readDir } from "../storage/status.ts";
import { busySeconds } from "./record.ts";
import { checkoutSession } from "./session.ts";
import { checkoutAgo } from "./taken.ts";

/** A task that occupies HEAD, and why, in the words of a refusal: "task X ran `jig …` 5s ago", "it is the worktree of task X". */
export interface Occupant {
  readonly name: string;
  readonly why: string;
  /** Whether this checkout is the worktree Jig made for it. */
  readonly own: boolean;
}

const CLOSED = ["consolidated", "abandoned", "archived"];

/**
 * `jig_checkout_occupants <ignore> <parked>`: the records of `jig_checkout_busy <ignore>` named by a task that has been
 * started, is not consolidated, abandoned or archived, is neither paused nor in `parked`, and whose branch is checked out here:
 * a pause says nobody works on the task now, whatever its record says (adr-20261227-a-pause-frees-the-checkout). The worktree
 * Jig made for a task is that task's while it is open and its branch is there: no pause, parking or end of a session gives it to
 * another, which would leave the task checked out nowhere and its worktree's path taken.
 */
export async function checkoutOccupants(ctx: JigCtx, ignore: string, parked: ReadonlySet<string>): Promise<Occupant[]> {
  if (!isRegularFile(paths.join(ctx.root, ".ai", "config.yaml"))) return [];
  const h = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const head = h.code === 0 ? text(h.stdout).replace(/\n+$/, "") : "";
  if (head === "") return [];
  const own = worktreeTask(ctx);
  if (own !== "" && own !== ignore && !CLOSED.includes(recordValue(stateFile(ctx, own), "status") ?? "") && recordValue(stateFile(ctx, own), "branch") === head) {
    return [{ name: own, why: `it is the worktree of task ${own}`, own: true }];
  }
  const working = paths.join(runtimeDir(ctx), "working");
  if (!isDirectory(working)) return [];
  const ttl = busySeconds(ctx);
  const self = checkoutSession(ctx);
  const now = Math.floor(Date.now() / 1000); // real clock: against a file mtime
  const l = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  const list = l.code === 0 ? text(l.stdout) : "";
  const listed = new Set(textLines(list));
  const out: Occupant[] = [];
  for (const name of (readDir(working) ?? []).sort(byteCompare)) {
    const f = paths.join(working, name);
    const mtime = mtimeSeconds(f);
    if (mtime === undefined || !isRegularFile(f)) continue;
    if (!validTaskId(name) || name === ignore) continue;
    if (self !== "" && name === self) continue;
    const state = stateFile(ctx, name);
    // A record whose task's branch is checked out in another worktree is that worktree's, whatever it says.
    if (isRegularFile(state)) {
      const b = recordValue(state, "branch");
      if (b !== undefined && b !== "" && list !== "" && b !== head && listed.has(`branch refs/heads/${b}`)) continue;
    }
    const age = now < mtime ? 0 : now - mtime;
    if (age > ttl) continue;
    if (recordValue(f, "ended") !== undefined) continue;
    const command = recordValue(f, "command") || "jig";
    // jig_checkout_occupants
    if (parked.has(name)) continue;
    if (!isRegularFile(state)) continue;
    const status = recordValue(state, "status") ?? "";
    if (CLOSED.includes(status)) continue;
    if (recordValue(state, "paused") === "true") continue;
    if (recordValue(state, "branch") !== head) continue;
    out.push({ name, why: `task ${name} ran \`jig ${command}\` ${checkoutAgo(age)} ago`, own: false });
  }
  return out;
}
