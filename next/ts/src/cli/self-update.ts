// `jig self-update`: the command line of it (cmd_self_update in scripts/lib/self-update.sh). What it does is
// core/install/self-update.ts. It has no `--json`: that word is an argument it does not know, refused in plain text.

import type { Env } from "../core/clock.ts";
import { JigError } from "../core/errors.ts";
import type { ExecFn } from "../core/exec.ts";
import { cmdSelfUpdate } from "../core/install/self-update.ts";
import type { Io } from "./run.ts";

/** `jig self-update <args>`; returns the exit status. */
export async function runSelfUpdate(args: readonly string[], env: Env, cwd: string, exec: ExecFn, lib: string | undefined, io: Io): Promise<number> {
  try {
    return await cmdSelfUpdate({ args, env, cwd, exec, lib, out: (t) => io.out(t), err: (t) => io.err(t) });
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    io.err(`jig: error: ${err.message}\n`);
    return 1;
  }
}
