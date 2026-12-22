// Shared by the upgrade-{report,unreleased,stack}.test.ts files of the old kind and by scenario/upgrade.test.ts: what the bash tests'
// `_report_scenario`, `_upgrade_merge_project`, `_stack_source` and `_unit_project_from` did, written for the port run in-process with
// the real git and a fake forge. Builds on upgrade-project-helpers.ts: a "newer source" declares the running version, so the running
// code does the work itself. The upgrade-{merge,landing,carry,...} tests of the new kind do not come here: they use upgrade-kit.ts.

import fs from "node:fs";
import path from "node:path";
import { setConfig } from "./config-helpers.ts";
import { prototype } from "./fixture-helpers.ts";
import {
  PATH_NO_JIG,
  RUNNING,
  addBareOrigin,
  copySource,
  copyProject,
  git,
  localConfig,
  rerelease,
  sourceV2,
  unitProject,
  writeFile,
} from "./upgrade-project-helpers.ts";
import type { TestCtx } from "./upgrade-project-helpers.ts";
import { backdate, esc, mergingGh } from "./upgrade-kit.ts";
import type { MergingGh } from "./upgrade-kit.ts";

// `esc` lives in upgrade-kit.ts (which does not reach the dispatcher) and is re-exported here.
export { esc };

export const BRANCH = `jig/upgrade-${RUNNING}`;

/** Options of a run that must never find a maintainer's global jig on PATH (a `--land` is handed to a newer one). */
export const NO_GLOBAL = { env: { PATH: PATH_NO_JIG } } as const;

// --- a project with GitHub as its forge, an origin, and a fake `gh` that merges what is shipped ---------------------------------

/**
 * `_upgrade_merge_project <level>`: an installed project committed on main with GitHub as its forge, a bare origin holding main,
 * this person's agent at `level` and CI given no time to wait. `from` back-dates the install, so an upgrade has something to carry.
 */
export async function mergeProject(t: TestCtx, level: string, from?: string): Promise<{ dir: string; remote: string; gh: MergingGh }> {
  const dir = await unitProject(t);
  if (from !== undefined) backdate(dir, from);
  setConfig(dir, "forge", "github");
  git(dir, "commit", "-q", "-am", "fixture: github is the forge");
  const remote = addBareOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  localConfig(dir, `agent.git: ${level}`);
  localConfig(dir, "agent.ci_timeout: 0");
  return { dir, remote, gh: mergingGh(dir, remote) };
}

// --- the manual steps and the report scenario ---------------------------------------------------------------------------------------

/** A project at `from` whose AGENTS.md section is intact, committed: `_unit_project_from <from>`. */
export async function projectFrom(t: TestCtx, from: string): Promise<string> {
  const dir = await unitProject(t);
  backdate(dir, from);
  return dir;
}

/**
 * `_report_scenario`: a project and a source that give the report one of each line: a profile file deleted, framework files
 * replaced and installed, a script the person edited (keep-modified), a skill file the person's own (keep-conflict), and an
 * AGENTS.md whose end marker is gone (keep-malformed). Built once and copied.
 */
export async function reportScenario(t: TestCtx): Promise<{ dir: string; src: string }> {
  const dir = copyProject(t, await (prototype("upgrade-scenario-report-project", reportProject) as Promise<string>));
  return { dir, src: reportSource() };
}

async function reportProject(t: TestCtx): Promise<string> {
  const dir = await unitProject(t);
  fs.appendFileSync(path.join(dir, ".ai/scripts/jig-notify-hook"), "\n# local edit\n");
  writeFile(dir, ".claude/skills/jig-newthing/SKILL.md", "pre-existing, not from jig\n");
  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, fs.readFileSync(agents, "utf8").split("\n").filter((l) => !l.includes("jig:end")).join("\n"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "local changes");
  return dir;
}

/** The source of the report scenario: the source v2 with two skills changed and the generic profile's descriptor dropped. */
export function reportSource(): string {
  return prototype("upgrade-scenario-report-source", (t) => {
    const src = copySource(t, sourceV2());
    for (const skill of ["jig-review", "jig-verify"]) fs.appendFileSync(path.join(src, "skills", skill, "SKILL.md"), "\n<!-- v2 -->\n");
    fs.rmSync(path.join(src, "profiles/generic/profile.yaml"));
    return rerelease(src);
  });
}

// --- `_stack_source`: a released source with a base profile and a top one extending it ---------------------------------------------

/** `_stack_source`: the shared source with profiles `zbase` and `ztop` (which extends it) added; `top` replaces ztop's descriptor. */
export function stackSource(t: TestCtx, top = "name: ztop\nextends: zbase\n"): string {
  const src = copySource(t);
  writeFile(src, "profiles/zbase/profile.yaml", "name: zbase\ndescription: fixture base.\n");
  writeFile(src, "profiles/zbase/verify.sh", '#!/usr/bin/env bash\necho "zbase: own: pass"\nexit 0\n');
  writeFile(src, "profiles/ztop/profile.yaml", top);
  return rerelease(src);
}
