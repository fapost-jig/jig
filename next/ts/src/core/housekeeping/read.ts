// The housekeeping log, read (scripts/lib/hklog.sh): which tasks the last `jig housekeeping` run flagged, which of those
// flags still stand, when that run was and whether it asked a forge, and where it kept a worktree. Read-only and local:
// nothing here asks the forge. `jig status` reads it for its report, its page and its counts.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isDir, readText } from "../storage/status.ts";
import { lines } from "../storage/flat.ts";
import { validTaskId } from "../storage/state-read.ts";
import { hklogIds } from "../queue/facts.ts";
import { stateGet } from "../task/read.ts";

/** The checkout's housekeeping log, as text; undefined when housekeeping never logged. */
function logText(ctx: Pick<JigCtx, "root">): string | undefined {
  return readText(paths.join(ctx.root, ".ai", "runtime", "housekeeping.log"));
}

/** `hklog_last_run_lines`: the lines of the newest run, from its last `--- run` marker; the whole log without one. */
function lastRunLines(text: string): string[] {
  const all = lines(text);
  let from = 0;
  for (let n = 0; n < all.length; n++) if ((all[n] as string).startsWith("--- run ")) from = n;
  return all.slice(from);
}

/** `hklog_ids <ERE>`: the tasks whose line in the newest run matches `re`, distinct and in log order. */
export function hkIds(ctx: Pick<JigCtx, "root">, re: RegExp): string[] {
  return hklogIds(logText(ctx), re);
}

/** `hklog_last_run`: the newest run's UTC time and forge (`-` when its marker predates the field), or undefined. */
export function hkLastRun(ctx: Pick<JigCtx, "root">): { at: string; forge: string } | undefined {
  const text = logText(ctx);
  if (text === undefined) return undefined;
  let at = "";
  let forge = "";
  for (const line of lastRunLines(text)) {
    if (!line.startsWith("--- run ")) continue;
    const f = line.split(/[ \t]+/).filter((x) => x !== "");
    at = f[2] ?? "";
    forge = "-";
    for (const x of f.slice(3)) if (x.startsWith("forge=")) forge = x.slice(6);
  }
  return at === "" ? undefined : { at, forge };
}

/**
 * `hklog_worktree <id>`: the path of the worktree the newest run kept for the task, from its `action=keep` line; "" for
 * none. The id is matched on the whole `task=` field, and the path is cut between ` worktree=` and ` action=keep`: it
 * may hold spaces.
 */
export function hkWorktree(ctx: Pick<JigCtx, "root">, id: string): string {
  const text = logText(ctx);
  if (text === undefined) return "";
  let p = "";
  for (const line of lastRunLines(text)) {
    if (line.startsWith("--- run ")) {
      p = "";
      continue;
    }
    let tid = "";
    for (const x of line.split(/[ \t]+/)) if (x.startsWith("task=")) tid = x.slice(5);
    if (tid !== id) continue;
    const a = line.indexOf(" worktree=");
    const b = line.indexOf(" action=keep");
    if (a >= 0 && b > a) p = line.slice(a + 10, b);
  }
  return p;
}

/** A flag of the log whose cards and counts `jig status` reads. */
export type HkFlag = "needs-consolidation" | "wrong-base" | "worktree-kept" | "abandoned?";

/**
 * `hklog_flagged_ids <flag>`: the tasks the newest run flagged with it, minus those a fact of this disk contradicts
 * (`_hklog_recheck`). An id no command would accept is never asked about and keeps its card, as does a task with no
 * state and a kept worktree the log recorded no path for.
 */
export function hkFlaggedIds(ctx: JigCtx, flag: HkFlag): string[] {
  const re = flag === "abandoned?" ? /flags=[^ ]*abandoned[?]/ : new RegExp(`flags=[^ ]*${flag}`);
  const out: string[] = [];
  for (const id of hkIds(ctx, re)) {
    if (id === "") continue;
    if (!validTaskId(id)) {
      out.push(id);
      continue;
    }
    const status = (): string => stateGet(ctx, id, "status");
    if (flag === "needs-consolidation") {
      const s = status();
      if (s === "consolidated" || s === "abandoned") continue;
      if (s === "archived" && (stateGet(ctx, id, "archived_from") === "abandoned" || stateGet(ctx, id, "archived_reason") === "absorbed")) continue;
    } else if (flag === "abandoned?") {
      const s = status();
      if (s === "abandoned" || s === "archived") continue;
    } else if (flag === "worktree-kept") {
      const path = hkWorktree(ctx, id);
      if (path !== "" && !isDir(paths.fromOs(path))) continue;
    }
    out.push(id);
  }
  return out;
}
