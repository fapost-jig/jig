// `jig self-update` through the whole CLI, for the scenario/self-update*.test.ts files: the launcher of this checkout run as a program,
// and this checkout's own install.sh as the installer of the fake releases of self-update-helpers.ts.
//
// Nothing here may touch the machine's own install: a run has a temporary HOME, a PATH of the temporary `~/.local/bin` and the
// directories of node, git, bash and the system's coreutils, and no inherited JIG_* variable.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cleanEnv, proc, repoRoot } from "./helpers.ts";
import type { Proc } from "./helpers.ts";
import { answers, bin, machine, real, release, root, versionAt } from "./self-update-helpers.ts";
import type { World } from "./self-update-helpers.ts";

export const skip = real ? false : "the installer links `jig` into a bin directory, which Windows does not give an unprivileged test";
const installSh = fs.readFileSync(path.join(repoRoot, "install.sh"), "utf8");

/** The directory of the first executable called `name` on the PATH of this process. */
const dirOf = (name: string): string | undefined =>
  (process.env["PATH"] ?? "").split(path.delimiter).find((d) => d !== "" && fs.existsSync(path.join(d, name)));

export function runEnv(w: World): NodeJS.ProcessEnv {
  const dirs = [bin(w), path.dirname(process.execPath), dirOf("git"), dirOf("bash"), "/bin", "/usr/bin"].filter((d): d is string => d !== undefined);
  for (const d of dirs.slice(1)) assert.equal(fs.existsSync(path.join(d, "jig")), false, `the machine's own jig is on the PATH of a run: ${d}`);
  return cleanEnv({ HOME: w.home, PATH: [...new Set(dirs)].join(path.delimiter), TMPDIR: w.scratch, PWD: w.tmp });
}

export const selfUpdate = (w: World, ...args: string[]): Proc => proc(process.execPath, [path.join(repoRoot, "scripts", "jig"), "self-update", ...args], { cwd: w.tmp, env: runEnv(w) });
export const versions = (w: World): string[] => fs.readdirSync(path.join(root(w), "versions")).sort();
export const link = (w: World): string => fs.readlinkSync(path.join(bin(w), "jig"));

/** A machine on version `at`, 0.1.0 or 0.2.0, the two there are; with `broken` 0.2.0 is a release that answers no version. */
export function machineAt(t: Parameters<typeof machine>[0], at: "0.1.0" | "0.2.0", o: { broken?: boolean } = {}): World {
  const w = machine(t, "real", (n) => {
    release(n, "0.1.0", { installSh, jig: answers("0.1.0") });
    release(n, "0.2.0", { installSh, jig: o.broken === true ? "#!/usr/bin/env bash\nexit 1\n" : answers("0.2.0") });
  });
  versionAt(w, `v${at}`);
  return w;
}
