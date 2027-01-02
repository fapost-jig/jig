// `jig task findings <id> [--blocking]` (`task_findings` of scripts/lib/task.sh): the review's findings ledger as a
// table, where the open P2/P3 went once a ship handed them over, and the count of blocking findings (P0/P1 still open or
// fixed). `--blocking` prints only those and exits 1 when there is any. Two forms read across tasks, from the live ledgers
// and the metrics store, and change nothing: `--deferred` for the sweep, and `--since <day>`, the serious findings of a
// window in full, for the person who asks why the work missed them (adr-20270102-a-miss-is-read-from-the-finding-texts).

import { validDay } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { collectWhole } from "../context/findings.ts";
import type { Finding } from "../context/findings.ts";
import { byteCompare } from "../storage/bytes.ts";
import { die } from "../errors.ts";
import { readTextIfThere } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";
import { blockingFindings } from "../status/world.ts";
import { printable } from "../text.ts";
import { requireTask, stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";

/** The records `awk` reads from a file's text: its lines, the last one whether or not a newline ends it. */
function records(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** `_task_open_minor_findings`: the ledger lines of every P2 or P3 still open. */
function openMinor(text: string | undefined): string[] {
  if (text === undefined) return [];
  return records(text).filter((l) => {
    const f = l.split("\t");
    return (f[1] === "P2" || f[1] === "P3") && f[2] === "open";
  });
}

/** Every finding here, or the refusal that says what could not be read: a count over part of them reads as a whole one. */
function allFindings(ctx: JigCtx): Finding[] {
  try {
    return collectWhole(ctx);
  } catch (e) {
    throw die(`task findings: ${(e as Error).message}`);
  }
}

const num = (id: string): number => Number(id.replace(/^F/, "")) || 0;
const byTaskAndId = (a: Finding, b: Finding): number => byteCompare(a.task, b.task) || num(a.id) - num(b.id) || byteCompare(a.id, b.id);

/** The finders who saw what review let through, the costliest miss first; whoever they found, whatever the severity. */
const LATE_FINDERS: readonly string[] = ["after-merge", "pull-request", "ci"];

const finderRank = (f: Finding): number => {
  const at = LATE_FINDERS.indexOf(f.finder);
  return at < 0 ? LATE_FINDERS.length : at;
};

/**
 * `jig task findings --since <day>`: the P0 and P1 of anyone and every finding of a late finder, never a dismissed one, dated
 * on the day or later, each with its whole summary. A finding with no date cannot be told to be older, so it is listed.
 */
function sinceAcrossTasks(ctx: JigCtx, since: string): string {
  const picked = allFindings(ctx)
    .filter((f) => f.status !== "dismissed" && (f.date === "" || f.date >= since))
    .filter((f) => f.severity === "P0" || f.severity === "P1" || LATE_FINDERS.includes(f.finder))
    .sort((a, b) => finderRank(a) - finderRank(b) || byteCompare(b.date, a.date) || byTaskAndId(a, b));
  let out = "";
  for (const f of picked) {
    const head = [f.severity, f.status, f.date === "" ? "undated" : f.date, f.task, f.id, `found_by=${f.finder === "" ? "unknown" : f.finder}`, f.where === "" ? "-" : f.where];
    // The summary is somebody's text: indented and on one line, so that it cannot pass for another finding.
    out += `${head.map(printable).join(" ")}\n  ${printable(f.summary).trim()}\n`;
  }
  return `${out}findings: ${picked.length} in ${new Set(picked.map((f) => f.task)).size} task(s) since ${since}\n`;
}

/** `jig task findings --deferred`: every deferred finding of every task here, the live ledger winning over the journal. */
function deferredAcrossTasks(ctx: JigCtx): string {
  const all = allFindings(ctx)
    .filter((f) => f.status === "deferred")
    .sort(byTaskAndId);
  let out = "";
  for (const f of all) out += `${f.task} ${f.id} ${f.severity} ${f.where === "" ? "-" : f.where} ${f.summary.split(/\r?\n/)[0] as string}\n`;
  return `${out}deferred: ${all.length}\n`;
}

/** `jig task findings`: the text, and the exit status (1 with `--blocking` when a finding blocks). */
export function taskFindings(ctx: JigCtx, args: readonly string[], err: (t: string) => void): { out: string; rc: number } {
  if (args.length < 1) throw usageError(taskUsage("findings") as string);
  if (args[0] === "--deferred") {
    if (args.length > 1) throw die(`task findings: --deferred takes no other argument: ${args[1] as string}`);
    return { out: deferredAcrossTasks(ctx), rc: 0 };
  }
  if (args[0] === "--since") {
    const day = args[1];
    if (day === undefined) throw die("task findings: --since requires a day, YYYY-MM-DD");
    if (args.length > 2) throw die(`task findings: --since takes no other argument: ${args[2] as string}`);
    if (!validDay(day)) throw die(`task findings: --since takes a day, YYYY-MM-DD: ${day}`);
    return { out: sinceAcrossTasks(ctx, day), rc: 0 };
  }
  const id = args[0] as string;
  let blockingOnly = false;
  for (const a of args.slice(1)) {
    if (a === "--blocking") blockingOnly = true;
    else throw die(`task findings: unknown argument: ${a}`);
  }
  const dir = requireTask(ctx, id, "task findings");
  let file: string | undefined;
  try {
    file = readTextIfThere(paths.join(dir, "findings"));
  } catch (e) {
    throw die(`task findings: cannot read .ai/workspace/tasks/${id}/findings: ${(e as Error).message}`);
  }
  const blocking = blockingFindings(ctx, id);
  let out = "";
  if (blockingOnly) {
    for (const b of blocking) out += `${b}\n`;
    return { out: `${out}blocking: ${blocking.length}\n`, rc: blocking.length === 0 ? 0 : 1 };
  }
  if (file === undefined) out += "no findings\n";
  else {
    for (const line of records(file)) {
      const f = line.split("\t");
      let l = [0, 1, 2, 3, 4, 5].map((i) => f[i] ?? "").join(" ");
      if ((f[7] ?? "") !== "") l += ` found_by=${f[7] as string}`;
      if ((f[8] ?? "") !== "") l += ` round=${f[8] as string}`;
      if ((f[6] ?? "") !== "") l += ` reason=${f[6] as string}`;
      out += `${l}\n`;
    }
  }
  const triage = stateGet(ctx, id, "triage_task");
  if (triage !== "") {
    const open = openMinor(file);
    if (open.length > 0) out += `handed to ${triage}: ${open.length} open P2/P3\n`;
  }
  return { out: `${out}blocking: ${blocking.length}\n`, rc: 0 };
}
