// A real linked git worktree for the tests of "git is answered on this machine" (profile-git-on-host.test.ts, profile-generic.test.ts,
// profile-shell.test.ts): a repository with one commit and a worktree beside it, whose `.git` is a file naming an absolute path of
// this machine — the shape a task worktree has, and the one a container does not have.

import fs from "node:fs";
import path from "node:path";
import { tmpDir } from "./helpers.ts";
import { git } from "./task-helpers.ts";

export { git };

/**
 * A repository (`main`) of the committed `files`, and a linked worktree of it (`wt`); `root` is the worktree. The worktree's
 * `.git` is a file, never a directory.
 */
export function linkedWorktree(t: { after(fn: () => void): void }, files: Record<string, string>): { readonly base: string; readonly root: string } {
  const base = tmpDir(t);
  const main = path.join(base, "main");
  const root = path.join(base, "wt");
  fs.mkdirSync(main);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(main, rel)), { recursive: true });
    fs.writeFileSync(path.join(main, rel), text);
  }
  git(main, "init", "-q", "-b", "main");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", root, "-b", "task");
  if (!fs.statSync(path.join(root, ".git")).isFile()) throw new Error("a linked worktree's .git must be a file");
  return { base, root };
}

/** The host environment of a profile run: this machine's PATH (it holds git), and git kept from looking above `root`. */
export function worktreeEnv(root: string): Record<string, string | undefined> {
  return { PATH: process.env["PATH"], HOME: root, GIT_CEILING_DIRECTORIES: path.dirname(root) };
}
