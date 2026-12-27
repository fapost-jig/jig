// A clone whose finished tasks stand in worktrees of their own, for the hk-kept-*.test.ts files: what housekeeping keeps a worktree
// for, the item `jig status` makes of it, and the next run after the step the item names. The clone is built once per file and
// copied for each test, its worktrees with it; a run is the whole of core/housekeeping/housekeeping.ts through a core context.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { worktreeRetire } from "../src/core/housekeeping/worktree.ts";
import { keptItems } from "../src/core/status/kept.ts";
import { commitAll, copyProject, coreCtx, git, gitEnv, prototype, readFile, writeFile } from "./kit.ts";
import type { CoreCtxOpts, TestCtx } from "./kit.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";

/** What a test that makes a link skips with on Windows: a task's worktree reaches its workspace through one. */
export const noLinks = { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false };

export type Item = ReturnType<typeof keptItems>[number];

export interface Clone {
  /** The checkout housekeeping runs in. */
  readonly dir: string;
  /** The worktree of a task. */
  wt(id: string): string;
}

/** Where a worktree stands: under the root Jig makes them in, or beside it, where Jig did not make it. */
type Where = "ours" | "foreign";
const treeOf = (where: Where, id: string): string => (where === "ours" ? `repo.worktrees/${id}` : `manual-${id}`);

/** The state of a finished task whose branch was cut from `fork`. */
export function finished(dir: string, id: string, branch: string, fork: string): void {
  const keys = { task_id: id, class: "T0", branch, base_commit: fork, status: "consolidated", knowledge_consolidated: "true", created_at: "2026-11-26", updated_at: "2026-11-26" };
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(keys).map(([k, v]) => `${k}: ${v}\n`).join(""));
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** Git at a time of its own for each call, after now: ancestry tells a branch's own commit from one the base had by when each ref moved. */
export function clockedGit(): (dir: string, ...args: string[]) => string {
  let now = Math.floor(Date.now() / 1000);
  return (dir, ...args) => {
    const date = `@${(now += 10)} +0000`;
    const r = proc("git", args, { cwd: dir, env: cleanEnv({ ...gitEnv(dir), GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }) });
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
}

/** One worktree per id: the task's branch committed to there, fast-forwarded into main, and the task closed. */
function build(t: TestCtx, where: Where, ids: readonly string[]): string {
  const base = fs.realpathSync.native(tmpDir(t));
  const dir = path.join(base, "repo");
  fs.mkdirSync(path.join(base, "repo.worktrees"));
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\nlocal/\nvendor/\n");
  commitAll(dir, "config");
  const at = clockedGit();
  for (const id of ids) {
    const wt = path.join(base, treeOf(where, id));
    const fork = at(dir, "rev-parse", "main");
    at(dir, "worktree", "add", "-q", "-b", `task/${id}`, wt, "main");
    writeFile(wt, `${id}.txt`, "work\n");
    at(wt, "add", `${id}.txt`);
    at(wt, "commit", "-q", "-m", `work for ${id}`);
    at(dir, "merge", "-q", "--ff-only", `task/${id}`);
    finished(dir, id, `task/${id}`, fork);
  }
  return base;
}

/** A path as git and Jig write it, on Windows too: git knows a worktree by the end `/.git` of its `gitdir` file, and not by `\.git`. */
const slashed = (p: string): string => p.split(path.sep).join("/");

/** The test's own clone, with a worktree for each of `ids`; its paths are `slashed`. */
export function clone(t: TestCtx, ids: readonly string[] = ["T-1"], where: Where = "ours"): Clone {
  const src = prototype(`hk-kept-${where}-${ids.join("-")}`, (bt) => build(bt, where, ids));
  const base = slashed(fs.realpathSync.native(copyProject(t, src)));
  const dir = `${base}/repo`;
  const wt = (id: string): string => `${base}/${treeOf(where, id)}`;
  for (const id of ids) {
    // Git keeps a worktree and its repository apart by absolute paths: the copy's are its own.
    const own = `${dir}/.git/worktrees/${path.basename(wt(id))}`;
    fs.writeFileSync(`${own}/gitdir`, `${wt(id)}/.git\n`);
    // Git hides a worktree's `.git` on Windows, where a hidden file cannot be opened to be written anew.
    fs.rmSync(`${wt(id)}/.git`);
    fs.writeFileSync(`${wt(id)}/.git`, `gitdir: ${own}\n`);
    // As `jig task start --worktree` leaves it: the clone's whole task folder, linked.
    if (where === "ours") {
      fs.mkdirSync(path.join(wt(id), ".ai", "workspace"), { recursive: true });
      fs.symlinkSync(path.join(dir, ".ai", "workspace", "tasks"), path.join(wt(id), ".ai", "workspace", "tasks"), "dir");
    }
  }
  return { dir, wt };
}

/** One housekeeping run, another process's as far as git's answers go: its exit status and what it printed. */
export async function run(dir: string, args: readonly string[] = ["--verbose"], o: CoreCtxOpts = {}): Promise<{ code: number; text: string }> {
  let text = "";
  const code = await housekeeping(coreCtx(dir, o), args, { out: (s) => (text += s), err: (s) => (text += s) });
  return { code, text };
}

/** A dry run, which says what a run would do and leaves the log as it was: what it printed. */
export async function dryRun(c: Clone): Promise<string> {
  const log = (): string => readFile(c.dir, ".ai/runtime/housekeeping.log");
  const before = log();
  const r = await run(c.dir, ["--dry-run", "--verbose"]);
  assert.equal(r.code, 0, r.text);
  assert.equal(log(), before, "a dry run wrote to the log");
  return r.text;
}

/** What stands for the time of the run in an item's detail. */
export const NOTE = "housekeeping at NOW";
export const items = (dir: string): Item[] => keptItems(coreCtx(dir), NOTE);

/** A run that keeps the worktree of T-1: the one item it leaves, and what the run printed. */
export async function keptOnce(c: Clone, o: CoreCtxOpts = {}): Promise<{ item: Item; text: string }> {
  const r = await run(c.dir, ["--verbose"], o);
  assert.equal(r.code, 0, r.text);
  const [item, ...more] = items(c.dir);
  assert.ok(item !== undefined && more.length === 0, r.text);
  assert.deepEqual([item.kind, item.stype, item.sid, item.tasks], ["worktree-kept", "task", "T-1", "T-1"]);
  return { item, text: r.text };
}

/** One look at the worktree of T-1 alone, for a second case of a reason a run has shown: it is kept, and the line the log has of it. */
export async function looked(c: Clone): Promise<string> {
  assert.equal(await worktreeRetire(coreCtx(c.dir), false, "T-1", c.wt("T-1"), { line: "", note: "" }), false);
  return readFile(c.dir, ".ai/runtime/housekeeping.log").trimEnd().split("\n").at(-1) ?? "";
}

/** After the step: the next run settles the task, takes its worktree, and nothing is kept. */
export async function settles(c: Clone): Promise<void> {
  const r = await run(c.dir);
  assert.equal(r.code, 0, r.text);
  assert.ok(!fs.existsSync(c.wt("T-1")), `the worktree is still there after the step: ${r.text}`);
  assert.deepEqual(items(c.dir), []);
  assert.ok(!fs.existsSync(path.join(c.dir, ".ai/workspace/tasks/T-1")), "the task was not settled");
}

/** What `jig status --json` carries of the one kept worktree of T-1. */
export const keptAs = (c: Clone, reason: string, over: { cause?: string; ignored?: string; holds?: string; said?: string } = {}): Item["kept"] => ({
  reason,
  cause: over.cause ?? null,
  worktrees: [{ task: "T-1", path: c.wt("T-1"), ignored: over.ignored ?? null, holds: over.holds ?? null, said: over.said ?? null }],
});

/** The step for uncommitted changes. */
export const CARRY = "Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere.";
/** The closing words of a step in a worktree Jig made. */
export const AFTER = " The next housekeeping then removes the worktree, or names what else keeps it.";

// --- a repository in an ignored folder --------------------------------------------------------------------------------

export const NOWHERE = "A worktree was kept: it has work that is nowhere else in an ignored folder";
export const NOTHING = "if you need nothing from it.";

/** A repository with one commit and no remote, in the ignored `local/` of the worktree. */
export function notebook(c: Clone): string {
  const repo = path.join(c.wt("T-1"), "local/notebook");
  writeFile(repo, "notes.txt", "notes\n");
  git(repo, "init", "-q");
  commitAll(repo, "never pushed");
  return repo;
}

/** The repository's commits pushed to a new bare origin. */
export function publish(c: Clone, repo: string): void {
  const bare = path.join(path.dirname(c.dir), "nested-origin.git");
  git(c.dir, "init", "-q", "--bare", bare);
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", "HEAD");
}

// --- the removal ---------------------------------------------------------------------------------------------------------

/** Whether a call is git's removal of a worktree. */
export const removes = (cmd: string, args: readonly string[]): boolean => cmd === "git" && args.includes("worktree") && args.includes("remove");
