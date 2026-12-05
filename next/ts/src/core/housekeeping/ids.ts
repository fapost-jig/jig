// `hklog_ids <ERE>` (scripts/lib/hklog.sh): the tasks whose line in the newest housekeeping run of this checkout matches,
// distinct and in log order; nothing when housekeeping never logged. Which flags still stand is flagged.ts's.

import type { Ctx } from "../context.ts";
import { hklogIds } from "../queue/facts.ts";
import { readText } from "../storage/housekeeping.ts";
import { logFile } from "./log.ts";

export function hkIds(ctx: Pick<Ctx, "root">, re: RegExp): string[] {
  return hklogIds(readText(logFile(ctx)), re);
}
