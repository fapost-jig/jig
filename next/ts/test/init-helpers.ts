// Shared by the init-*.test.ts files (task bash-tests-to-ts-7, moved from tests/init.t.sh): what the bash tests' `fixture_repo`,
// `fixture_jig_repo`, `fixture_release_source`, `fixture_unreleased_source` and `_init_stack_source` did, for `jig init` run
// in-process by the port against a released source built once per process.

import fs from "node:fs";
import path from "node:path";
import { prototype } from "./fixture-helpers.ts";
import { copySource, installedProject, read, rerelease, RUNNING, both } from "./upgrade-project-helpers.ts";
import { git, jig, plainRepo, sharedSource, writeFile } from "./upgrade-project-helpers.ts";
import type { Result, TestCtx } from "./upgrade-project-helpers.ts";

export { copySource, installedProject, read, rerelease, RUNNING, both, git, jig, plainRepo, sharedSource, writeFile };
export type { Result, TestCtx };

/** `jig init --from <the shared released source> <args>`; another source when `src` is given. */
export const initIn = (dir: string, args: readonly string[] = [], src: string = sharedSource()): Promise<Result> => jig(dir, ["init", "--from", src, ...args]);

/** A path of the project, joined. */
export const at = (dir: string, rel: string): string => path.join(dir, ...rel.split("/"));

/** Whether the project has the path (a link counts, whatever it points at). */
export const has = (dir: string, rel: string): boolean => {
  try {
    fs.lstatSync(at(dir, rel));
    return true;
  } catch {
    return false;
  }
};

/** The lines of a project's text file. */
export const linesOf = (dir: string, rel: string): string[] => read(dir, rel).split("\n");

/** `sed -n 's/^<key>: //p'`: the value of the first `key:` line of a file, or "". */
export function keyValue(dir: string, rel: string, key: string): string {
  const line = linesOf(dir, rel).find((l) => l.startsWith(`${key}: `));
  return line === undefined ? "" : line.slice(key.length + 2);
}

/** The `profiles:` value of the project's config. */
export const cfgProfiles = (dir: string): string => keyValue(dir, ".ai/config.yaml", "profiles");

/** The `adapters:` value of the project's config. */
export const cfgAdapters = (dir: string): string => keyValue(dir, ".ai/config.yaml", "adapters");

/** The value a fresh config declares for git.base_branch (the template's own trailing comment stays on the line). */
export const cfgBaseBranch = (dir: string): string => /^git\.base_branch: (\S+)/m.exec(read(dir, ".ai/config.yaml"))?.[1] ?? "";

/** The body lines of the manifest: `<hash> <path>`. */
export function manifestBody(dir: string): string[] {
  const lines = linesOf(dir, ".ai/manifest");
  return lines.slice(lines.indexOf("---") + 1).filter((l) => l !== "");
}

/** The hash a manifest records for a path, or undefined when it lists none. */
export const manifestHash = (dir: string, rel: string): string | undefined => manifestBody(dir).find((l) => l.endsWith(` ${rel}`))?.split(" ")[0];

/** An empty directory made into a repository whose HEAD names `branch` and has no commit yet. */
export function unbornRepo(t: TestCtx, branch: string): string {
  const dir = plainRepo(t);
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  git(dir, "init", "-q", ".");
  git(dir, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
  return dir;
}

/** `_init_stack_source`: a released copy of the shared source with two more stock profiles: `zbase` (detected by zb.txt) and `ztop`, a layer over it (zt.txt). */
export const initStackSource = (): string =>
  prototype("init-stack-source", (t) => {
    const dir = copySource(t);
    writeFile(dir, "profiles/zbase/profile.yaml", "name: zbase\ndetect: [zb.txt]\n");
    writeFile(dir, "profiles/zbase/verify.sh", "#!/usr/bin/env bash\nexit 0\n");
    writeFile(dir, "profiles/ztop/profile.yaml", "name: ztop\ndetect: [zt.txt]\nextends: zbase\n");
    return rerelease(dir);
  });

/** A project's own profile `mine` that extends `zbase`, listed in the config beside generic. */
export function addProjectLayer(dir: string, extendsName: string): void {
  writeFile(dir, ".ai/profiles/mine/profile.yaml", `name: mine\nextends: ${extendsName}\n`);
  writeFile(dir, ".ai/config.yaml", "profiles: [generic, mine]\nadapters: [claude, codex]\n");
}

/** An unreleased source: a copy of the released source with one commit past its release tag. */
export function unreleased(t: TestCtx): { dir: string; sha: string } {
  const dir = copySource(t);
  fs.appendFileSync(path.join(dir, "profiles", "generic", "profile.yaml"), "\n# past the release tag\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", "past the release tag");
  return { dir, sha: git(dir, "rev-parse", "--short=7", "HEAD").trim() };
}
