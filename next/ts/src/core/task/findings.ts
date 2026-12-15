// `jig task findings <id> [--blocking]` (`task_findings` of scripts/lib/task.sh): the review's findings ledger as a
// table, where the open P2/P3 went once a ship handed them over, and the count of blocking findings (P0/P1 still open or
// fixed). `--blocking` prints only those and exits 1 when there is any.

import type { JigCtx } from "../context.ts";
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

/** `jig task findings`: the text, and the exit status (1 with `--blocking` when a finding blocks). */
export function taskFindings(ctx: JigCtx, args: readonly string[], err: (t: string) => void): { out: string; rc: number } {
  if (args.length < 1) throw usageError(taskUsage("findings") as string);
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
