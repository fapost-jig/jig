// The housekeeping log, read for what a task's JSON carries (scripts/lib/hklog.sh): which tasks the last run flagged and
// which of those flags still stand (`hklog_flagged_ids`, `_hklog_recheck`, `hklog_worktree`), and when that run was
// (`hklog_last_run`). Read-only and local: nothing here asks the forge.

import type { Ctx } from "../context.ts";
import { lines } from "../storage/flat.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { isDir, readText } from "../storage/housekeeping.ts";
import { hklogIds } from "../queue/facts.ts";
import { decodeField, logFile } from "./log.ts";

/** The flags a task's JSON reports, in the order `task list --json` asks them (`_TASK_LIST_HK_FLAGS`). */
export const TASK_HK_FLAGS = ["needs-consolidation", "wrong-base", "abandoned?", "worktree-kept", "base-unreleased", "STALE_CANDIDATE", "findings-unreadable"] as const;

/** `hklog_last_run_lines`: the lines of the last run, from its last `--- run` marker on (all of them without one). */
function lastRunLines(log: string): string[] {
  const all = lines(log);
  let from = 0;
  for (let n = 0; n < all.length; n++) if ((all[n] as string).startsWith("--- run ")) from = n;
  return all.slice(from);
}

/** awk's default field split. */
function fields(line: string): string[] {
  return line.split(/[ \t]+/).filter((f) => f !== "");
}

/** What the last run's `action=keep` line says of a task's worktree; the fields a log of jig 0.51.2 lacks are "". */
export interface KeptRecord {
  path: string;
  reason: string;
  cause: string;
  ignored: string;
  holds: string;
  said: string;
}

/**
 * `hklog_worktree <id>`, whole: the last `action=keep` line of the last run for <id>, or undefined. The path is cut between
 * ` worktree=` and ` action=keep` because it may hold blanks; what follows is `key=value` fields whose values are encoded.
 */
export function keptRecord(log: string, id: string): KeptRecord | undefined {
  let rec: KeptRecord | undefined;
  for (const line of lastRunLines(log)) {
    if (line.startsWith("--- run ")) {
      rec = undefined;
      continue;
    }
    let tid = "";
    for (const f of fields(line)) if (f.startsWith("task=")) tid = f.slice(5);
    if (tid !== id) continue;
    const a = line.indexOf(" worktree=");
    const b = line.indexOf(" action=keep");
    if (!(a >= 0 && b > a)) continue;
    const r: KeptRecord = { path: line.slice(a + 10, b), reason: "", cause: "", ignored: "", holds: "", said: "" };
    for (const f of fields(line.slice(b + 12))) {
      const eq = f.indexOf("=");
      if (eq < 0) continue;
      const v = decodeField(f.slice(eq + 1));
      switch (f.slice(0, eq)) {
        case "reason":
          r.reason = v;
          break;
        case "cause":
          r.cause = v;
          break;
        case "in":
          r.ignored = v;
          break;
        case "holds":
          r.holds = v;
          break;
        case "said":
          r.said = v;
          break;
      }
    }
    rec = r;
  }
  return rec;
}

/** `_hklog_recheck <flag> <ids>`: <ids> without those this disk already contradicts. */
function recheck(ctx: Pick<Ctx, "root">, log: string, flag: string, ids: readonly string[]): string[] {
  const out: string[] = [];
  const st = (id: string, k: string): string => readStateValue(ctx, id, k) ?? "";
  for (const id of ids) {
    if (!validTaskId(id)) {
      out.push(id);
      continue;
    }
    if (flag === "needs-consolidation") {
      const s = st(id, "status");
      if (s === "consolidated" || s === "abandoned") continue;
      if (s === "archived" && (st(id, "archived_from") === "abandoned" || st(id, "archived_reason") === "absorbed")) continue;
    } else if (flag === "abandoned?") {
      const s = st(id, "status");
      if (s === "abandoned" || s === "archived") continue;
    } else if (flag === "worktree-kept") {
      const path = keptRecord(log, id)?.path ?? "";
      if (path !== "" && !isDir(path)) continue;
    }
    out.push(id);
  }
  return out;
}

/** `hklog_flagged_ids <flag>`: the tasks the last run flagged with <flag> that it still stands for. */
export function flaggedIds(ctx: Pick<Ctx, "root">, flag: string, log = readText(logFile(ctx))): string[] {
  if (log === undefined) return [];
  const re = flag === "abandoned?" ? /flags=[^ ]*abandoned[?]/ : new RegExp(`flags=[^ ]*${flag}`);
  return recheck(ctx, log, flag, hklogIds(log, re));
}

/** The tasks whose worktree the last run kept and this disk does not disprove, each with what its keep line said (undefined: none). */
export function keptNow(ctx: Pick<Ctx, "root">): Array<{ id: string; record: KeptRecord | undefined }> {
  const log = readText(logFile(ctx));
  if (log === undefined) return [];
  return flaggedIds(ctx, "worktree-kept", log).map((id) => ({ id, record: keptRecord(log, id) }));
}

/** `_task_list_hk_flagged`: every flag that still stands, by task, in the order of TASK_HK_FLAGS. */
export function taskFlags(ctx: Pick<Ctx, "root">): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const log = readText(logFile(ctx));
  if (log === undefined) return out;
  for (const flag of TASK_HK_FLAGS) {
    for (const id of flaggedIds(ctx, flag, log)) {
      if (id === "") continue;
      const have = out.get(id);
      if (have === undefined) out.set(id, [flag]);
      else have.push(flag);
    }
  }
  return out;
}

/** `hklog_last_run`: the time and forge of the last run's marker (`-` for a marker without one), or undefined. */
export function lastRun(ctx: Pick<Ctx, "root">): { at: string; forge: string } | undefined {
  const log = readText(logFile(ctx));
  if (log === undefined) return undefined;
  let at = "";
  let forge = "-";
  for (const line of lastRunLines(log)) {
    if (!line.startsWith("--- run ")) continue;
    const f = fields(line);
    at = f[2] ?? "";
    forge = "-";
    for (const x of f.slice(3)) if (x.startsWith("forge=")) forge = x.slice(6);
  }
  return at === "" ? undefined : { at, forge };
}
