// `jig measure`: the command line of it (cmd_measure in scripts/lib/measure.sh). What it reads is core/measure/.

import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { measure } from "../core/measure/measure.ts";
import type { Io } from "./run.ts";

/** `jig measure <args>`: an argument is refused before the project is asked for, as bash checks it before jig_require_init. */
export async function runMeasure(args: readonly string[], project: () => Promise<JigCtx>, io: Io): Promise<number> {
  if (args.length > 0) throw new JigError("failed", `measure: unknown argument: ${args[0]}`);
  const ctx = await project();
  io.out(await measure(ctx, (t) => io.err(t)));
  return 0;
}
