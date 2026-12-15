// Who occupies this checkout's HEAD (`jig_checkout_busy` and `jig_checkout_occupants` of scripts/lib/checkout.sh): the
// live records of other work here, narrowed to the started, unfinished tasks whose branch is the one checked out. The
// one rule every command that moves HEAD here refuses on. Read only.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { textLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { isDirectory, isRegularFile, mtimeSeconds, recordValue, runtimeDir } from "../storage/checkout.ts";
import { stateFile, validTaskId } from "../storage/state-read.ts";
import { readDir } from "../storage/status.ts";
import { busySeconds } from "./record.ts";
import { checkoutSession } from "./session.ts";

/** One record that occupies HEAD: the task, the age of its record in seconds, the command it ran. */
export interface Occupant {
  readonly name: string;
  readonly age: number;
  readonly command: string;
}

/**
 * `jig_checkout_occupants <ignore> <parked>`: the records of `jig_checkout_busy <ignore>` named by a task that has been
 * started, is not consolidated, abandoned or archived, is not in `parked`, and whose branch is checked out here.
 */
export async function checkoutOccupants(ctx: JigCtx, ignore: string, parked: ReadonlySet<string>): Promise<Occupant[]> {
  if (!isRegularFile(paths.join(ctx.root, ".ai", "config.yaml"))) return [];
  const h = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const head = h.code === 0 ? text(h.stdout).replace(/\n+$/, "") : "";
  if (head === "") return [];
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
    if (status === "consolidated" || status === "abandoned" || status === "archived") continue;
    if (recordValue(state, "branch") !== head) continue;
    out.push({ name, age, command });
  }
  return out;
}
