// `jig staging ack` (cmd_staging in scripts/lib/staging.sh): the person's own commits on the staging branch, recorded as
// known. The arguments are read before the project is required, as bash reads them before jig_require_init.

import type { JigCtx } from "../core/context.ts";
import { STAGING_USAGE, parseStaging, stagingAck } from "../core/staging/ack.ts";
import type { Io } from "./run.ts";

export async function runStaging(args: readonly string[], project: () => Promise<JigCtx>, io: Io): Promise<number> {
  const p = parseStaging(args);
  if (p.help) {
    io.out(`${STAGING_USAGE}\n`);
    return 0;
  }
  const ctx = await project();
  await stagingAck(ctx, p.dry, p.expect, (t) => io.out(t), (t) => io.err(t));
  return 0;
}
