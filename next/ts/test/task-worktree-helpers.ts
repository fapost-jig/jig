// Shared by task-bootstrap.test.ts and task-start-worktree.test.ts (moved from tests/bootstrap.t.sh and tests/task.t.sh, task
// bash-tests-to-ts-2): a project one level below its test's directory, so that the default `../<project>.worktrees` root
// lands inside the directory the test removes, and what the carry and the share of a task worktree are driven with.

import fs from "node:fs";
import path from "node:path";
import { git, gitEnv, jigTask, ok } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { cleanEnv, makeProject, proc, tmpDir } from "./helpers.ts";

/** What a test that makes a link skips with on Windows: its runs are held to the known failures of the link scenes. */
export const linkScene = { skip: process.platform === "win32" ? "makes symbolic links, which the Windows run is not held to" : false };

/** What a test that writes into a read-only directory skips with on Windows, where such a directory still takes files. */
export const readonlySkip = { skip: process.platform === "win32" ? "a read-only directory still takes files on Windows" : false };

/** The paths the tests carry or share, kept out of git as every project with an install step does (`bootstrap_ignore`). */
export const IGNORED = "vendor/\nnode_modules/\npackages/\ndata/\nconfig/\n.env\n";

/** The profile `php` declares for the carry (profiles/php/profile.yaml): what `composer.json` activates in a real project. */
const PHP = "name: php\ndetect: [composer.json]\ncarry: [vendor]\nlock: [composer.lock]\ninstall: composer install\n";

export interface NestedOpts {
  /** Lines appended to `.ai/config.yaml`. */
  readonly config?: string;
  /** Activate the `php` profile (carry `vendor`, lock `composer.lock`), as a `composer.json` does. */
  readonly php?: boolean;
}

/**
 * A committed project at `<tmp>/repo` (`bootstrap_setup_nested`, `task_setup_nested`): its config and ignore rules tracked, a
 * README, the derived-state paths ignored; the tree is clean. `php` installs the profile of that name.
 */
export function nestedProject(t: TestCtx, o: NestedOpts = {}): string {
  const base = tmpDir(t);
  const dir = path.join(base, "repo");
  fs.mkdirSync(dir);
  makeProject(dir, `git.base_branch: main\n${o.php === true ? "profiles: [php]\n" : ""}${o.config ?? ""}`);
  fs.writeFileSync(path.join(dir, ".gitignore"), `.ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n${IGNORED}`);
  fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  if (o.php === true) {
    for (const [name, yaml] of [["generic", "name: generic\ndetect: always\n"], ["php", PHP]] as const) {
      fs.mkdirSync(path.join(dir, ".ai", "profiles", name), { recursive: true });
      fs.writeFileSync(path.join(dir, ".ai", "profiles", name, "profile.yaml"), yaml);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "snapshot");
  return dir;
}

/** What a command printed on either stream (`run` of the bash tests). */
export const both = (r: Result): string => r.out + r.err;

/** Append to the project's tracked `.ai/config.yaml`, as `printf '...' >> .ai/config.yaml` does (not committed). */
export function addConfig(dir: string, text: string): void {
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), text);
}

/** Commit what `dir` holds. */
export function commitAll(dir: string, msg = "more"): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
}

/** A directory that is a separate repository for Jig's eyes (a `.git` directory), at the cost of no git process. */
export function fakeRepo(dir: string): void {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.php"), "package\n");
}

/** A repository of its own with one commit and no remote: a package under edit (`share_repo`). */
export function shareRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const env = cleanEnv(gitEnv(dir));
  proc("git", ["init", "-q"], { cwd: dir, env });
  fs.writeFileSync(path.join(dir, "index.php"), "package\n");
  proc("git", ["add", "index.php"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "package"], { cwd: dir, env });
}

/** `task new <id>`, then `task start <id> --worktree <args>`: the worktree's path (stdout) and the whole result. */
export async function startWorktree(dir: string, id: string, args: readonly string[] = [], o: JigOpts = {}): Promise<{ r: Result; wt: string }> {
  await ok(dir, ["task", "new", id]);
  return startFiled(dir, id, args, o);
}

/** `task start <id> --worktree <args>` for a task already filed. */
export async function startFiled(dir: string, id: string, args: readonly string[] = [], o: JigOpts = {}): Promise<{ r: Result; wt: string }> {
  const r = await jigTask(dir, ["start", id, "--worktree", ...args], o);
  return { r, wt: r.out.replace(/\n$/, "") };
}

/** The state of a task, as `jig task show` prints it. */
export const show = async (dir: string, id: string): Promise<string> => ok(dir, ["task", "show", id]);

/** The value of a line of `jig task show` (`sed -n 's/^key: //p'`). */
export async function shown(dir: string, id: string, key: string): Promise<string> {
  const line = (await show(dir, id)).split("\n").find((l) => l.startsWith(`${key}: `));
  return line === undefined ? "" : line.slice(key.length + 2);
}

/** `git status --porcelain` in a tree. */
export const dirt = (tree: string): string => git(tree, "status", "--porcelain");
