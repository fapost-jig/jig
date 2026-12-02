// `jig init`: the command line of it (cmd_init in scripts/lib/init.sh). What it does is core/install/. The checkout
// recorder runs first and is quiet where the project is not initialised; the arguments are checked before the
// repository is asked for, as bash does.

import type { JigCtx, LooseProject } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { cmdInit, logicalCwd, parseFlags } from "../core/install/init.ts";
import type { Io } from "./run.ts";

export async function runInit(args: readonly string[], project: LooseProject, io: Io): Promise<number> {
  parseFlags(args);
  const { base, root, keys, lib } = project;
  if (root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  const ctx: JigCtx = { ...base, root, keys, lib };
  return cmdInit({ ctx, args, cwd: logicalCwd(base.env, base.root), out: { out: (t) => io.out(t), err: (t) => io.err(t) } });
}
