// `jig doctor`: the command line of it (cmd_doctor in scripts/lib/doctor.sh). What it checks is core/doctor/.

import type { LooseProject } from "../core/context.ts";
import { doctor } from "../core/doctor/doctor.ts";
import { JigError } from "../core/errors.ts";
import type { Io } from "./run.ts";

/** `jig doctor <args>`, in any directory: outside a repository, in an uninitialised one, or in a project. */
export async function runDoctor(args: readonly string[], project: LooseProject, stdoutTerminal: boolean, io: Io): Promise<number> {
  if (args.length > 0) throw new JigError("failed", `doctor: unknown argument: ${args[0]}`);
  return doctor({
    base: project.base,
    root: project.root,
    project: (root) => ({ ...project.base, root, keys: project.keys, lib: project.lib }),
    stdoutTerminal,
    out: (t) => io.out(t),
  });
}
