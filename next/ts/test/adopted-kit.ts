// What the tests of a review round (`jig task start --on-branch`, task review-round-on-open-pr) share: a project with `main` and
// `finish/x` one commit ahead of it, a task filed through the core, and a line added to a task's state. It imports only kit.ts,
// helpers.ts and src/core/, so a test file that imports it stays out of the dispatcher (convention-test-layers).

import fs from "node:fs";
import path from "node:path";
import { taskNew } from "../src/core/task/new.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

export const quiet = (): void => undefined;

function build(dir: string, config: string): void {
  fs.mkdirSync(dir);
  makeProject(dir, config);
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\norigin.git/\n");
  writeFile(dir, "README.md", "# fixture\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "snapshot");
  git(dir, "switch", "-q", "-c", "finish/x");
  writeFile(dir, "epic.txt", "the epic\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "epic");
  git(dir, "switch", "-q", "main");
}

/** main, and finish/x one commit ahead of it with an `epic.txt` (the pull request under review); main is checked out. */
export const roundRepo = (key: string, config = "git.base_branch: main\n") =>
  repoOnce(key, (t) => {
    const dir = path.join(tmpDir(t), "repo");
    build(dir, config);
    return dir;
  });

/** `roundRepo` with a bare `origin.git` inside it that has both branches. */
export const originRepo = (key: string, config = "git.base_branch: main\n") =>
  repoOnce(key, (t) => {
    const dir = path.join(tmpDir(t), "repo");
    build(dir, config);
    git(dir, "clone", "-q", "--bare", ".", "origin.git");
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "fetch", "-q", "origin");
    return dir;
  });

/** One commit more on origin's finish/x, which the local one does not get; the tip it has there. */
export function originAhead(dir: string): string {
  git(dir, "switch", "-q", "finish/x");
  writeFile(dir, "upstream.txt", "upstream\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "upstream");
  const tip = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "push", "-q", "origin", "finish/x");
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  git(dir, "switch", "-q", "main");
  return tip;
}

/** Whether the repository has the local branch. */
export const hasBranch = (dir: string, branch: string): boolean => git(dir, "for-each-ref", "--format=%(refname)", `refs/heads/${branch}`).trim() !== "";

/** `jig task new <id> --class T2` through the core. */
export const file = async (dir: string, id: string, cls = "T2"): Promise<void> => {
  await taskNew(coreCtx(dir), [id, "--class", cls], async () => "", quiet);
};

/** A key of a task's state file set to a value: the line is replaced where there is one, else added (the first line of a key is the one read). */
export function addState(dir: string, id: string, ...lines: string[]): void {
  const f = path.join(dir, ".ai", "workspace", "tasks", id, "state");
  let text = fs.readFileSync(f, "utf8");
  for (const line of lines) {
    const key = line.slice(0, line.indexOf(":"));
    const re = new RegExp(`^${key}:.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : `${text}${text.endsWith("\n") ? "" : "\n"}${line}\n`;
  }
  fs.writeFileSync(f, text);
}

/** The text of a task's state file. */
export const stateText = (dir: string, id: string): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "state"), "utf8");
