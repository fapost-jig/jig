// Shared by the upgrade-{report,land,unreleased,merge,stack}.test.ts files (task bash-tests-to-ts-7, moved from
// tests/upgrade.t.sh): what the bash tests' `_report_scenario`, `_land_project`, `_upgrade_merge_project`, `_stack_source`,
// `_unit_unreleased_source`, `_unit_project_from` and `_tree_gone` did, written for the port run in-process with the real git and a
// fake forge. Builds on upgrade-project-helpers.ts (never edited): a "newer source" declares the running version, so the running code does
// the work itself.

import fs from "node:fs";
import path from "node:path";
import { setConfig } from "./config-helpers.ts";
import { forge } from "./task-helpers.ts";
import type { Forge, ForgeAnswer } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";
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

export const BRANCH = `jig/upgrade-${RUNNING}`;
export const PR = "https://github.com/example/example/pull/7";
export const esc = (s: string): string => s.replace(/[.\\/+()*?[\]{}^$|]/g, "\\$&");

/** Options of a run that must never find a maintainer's global jig on PATH (a `--land` is handed to a newer one). */
export const NO_GLOBAL = { env: { PATH: PATH_NO_JIG } } as const;

/** `_unit_project_from <version>`: the manifest on main records `version`, so the upgrade that follows comes from it. */
export function backdate(dir: string, version: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
  git(dir, "commit", "-q", "-am", `back-date to ${version}`);
}

/** `_tree_gone`: Jig's tree and the clone's write lock are not left behind. */
export function treeGone(dir: string): { tree: boolean; lock: boolean } {
  const common = path.resolve(dir, git(dir, "rev-parse", "--git-common-dir").trim());
  return { tree: fs.existsSync(path.join(common, "jig", "tree")), lock: fs.existsSync(path.join(dir, ".ai/runtime/writes/lock/busy/run")) };
}

/** The refs of a repository that match `pattern` (`git branch --list`), trimmed. */
export const listed = (dir: string, pattern: string): string => git(dir, "branch", "--list", pattern).trim();

// --- a project with GitHub as its forge, an origin, and a fake `gh` that merges what is shipped ---------------------------------

/** A fake `gh` that opens, checks and merges what an upgrade ships (`_upgrade_merge_project`'s stub), and what it was asked. */
export interface MergingGh {
  readonly forge: Forge;
  /** What `pr checks` answers: pass, fail, pending, or empty for "no checks at all". Change it between runs. */
  checks: string;
  /** The arguments of each `pr merge` call, joined by spaces. */
  readonly merges: string[];
}

/**
 * The fake `gh` of `_upgrade_merge_project`: `pr view` answers with the head of the branch the last `pr create` named (the bash
 * fake took the newest upgrade branch by commit time, which ties within a second with a person's commit on an older one), or
 * the newest upgrade branch before any; `pr merge` moves the remote's main.
 */
export function mergingGh(dir: string, remote: string, checks = "pass\n"): MergingGh {
  const state: MergingGh = { forge: undefined as unknown as Forge, checks, merges: [] };
  let created = "";
  const answer = (args: readonly string[]): ForgeAnswer => {
    switch (`${args[0] ?? ""} ${args[1] ?? ""}`) {
      case "auth status":
        return { code: 0 };
      case "pr list":
        return { stdout: "null\n" };
      case "pr create": {
        const at = args.indexOf("--head");
        if (at >= 0) created = args[at + 1] ?? "";
        return { stdout: `${PR}\n` };
      }
      case "pr view": {
        const head = created !== ""
          ? git(dir, "rev-parse", `refs/heads/${created}`).trim()
          : git(dir, "for-each-ref", "--sort=-committerdate", "--count=1", "--format=%(objectname)", "refs/heads/jig/upgrade-*").trim();
        return { stdout: `false ${head}\n` };
      }
      case "repo view":
        return { stdout: "true true true\n" };
      case "pr checks":
        return { stdout: state.checks };
      case "pr merge":
        state.merges.push(args.join(" "));
        git(remote, "update-ref", "refs/heads/main", args[4] as string);
        return { code: 0 };
      default:
        return { code: 1, stderr: `unexpected gh call: ${args.join(" ")}\n` };
    }
  };
  (state as { forge: Forge }).forge = forge([{ cmd: "gh", match: /^/, answer }]);
  return state;
}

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

/** A project's `.gitignore` gains `rule`, committed and pushed (`printf ... >> .gitignore; git commit; git push origin main`). */
export function ignorePath(dir: string, rule: string): void {
  fs.appendFileSync(path.join(dir, ".gitignore"), `${rule}\n`);
  git(dir, "add", ".gitignore");
  git(dir, "commit", "-q", "-m", "ignore a path");
  git(dir, "push", "-q", "origin", "main");
}

/** A pre-commit hook (a POSIX shell script git runs itself) with `body`. */
export function preCommitHook(dir: string, body: string): void {
  const hook = path.join(dir, ".git", "hooks", "pre-commit");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(hook, 0o755);
}

// --- `_land_project`: an upgrade branch pushed, its pull request open, merged or closed -----------------------------------------

export interface Land {
  readonly dir: string;
  /** The upgrade branch, `jig/upgrade-<version>`. */
  readonly branch: string;
  readonly remote: string;
  /** `gh` or `glab` as the project's forge, answering `pr list` / `mr list` with the one upgrade pull request. */
  readonly forge: Forge;
  /** The head commit of the upgrade branch. */
  readonly sha: string;
  /** `state` as the forge says it, changeable between runs: open, merged, closed, or down (the forge does not answer). */
  setState(state: string): void;
}

export interface LandOpts {
  squash?: boolean;
  forge?: "github" | "gitlab";
  /** The version the upgrade branch records, 9.9.9 unless the test runs a real upgrade whose branch it must be. */
  version?: string;
  /** Main is back-dated to this version before the branch is cut, so an upgrade to `version` is still to come. */
  from?: string;
}
export const LAND_PR = "https://github.com/example/example/pull/12";
export const LAND_MR = "https://gitlab.com/example/example/-/merge_requests/12";

/**
 * `_land_project <state> [squash] [forge]`: a committed install on main with an origin, the forge named in its config, an upgrade
 * branch `jig/upgrade-9.9.9` pushed with a manifest that records 9.9.9, and (for `merged`) origin's main holding it: moved to the
 * branch's own commit, or to a squash commit made in another clone. The checkout stands on main, at agent.git pr.
 */
export async function landProject(t: TestCtx, state: "open" | "merged" | "closed", o: LandOpts = {}): Promise<Land> {
  const kind = o.forge ?? "github";
  const version = o.version ?? "9.9.9";
  const branch = `jig/upgrade-${version}`;
  const dir = await unitProject(t);
  if (o.from !== undefined) backdate(dir, o.from);
  setConfig(dir, "forge", kind);
  git(dir, "commit", "-q", "-am", `fixture: ${kind} is the forge`);
  const remote = addBareOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  git(dir, "branch", "-q", "--set-upstream-to=origin/main", "main");
  localConfig(dir, "agent.git: pr");
  git(dir, "checkout", "-q", "-b", branch);
  bumpManifest(dir, version);
  git(dir, "commit", "-q", "-am", `Upgrade Jig to ${version}`);
  git(dir, "push", "-q", "-u", "origin", branch);
  const sha = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "main");
  if (state === "merged") {
    if (o.squash === true) {
      const work = tmpDir(t);
      fs.rmSync(work, { recursive: true, force: true });
      git(path.dirname(work), "clone", "-q", remote, work);
      git(work, "checkout", "-q", "main");
      bumpManifest(work, version);
      git(work, "commit", "-q", "-am", `Upgrade Jig to ${version} (#12)`);
      git(work, "push", "-q", "origin", "main");
    } else {
      git(dir, "push", "-q", "origin", `${sha}:refs/heads/main`);
    }
  }
  let current: string = state;
  const gh = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth" && args[1] === "token") return { code: 1 };
    if (args[0] === "auth") return { code: 0 };
    if (args[0] === "pr" && args[1] === "list") {
      if (current === "down") return { code: 1, stderr: "gh: could not reach github.com\n" };
      return { stdout: `${branch}\t${current.toUpperCase()}\t${sha}\t${LAND_PR}\n` };
    }
    return { code: 1, stderr: `unexpected gh call: ${args.join(" ")}\n` };
  };
  const glab = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth") return { code: 0 };
    if (args[0] === "mr" && args[1] === "list") {
      if (current === "down") return { code: 1, stderr: "glab: could not reach gitlab.com\n" };
      const s = current === "open" ? "opened" : current;
      const row = { iid: 12, source_branch: branch, target_branch: "main", state: s, author: { web_url: "https://gitlab.com/someone" }, sha, web_url: LAND_MR };
      return { stdout: `${JSON.stringify([row])}\n` };
    }
    return { code: 1, stderr: "glab: could not reach gitlab.com\n" };
  };
  const f = forge([
    { cmd: "gh", match: /^/, answer: gh },
    { cmd: "glab", match: /^/, answer: glab },
  ]);
  return { dir, branch, remote, forge: f, sha, setState: (s) => void (current = s) };
}

/** Rewrite `jig.version` of a project's manifest. */
export function bumpManifest(dir: string, version: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
}

/** A worktree of `branch` in a directory of the test's own (`git worktree add`), removed when the test ends. */
export function addWorktree(t: TestCtx, dir: string, branch: string): string {
  const wt = tmpDir(t);
  fs.rmSync(wt, { recursive: true, force: true });
  git(dir, "worktree", "add", "-q", wt, branch);
  t.after(() => {
    try {
      git(dir, "worktree", "remove", "--force", wt);
    } catch {
      // the repository is gone first
    }
  });
  return fs.realpathSync.native(wt);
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

/**
 * A linked worktree on `main` whose rebase stopped on a conflict, so git protects `main` while no worktree has it checked out (the
 * bash tests stop one with `rebase -i` and an `edit` step; a conflict stops one the same way and needs no editor). Returns the
 * worktree; the rebase is aborted and the worktree removed when the test ends.
 */
export function rebasingMain(t: TestCtx, dir: string): string {
  const root = git(dir, "rev-list", "--max-parents=0", "main").trim().split("\n")[0] as string;
  const other = addWorktree(t, dir, "main");
  // A branch from the first commit that adds the manifest differently: replaying the install on it conflicts.
  const side = tmpDir(t);
  fs.rmSync(side, { recursive: true, force: true });
  git(dir, "worktree", "add", "-q", "-b", "rebase-side", side, root);
  writeFile(side, ".ai/manifest", "# another manifest\n");
  git(side, "add", "-A");
  git(side, "commit", "-q", "-m", "a manifest of its own");
  git(dir, "worktree", "remove", "--force", side);
  try {
    git(other, "rebase", "rebase-side");
  } catch {
    // The conflict stops it: that is the state this makes.
  }
  if (!fs.existsSync(path.join(path.resolve(other, git(other, "rev-parse", "--git-dir").trim()), "rebase-merge"))) throw new Error("the fixture is not rebasing");
  t.after(() => {
    try {
      git(other, "rebase", "--abort");
    } catch {
      // already gone
    }
  });
  return other;
}

/** `jig config set --local <key> <value>`: the shared writer of the clone's own settings. */
export { setLocal } from "./spec-ship-helpers.ts";
