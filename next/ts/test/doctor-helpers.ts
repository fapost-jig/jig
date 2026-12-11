// Shared by the doctor-*.test.ts files (task bash-tests-to-ts-7, moved from tests/doctor.t.sh): `jig doctor` run in-process
// in a project, and the pieces its bash tests built by hand (a home with a git identity, a stand-in for the machine-wide jig
// that is a git checkout of its own, a source released again after a change).

import fs from "node:fs";
import path from "node:path";
import { fixedClock } from "../src/core/clock.ts";
import type { Ctx } from "../src/core/context.ts";
import { doctor } from "../src/core/doctor/doctor.ts";
import type { DoctorProbes } from "../src/core/doctor/doctor.ts";
import { tmpDir } from "./helpers.ts";
import { PATH_NO_JIG, withNode } from "./status-head-helpers.ts";
import { execWith, git, jig } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";

/** `jig doctor` in `dir` with no global jig on PATH (unless `o.env.PATH` says one), the node of this machine answering, a pipe's form. */
export function doctorIn(dir: string, o: JigOpts = {}): Promise<Result> {
  return jig(dir, ["doctor"], { ...withNode, ...o, env: { PATH: PATH_NO_JIG, ...o.env } });
}

/** A home directory whose global git configuration names a person (`git config --global user.name ...`). */
export function homeWithIdentity(t: TestCtx): string {
  const home = tmpDir(t);
  fs.writeFileSync(path.join(home, ".gitconfig-test"), "[user]\n\tname = Doctor Test\n\temail = doctor@example.com\n");
  return home;
}

/** The report of `doctor()` itself outside any repository: no global jig, the link probe answering `kind`, the git identity of `home`. */
export async function reportOutside(
  t: TestCtx,
  kind: ReturnType<DoctorProbes["linkKind"]>,
  home: string,
  env: Record<string, string> = {},
): Promise<{ rc: number; out: string; gitVersion: string }> {
  const dir = tmpDir(t);
  const base: Ctx = { root: dir, exec: execWith(home, undefined), clock: fixedClock(1790000000), env: { PATH: PATH_NO_JIG, HOME: home, TMPDIR: dir, ...env } };
  let out = "";
  const rc = await doctor({
    base,
    root: undefined,
    project: () => {
      throw new Error("no project outside a repository");
    },
    stdoutTerminal: false,
    out: (s) => (out += s),
    probes: { linkKind: () => kind },
    launcher: undefined,
  });
  return { rc, out, gitVersion: git(dir, "--version").trim() };
}

/** A line of a report, by the words it starts with (`warn  agent.git: ...`): every line that starts so. */
export const linesStarting = (out: string, start: string): string[] => out.split("\n").filter((l) => l.startsWith(start));
