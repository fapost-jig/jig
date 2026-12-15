// Shared by the hk-tree-*.test.ts files (task bash-tests-to-ts-5, block HK3: what a housekeeping run does with worktrees,
// the grouped report, the forge cache, the status page, the daily release check and merged branches, moved from
// tests/housekeeping.t.sh): what the bash tests' `hk_worktree_setup`, `hk_worktree_task`, `hk_epic_worktree_task`,
// `hk_foreign_worktree_task`, `hk_nested_repo`, `hk_stub_gh_lists`, `hk_stub_gh_rows` and `hk_squash_origin` did, written for the
// port run in-process with the real git and a fake forge. The project builders and `fixtureTask` are hk-policy-helpers.ts, the
// clock hk-run-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import { HK_CONFIG, taskPath, withPrograms } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { nestedProject, startFiled } from "./task-worktree-helpers.ts";
import { forge, git, gitEnv, localConfig, ok } from "./task-helpers.ts";
import type { Forge, JigOpts, TestCtx } from "./task-helpers.ts";

/** `hk_worktree_setup`: the project of `hk_setup` one level down (so the default worktree root is the test's own), committed clean. */
export function treeProject(t: TestCtx, extraConfig = ""): string {
  return nestedProject(t, { config: HK_CONFIG.replace("git.base_branch: main\n", "") + extraConfig });
}

/** A branch exists in the repository. */
export function hasBranch(dir: string, name: string): boolean {
  return proc("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: dir, env: cleanEnv(gitEnv(dir)) }).code === 0;
}

/** A commit is known to the repository. */
export function hasObject(dir: string, sha: string): boolean {
  return proc("git", ["cat-file", "-t", sha], { cwd: dir, env: cleanEnv(gitEnv(dir)) }).code === 0;
}

/** The path as git and the port know it. */
export const physical = (p: string): string => fs.realpathSync.native(p);

/** `hk_worktree_ignores <pattern>`: a project that ignores <pattern>, committed before a task is started. */
export function ignoring(c: Clock, dir: string, pattern: string): void {
  fs.appendFileSync(path.join(dir, ".gitignore"), `${pattern}\n`);
  c.git(dir, "add", ".gitignore");
  c.tick();
  c.git(dir, "commit", "-q", "-m", `ignore ${pattern}`);
}

/** `hk_nested_repo <dir>`: a repository of its own, with a commit and no remote: work that exists in no other repository. */
export function nestedRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "notes.txt"), "notes\n");
  git(dir, "add", "notes.txt");
  git(dir, "commit", "-q", "-m", "never pushed");
}

/** Put lines into a task's state, before its `created_at` line (what the bash tests did with `sed`). */
export function insertState(dir: string, id: string, ...lines: string[]): void {
  const file = taskPath(dir, id, "state");
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, text.replace(/^created_at:/m, `${lines.join("\n")}\ncreated_at:`));
}

/** `task_route_done`, the knowledge decision, and the status the test wants the task left at. */
export async function closeTask(dir: string, id: string, status: "consolidated" | "ready"): Promise<void> {
  await ok(dir, ["task", "set", id, "class", "T0"]);
  await ok(dir, ["task", "set", id, "status", "ready"]);
  await ok(dir, ["task", "set", id, "knowledge_consolidated", "true"]);
  if (status === "consolidated") await ok(dir, ["task", "set", id, "status", "consolidated"]);
}

/**
 * `hk_worktree_task <id>`: a task started in its own worktree, committed to and fast-forwarded into main, then consolidated: the
 * case housekeeping purges. The worktree's path as the port prints it.
 */
export async function worktreeTask(dir: string, c: Clock, id: string): Promise<string> {
  await ok(dir, ["task", "new", id]);
  const { r, wt } = await startFiled(dir, id);
  if (r.code !== 0) throw new Error(`task start: ${r.err}`);
  fs.writeFileSync(path.join(wt, `${id}.txt`), "work\n");
  c.git(wt, "add", `${id}.txt`);
  c.tick();
  c.git(wt, "commit", "-q", "-m", `work for ${id}`);
  c.tick();
  c.git(dir, "merge", "-q", "--ff-only", `task/${id}`);
  await closeTask(dir, id, "consolidated");
  return wt;
}

/**
 * `hk_foreign_worktree_task <id>`: the task's branch checked out in a worktree jig did not create (`../manual`, beside the
 * default root), committed to, fast-forwarded into main and closed: how an agent runtime's own session worktree looks once a task
 * was started inside it. The worktree's physical path.
 */
export async function foreignWorktreeTask(dir: string, c: Clock, id: string): Promise<string> {
  // The root exists, so what decides is the path check, not a missing root.
  fs.mkdirSync(path.join(path.dirname(dir), "repo.worktrees"), { recursive: true });
  await ok(dir, ["task", "new", id]);
  c.tick();
  const manual = path.join(path.dirname(dir), "manual");
  c.git(dir, "worktree", "add", "-q", "-b", `task/${id}`, manual, "main");
  insertState(dir, id, `branch: task/${id}`, `base_commit: ${git(dir, "rev-parse", "main").trim()}`);
  fs.writeFileSync(path.join(manual, `${id}.txt`), "work\n");
  c.git(manual, "add", `${id}.txt`);
  c.tick();
  c.git(manual, "commit", "-q", "-m", "work");
  c.tick();
  c.git(dir, "merge", "-q", "--ff-only", `task/${id}`);
  await closeTask(dir, id, "consolidated");
  return physical(manual);
}

/**
 * `hk_epic_worktree_task <id> <status> [unmerged]`: a task started in its own worktree under the default root, cut from epic/x with
 * base_branch epic/x, committed to and merged into epic/x (not into main) unless `unmerged`, then left at <status>. The worktree's
 * physical path.
 */
export async function epicWorktreeTask(dir: string, c: Clock, id: string, status: "consolidated" | "ready", merge = true): Promise<string> {
  if (!hasBranch(dir, "epic/x")) git(dir, "branch", "epic/x");
  const fork = git(dir, "rev-parse", "epic/x").trim();
  await ok(dir, ["task", "new", id]);
  c.tick();
  const root = path.join(path.dirname(dir), "repo.worktrees");
  fs.mkdirSync(root, { recursive: true });
  c.git(dir, "worktree", "add", "-q", "-b", `task/${id}`, path.join(root, id), "epic/x");
  const wt = physical(path.join(root, id));
  fs.mkdirSync(path.join(wt, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(physical(taskPath(dir, id)), path.join(wt, ".ai", "workspace", "tasks", id), "dir");
  insertState(dir, id, `branch: task/${id}`, `base_commit: ${fork}`, "base_branch: epic/x");
  fs.writeFileSync(path.join(wt, `${id}.txt`), "work\n");
  c.git(wt, "add", `${id}.txt`);
  c.tick();
  c.git(wt, "commit", "-q", "-m", `work for ${id}`);
  if (merge) {
    c.tick();
    c.git(dir, "checkout", "-q", "epic/x");
    c.git(dir, "merge", "-q", "--no-ff", "-m", `merge task/${id} into epic/x`, `task/${id}`);
    c.git(dir, "checkout", "-q", "main");
  }
  await closeTask(dir, id, status);
  return wt;
}

// --- a fake forge that answers lists ----------------------------------------------------------------------------------

/**
 * What `fixture_jig_repo` leaves that the status page and the plain report read: a manifest of the project and the dispatcher the page's
 * redraw looks for (`.ai/scripts/jig`), committed.
 */
export function jigInstalled(dir: string): void {
  fs.mkdirSync(path.join(dir, ".ai", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "manifest"), "# jig manifest.\njig.version: 0.1.0\njig.source: .\njig.mode: copy\n---\n");
  fs.writeFileSync(path.join(dir, ".ai", "scripts", "jig"), "#!/bin/sh\n");
  fs.chmodSync(path.join(dir, ".ai", "scripts", "jig"), 0o755);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig installed");
}

/** The PATH that makes `gh` and `glab` look installed. */
export { withPrograms };

/** The rows of a list the way the bash stub kept them, tab-separated; a row may end after any column. */
export const tabs = (...cols: string[]): string => cols.join("\t");

/**
 * `hk_stub_gh_lists <all-rows> <open-rows>`: GitHub as the project's forge with an origin on github.com, and a `gh` that answers
 * the list of every pull request with `all` and the open ones' checks with `open` (rows as the `--jq` makes them); `open` of
 * "FAIL" makes that second call fail. Every call is recorded in `f.calls`.
 */
export function ghLists(t: TestCtx, all: string[], open: string[] | "FAIL"): { f: Forge; o: JigOpts } {
  const f = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    { cmd: "gh", match: "--state open", answer: open === "FAIL" ? { code: 1 } : { code: 0, stdout: open.map((r) => `${r}\n`).join("") } },
    { cmd: "gh", match: /^pr /, answer: { code: 0, stdout: all.map((r) => `${r}\n`).join("") } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);
  return { f, o: { forge: f, env: withPrograms(t) } };
}

/** The forge cache's rows, with fetched_at (the fifth column, and the eleventh when there is one) replaced by `T` once its form is checked. */
export function cacheRows(dir: string): string[] {
  const text = fs.readFileSync(path.join(dir, ".ai", "runtime", "forge-cache"), "utf8");
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(cols[4] ?? "")) {
      out.push(`bad fetched_at: ${line}`);
      continue;
    }
    cols[4] = "T";
    if (cols.length >= 11) cols[10] = "T";
    out.push(cols.join("\t"));
  }
  return out;
}

/** The forge cache's rows as the file has them (its eleventh column intact). */
export function rawCacheRows(dir: string): string[][] {
  return fs
    .readFileSync(path.join(dir, ".ai", "runtime", "forge-cache"), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.split("\t"));
}

// --- a project whose branches reach a bare origin -------------------------------------------------------------------------

/** `hk_branch <name> [merge|none]`: a branch off main with one commit of its own, merged back into main by a merge commit unless `none`. */
export function branchOff(c: Clock, dir: string, name: string, how: "merge" | "none" = "merge"): void {
  const file = `${name.replaceAll("/", "-")}.txt`;
  c.tick();
  c.git(dir, "checkout", "-q", "-b", name, "main");
  fs.writeFileSync(path.join(dir, file), `${name}\n`);
  c.git(dir, "add", file);
  c.git(dir, "commit", "-q", "-m", `work on ${name}`);
  c.git(dir, "checkout", "-q", "main");
  if (how === "merge") {
    c.tick();
    c.git(dir, "merge", "-q", "--no-ff", "-m", `merge ${name}`, name);
  }
}

/**
 * `hk_squash_origin <branch>`: a local bare origin; <branch> is pushed with an upstream, then squash-merged into main and main
 * pushed, so no ancestry shows the landing. GitHub is the forge, fetch is on, and this person's agent may push (agent.git push).
 * The bare repository's path.
 */
export function squashOrigin(c: Clock, dir: string, b: string): string {
  const remote = path.join(dir, "hk-origin.git");
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "hk-origin.git/\n");
  git(dir, "init", "-q", "--bare", remote);
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "origin", "main");
  c.tick();
  c.git(dir, "checkout", "-q", "-b", b, "main");
  fs.writeFileSync(path.join(dir, "sq.txt"), "sq\n");
  c.git(dir, "add", "sq.txt");
  c.git(dir, "commit", "-q", "-m", "squash work");
  c.git(dir, "push", "-q", "-u", "origin", b);
  c.git(dir, "checkout", "-q", "main");
  c.tick();
  c.git(dir, "merge", "--squash", b);
  c.git(dir, "commit", "-q", "-m", `squashed ${b}`);
  c.git(dir, "push", "-q", "origin", "main");
  setGithubFetch(dir);
  c.git(dir, "add", "-A");
  c.git(dir, "commit", "-q", "-m", "fixture: github, fetch on");
  c.git(dir, "push", "-q", "origin", "main");
  return remote;
}

function setGithubFetch(dir: string): void {
  const file = path.join(dir, ".ai", "config.yaml");
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.startsWith("forge:") && !l.startsWith("housekeeping.fetch:"));
  fs.writeFileSync(file, `${lines.join("\n").replace(/\n+$/, "")}\nforge: github\nhousekeeping.fetch: true\n`);
  localConfig(dir, "agent.git: push");
}

/** `hk_squash_another <branch>`: a second squash-merged branch beside `squashOrigin`'s; its tip. */
export function squashAnother(c: Clock, dir: string, b: string): string {
  c.tick();
  c.git(dir, "checkout", "-q", "-b", b, "main");
  fs.writeFileSync(path.join(dir, "sq2.txt"), "sq2\n");
  c.git(dir, "add", "sq2.txt");
  c.git(dir, "commit", "-q", "-m", "more squash work");
  c.git(dir, "push", "-q", "-u", "origin", b);
  const tip = c.git(dir, "rev-parse", "HEAD").trim();
  c.git(dir, "checkout", "-q", "main");
  c.tick();
  c.git(dir, "merge", "--squash", b);
  c.git(dir, "commit", "-q", "-m", `squashed ${b}`);
  c.git(dir, "push", "-q", "origin", "main");
  return tip;
}

/** The run's git calls, kept by `countPushes`. */
export interface PushLog {
  pushes: number;
}

/**
 * `hk_stub_git_pushes`: a git that counts its pushes, and before a porcelain push runs `before` when there is one. The real git
 * answers everything.
 */
export function countPushes(before?: () => void): { log: PushLog; o: Pick<JigOpts, "wrapExec"> } {
  const log: PushLog = { pushes: 0 };
  return {
    log,
    o: {
      wrapExec: (inner) => (cmd, args, opts) => {
        if (cmd === "git" && args.includes("push")) {
          log.pushes++;
          before?.();
        }
        return inner(cmd, args, opts);
      },
    },
  };
}
