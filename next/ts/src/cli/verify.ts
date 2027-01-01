// `jig verify`: the command line of it (cmd_verify in scripts/lib/verify.sh). What it does is core/verify/. The arguments are the
// command's own, `--json` among them: it is an unknown argument here, as in bash, never an envelope.

import type { JigCtx } from "../core/context.ts";
import type { Counts } from "../core/verify/counts.ts";
import { cmdVerify } from "../core/verify/verify.ts";
import type { Io } from "./run.ts";

/** `jig verify <args>` in an initialised project; returns the exit status. */
export async function runVerify(ctx: JigCtx, args: readonly string[], stdin: () => Promise<string>, io: Io, onClone?: (waitedSeconds: number, skipped: boolean) => void, onTests?: (tests: Counts) => void, onNamed?: (testFilesOnly: boolean) => void): Promise<number> {
  return cmdVerify({ ctx, args, stdin, out: { out: (t) => io.out(t), err: (t) => io.err(t) }, onClone, onTests, onNamed });
}
