// Shared by the upgrade-*.test.ts files (task bash-tests-to-ts-7, moved from tests/upgrade.t.sh): what the
// bash tests' `fixture_jig_repo`, `_unit_project`, `_unit_source` (source v2), `_mk_source_v2_section`, `_upgrade_merge_project`
// and `_upgrade_global_path` did, written for the port run in-process with the real git and a fake forge.
//
// A "newer source" here declares the SAME version as the running code: a real run whose source declares a newer version is
// handed to that source's own launcher as a process (core/install/handoff.ts), and that is the scenario of
// upgrade-handoff.test.ts, not of these. The sources differ by content (a changed profile script, a new skill, a changed
// template) and are released again after each change, since a copy-mode install takes released code only.

import fs from "node:fs";
import path from "node:path";
import { commitAll, copyProject, plainRepo, prototype } from "./fixture-helpers.ts";
import { PATH_NO_JIG, asInstalled, releaseSource, sharedSource } from "./status-head-helpers.ts";
import { PINNED_NOW, git, jig, localConfig, ok, writeFile } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

export { PATH_NO_JIG, asInstalled, releaseSource, sharedSource, copyProject, plainRepo, commitAll };
export { git, jig, ok, writeFile, localConfig, PINNED_NOW };
export type { JigOpts, Result, TestCtx };

/** The stdout and stderr of a run together (the `$OUT` of the bash tests). */
export const both = (r: Result): string => r.out + r.err;

/** The version the running code (this checkout) declares: the version every source below declares too. */
export const RUNNING: string = (() => {
  const m = /^JIG_VERSION="(.+)"$/m.exec(fs.readFileSync(path.join(repoRoot, "scripts", "lib", "version.sh"), "utf8"));
  if (m?.[1] === undefined) throw new Error("scripts/lib/version.sh declares no version");
  return m[1];
})();

/** A copy of the released source `src` (its repository included) in a directory of the test's own. */
export function copySource(t: TestCtx, src: string = sharedSource()): string {
  const dir = tmpDir(t);
  fs.cpSync(src, dir, { recursive: true });
  return dir;
}

/** `fixture_release_source`: a source changed by a test is released again. */
export const rerelease = (dir: string): string => {
  releaseSource(dir);
  return dir;
};

const NEW_SKILL = `---
name: jig-newthing
description: fixture skill added in source-v2
---
# jig-newthing
Run \`/jig-newthing\` to do the thing.
`;

/**
 * `fixture_source_v2_build`: a released copy of the framework with a changed profile script and a brand-new skill (with a slash
 * invocation, so the codex transform is exercised on install too). Same declared version as the running code.
 */
function buildSourceV2(t: TestCtx): string {
  const dir = copySource(t);
  fs.appendFileSync(path.join(dir, "profiles/generic/verify.sh"), "\n# v2 marker\n");
  writeFile(dir, "skills/jig-newthing/SKILL.md", NEW_SKILL);
  return rerelease(dir);
}

/** The source v2, built once per process and never changed: a test that changes one copies it with `copySource`. */
export const sourceV2 = (): string => prototype("upgrade-project-source-v2", (t) => buildSourceV2(t));

/** `_mk_source_v2_section`: a source v2 whose Jig section of AGENTS.md differs (the only thing that makes a section upgrade non-trivial). */
export function withSectionChange(dir: string): string {
  const file = path.join(dir, "templates", "AGENTS.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^## Workflow$/m, "## Workflow\n\nA brand new sentence from source-v2."));
  return rerelease(dir);
}

/** A source v2 with that change, built once. */
export const sourceV2Section = (): string => prototype("upgrade-project-source-v2-section", (t) => withSectionChange(copySource(t, sourceV2())));

/** A project: a repository on `main` with Jig installed from `src` (copy mode, claude and codex), nothing committed after the init. */
export async function installFrom(t: TestCtx, src: string, ...initArgs: string[]): Promise<string> {
  const dir = plainRepo(t);
  await ok(dir, ["init", "--from", src, ...initArgs]);
  return dir;
}

/** `fixture_jig_repo`: a copy of the project the shared source installed into, nothing committed after the init. */
export async function installedProject(t: TestCtx): Promise<string> {
  const src = await (prototype("upgrade-project-installed", (c) => installFrom(c, sharedSource())) as Promise<string>);
  return copyProject(t, src);
}

/** `_unit_project`: an installed project with its install committed on main, the way a real one stands before an upgrade. */
export async function unitProject(t: TestCtx): Promise<string> {
  const src = await (prototype("upgrade-project-unit", async (c) => {
    const dir = await installFrom(c, sharedSource());
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "jig init");
    return dir;
  }) as Promise<string>);
  return copyProject(t, src);
}

/** The text of a project's file. */
export const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
export const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** The current branch of a repository. */
export const branchOf = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();

/** The list of branches matching a pattern. */
export const branches = (dir: string, pattern: string): string => git(dir, "branch", "--list", pattern).trim();

/** The first line `jig.version:` of a project's manifest. */
export const manifestVersion = (dir: string): string => /^jig\.version: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1] ?? "";

/** `jig upgrade <args>` in `dir`. */
export const upgrade = (dir: string, args: readonly string[], o: JigOpts = {}): Promise<Result> => jig(dir, ["upgrade", ...args], o);

/** The run's options for a PATH whose only `jig` is `<global>/scripts/jig` (`_upgrade_global_path`): no link is made. */
export const withGlobal = (global: string): JigOpts => ({ env: { PATH: [path.join(global, "scripts"), PATH_NO_JIG].join(path.delimiter) } });

/** The options of `jig_installed <cmd>`: the project's own copy of Jig, which is no framework checkout; a PATH with `global`'s jig, or with none. */
export const installedOpts = (dir: string, global?: string): JigOpts => ({ ...asInstalled(dir), ...(global === undefined ? { env: { PATH: PATH_NO_JIG } } : withGlobal(global)) });

/** `jig_installed upgrade ...` (`jig_installed_without_global` when `global` is left out). */
export const upgradeInstalled = (dir: string, args: readonly string[], global?: string): Promise<Result> => jig(dir, ["upgrade", ...args], installedOpts(dir, global));

/** `_upgrade_foreign_manifest`: another machine's install path as the source, committed. */
export function foreignManifest(dir: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.source:.*$/m, "jig.source: /nonexistent/someone-else/.local/share/jig"));
  git(dir, "add", ".ai/manifest");
  git(dir, "commit", "-q", "-m", "manifest from another machine");
}

/** Rewrite the manifest's `jig.source` line, and commit it. */
export function recordSource(dir: string, source: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.source:.*$/m, `jig.source: ${source}`));
  git(dir, "add", ".ai/manifest");
  git(dir, "commit", "-q", "-m", "manifest records the source");
}

/** Declare `version` in a framework copy and release it again. */
export function declare(dir: string, version: string): string {
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), `${version}\n`);
  const sh = path.join(dir, "scripts", "lib", "version.sh");
  fs.writeFileSync(sh, fs.readFileSync(sh, "utf8").replace(/^JIG_VERSION=.*$/m, `JIG_VERSION="${version}"`));
  return rerelease(dir);
}

/** One key of the project's `.ai/config.yaml` rewritten, and committed. */
export function commitConfig(dir: string, key: string, value: string, message = `config ${key}`): void {
  setConfig(dir, key, value);
  git(dir, "commit", "-q", "-am", message);
}

/** A bare `origin` for the project, with `main` pushed (`git init --bare` and `git push origin main`). */
export function addBareOrigin(t: TestCtx, dir: string): string {
  const remote = tmpDir(t);
  git(remote, "init", "-q", "--bare", ".");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "origin", "main");
  return remote;
}

/** Whether `ref` exists in the repository. */
export function hasRef(dir: string, ref: string): boolean {
  try {
    git(dir, "show-ref", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
}
