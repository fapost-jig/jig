// The hand-off of `jig upgrade` to newer code (scripts/lib/upgrade.sh `_upgrade_handoff`, `_upgrade_land_handoff`): only
// the new code knows what the new install is, so a run whose code is older than what it installs, or than the jig this
// machine's PATH selects for `--land`, gives the whole run to that code and answers with its exit status. Bash execs the
// other dispatcher in bash; the port starts the other jig's own launcher with the Node that runs it (core/exec.ts
// `handToJig`). `JIG_UPGRADE_HANDED_OFF` stops a loop: a run handed off already goes on where it is.

import type { Env } from "../clock.ts";
import { handToJig } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { globalSource } from "../storage/adapters.ts";
import * as fsi from "../storage/install.ts";
import { sourceDeclared } from "./init.ts";
import { versionNewer } from "./upgrade.ts";

/** The environment variable that marks a handed-off run, holding the version of the jig that handed it over. */
export const HANDED_OFF = "JIG_UPGRADE_HANDED_OFF";

/** The launcher of a Jig directory's TypeScript port, `<root>/scripts/jig-next-ts`; undefined when it has none. */
export function portLauncher(root: string): string | undefined {
  const f = `${root.replace(/\/+$/, "")}/scripts/jig-next-ts`;
  return fsi.isFile(f) ? f : undefined;
}

/** Whether this run was handed over by another jig already. */
export function handedOff(env: Env): boolean {
  return (env[HANDED_OFF] ?? "") !== "";
}

/**
 * Give the run to `launcher` with `args`, in `cwd`, marked as handed off by `running` in the variable `marker` (`jig upgrade`'s
 * by default, `jig self-update` has its own); resolves with its exit status.
 */
export function handOver(launcher: string, args: readonly string[], cwd: string, env: Env, running: string, marker: string = HANDED_OFF): Promise<number> {
  return handToJig(launcher, args, { cwd, env: { ...env, [marker]: running } });
}

/**
 * `_upgrade_land_handoff`: when the jig this machine's PATH selects is newer than the one running (`lib`, its
 * `scripts/lib`) and has a launcher of its port, give `upgrade <args>` (the command's own words, `--json` included) to it
 * and answer its exit status. Undefined, and nothing printed, when there is no such jig, it is not newer, or this run was
 * handed off already: the run lands it itself. The line it says goes to stderr, unless `--quiet`; nothing goes to stdout
 * first, so under `--json` the newer jig writes the whole envelope.
 */
export async function landHandoff(args: readonly string[], env: Env, cwd: string, lib: string | undefined, err: (t: string) => void): Promise<number | undefined> {
  if (handedOff(env) || lib === undefined) return undefined;
  const source = globalSource(env);
  if (source === undefined) return undefined;
  const running = sourceDeclared(paths.resolve(lib, "..", ".."));
  const theirs = sourceDeclared(source);
  if (!versionNewer(theirs === "" ? running : theirs, running)) return undefined;
  const launcher = portLauncher(source);
  if (launcher === undefined) return undefined;
  if (!args.includes("--quiet")) err(`upgrade: this jig is ${running}; handing --land to ${theirs} from ${source}\n`);
  return handOver(launcher, ["upgrade", ...args], cwd, env, running);
}
