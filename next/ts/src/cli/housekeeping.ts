// `jig housekeeping` (cmd_housekeeping in scripts/lib/housekeeping.sh): the command line of it. What it decides and does
// is core/housekeeping/.

import type { JigCtx } from "../core/context.ts";
import { housekeeping } from "../core/housekeeping/housekeeping.ts";
import type { Io } from "./run.ts";

/** `jig housekeeping [--dry-run] [--verbose]`, in an initialised project; its exit status (3: a person has work). */
export async function runHousekeeping(args: readonly string[], project: () => Promise<JigCtx>, io: Io): Promise<number> {
  const ctx = await project();
  return housekeeping(ctx, args, { out: (t) => io.out(t), err: (t) => io.err(t) });
}
