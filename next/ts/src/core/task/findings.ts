// `jig task findings <id> [--blocking]` (`task_findings` of scripts/lib/task.sh): the review's findings ledger as a
// table, where the open P2/P3 went once a ship handed them over, and the count of blocking findings (P0/P1 still open or
// fixed). `--blocking` prints only those and exits 1 when there is any.

import type { JigCtx } from "../context.ts";
import { collect } from "../context/findings.ts";
import { byteCompare } from "../storage/bytes.ts";
import { die } from "../errors.ts";
import { readText } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";
import { blockingFindings } from "../status/world.ts";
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

/** `jig task findings --deferred`: every deferred finding of every task here, the live ledger winning over the journal. */
function deferredAcrossTasks(ctx: JigCtx): string {
  const num = (id: string): number => Number(id.replace(/^F/, "")) || 0;
  const all = collect(ctx)
    .filter((f) => f.status === "deferred")
    .sort((a, b) => byteCompare(a.task, b.task) || num(a.id) - num(b.id) || byteCompare(a.id, b.id));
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
  const id = args[0] as string;
  let blockingOnly = false;
  for (const a of args.slice(1)) {
    if (a === "--blocking") blockingOnly = true;
    else throw die(`task findings: unknown argument: ${a}`);
  }
  const dir = requireTask(ctx, id, "task findings");
  const file = readText(paths.join(dir, "findings"));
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
