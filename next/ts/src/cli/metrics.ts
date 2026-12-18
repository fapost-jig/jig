// `jig metrics [--task <id>] [--since YYYY-MM-DD] [--json]`: the command line of it. What it reads is core/metrics/. It reads
// the metrics store and the live workspaces and writes only that store (it makes it, and brings it up to date); `--json` is the producer of the envelope run.ts prints.

import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { metricsData, metricsText, toJson } from "../core/metrics/report.ts";

const USAGE = "usage: jig metrics [--task <id>] [--since YYYY-MM-DD] [--json]";

/** A real calendar day, `YYYY-MM-DD`. */
function validDay(v: string): boolean {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(v);
  if (m === null) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** `jig metrics <args>` (`--json` already taken off): the text, or with `json` the data of the envelope. */
export async function runMetrics(args: readonly string[], json: boolean, project: () => Promise<JigCtx>): Promise<string> {
  let task: string | undefined;
  let since: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const a = args[i] as string;
    const v = args[i + 1];
    if (a !== "--task" && a !== "--since") throw new JigError("usage", `metrics: unknown argument: ${a}\n${USAGE}`);
    if (v === undefined || v === "") throw new JigError("usage", `metrics: ${a} requires a value\n${USAGE}`);
    if (a === "--task") task = v;
    else if (!validDay(v)) throw new JigError("usage", `metrics: --since takes a day, YYYY-MM-DD: ${v}`);
    else since = v;
  }
  const ctx = await project();
  const data = await metricsData(ctx, { task, since });
  return json ? toJson(data) : metricsText(data);
}
