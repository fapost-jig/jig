// A task's worktree when its work is done (scripts/lib/housekeeping.sh: `_hk_worktree_retire`, `_hk_worktree_ignored`,
// `_hk_repo_holds_work`, `_hk_worktree_unshared`, `_hk_ignored_summary`, `_hk_worktree_locked`, `_hk_checkout_keep`; and
// `_task_worktree_root`, `_task_worktrees` of task.sh). The one deletion outside .ai/ (RULES.md), narrow on purpose:
// only a worktree under git.worktree_root, removed by git without --force, and only when no git inside its ignored files
// holds work that is nowhere else (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { exists, findDotGits, holdsNonLink, isDir, physicalDir } from "../storage/housekeeping.ts";
import { worktreeLeftover } from "../storage/pr.ts";
import { hkLogAt } from "./log.ts";

/** `_task_worktree_root`: where Jig makes task worktrees, absolute. */
export function worktreeRoot(ctx: JigCtx): string {
  let root = cfg(ctx, ctx.keys, "git.worktree_root", "");
  if (root === "") root = `../${paths.basename(ctx.root)}.worktrees`;
  return absoluteRoot(root) ?? `${ctx.root}/${root}`;
}

/**
 * `git.worktree_root` when it is absolute, in the port's own form: `/…`, and on Windows also `C:/…`, `C:\…` or a Git Bash
 * spelling (`/c/…`), which bash under Git Bash read as the directory it names; undefined for a relative root.
 */
export function absoluteRoot(root: string): string | undefined {
  const p = paths.fromOs(fromGitBash(root));
  return p.startsWith("/") || paths.isAbsolute(p) ? p : undefined;
}

/** `_task_worktrees`: `[branch, path]` for every other worktree with a branch out that still exists; paths physical. */
export async function taskWorktrees(ctx: JigCtx): Promise<Array<readonly [string, string]>> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return [];
  const self = physicalDir(ctx.root);
  if (self === undefined) return [];
  const rows: Array<[string, string]> = [];
  let p = "";
  let b = "";
  const push = (): void => {
    if (p !== "") rows.push([p, b]);
  };
  for (const line of text(r.stdout).split("\n")) {
    if (line.startsWith("worktree ")) {
      push();
      p = line.slice(9);
      b = "";
    } else if (line.startsWith("branch refs/heads/")) b = line.slice(18);
  }
  push();
  const out: Array<readonly [string, string]> = [];
  for (const [path0, branch] of rows) {
    if (branch === "") continue;
    const path = physicalDir(path0);
    if (path === undefined || path === self) continue;
    out.push([branch, path]);
  }
  return out;
}

/** `_task_worktree_for <branch> <worktrees>`: the worktree that has <branch> out, or "". */
export function worktreeFor(branch: string, list: ReadonlyArray<readonly [string, string]>): string {
  for (const [b, p] of list) if (b === branch) return p;
  return "";
}

/** `_hk_worktree_locked <path>`: git lists it as locked, or git cannot list worktrees at all. */
async function worktreeLocked(ctx: JigCtx, want: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return true;
  let cur = "";
  for (const line of text(r.stdout).split("\n")) {
    if (line.startsWith("worktree ")) cur = line.slice(9);
    if (line.startsWith("locked")) {
      if (cur === "") continue;
      const p = physicalDir(cur);
      if (p !== undefined && p === want) return true;
    }
  }
  return false;
}

/** `_hk_worktree_ignored <path>`: what the project ignores in the worktree, as git names it; undefined when git did not say. */
async function worktreeIgnored(ctx: JigCtx, path: string): Promise<string[] | undefined> {
  const r = await git(ctx, path, ["status", "--porcelain", "-z", "--ignored", "--untracked-files=normal"]);
  if (r.code !== 0) return undefined;
  const out: string[] = [];
  for (const e of text(r.stdout).split("\0")) if (e.startsWith("!! ")) out.push(e.slice(3));
  return out;
}

/** `_hk_repo_holds_work <repo>`: this repository holds work no other has; a git that cannot answer keeps it. */
async function repoHoldsWork(ctx: JigCtx, repo: string): Promise<boolean> {
  if ((await git(ctx, repo, ["rev-parse", "--git-dir"])).code !== 0) return true;
  const st = await git(ctx, repo, ["status", "--porcelain"]);
  if (st.code !== 0) return true;
  if (text(st.stdout) !== "") return true;
  const rem = await git(ctx, repo, ["remote"]);
  if ((rem.code === 0 ? text(rem.stdout) : "") === "") {
    const all = await git(ctx, repo, ["rev-list", "--max-count=1", "--all"]);
    if (all.code !== 0) return true;
    return text(all.stdout) !== "";
  }
  const un = await git(ctx, repo, ["rev-list", "--max-count=1", "--all", "--not", "--remotes", "--tags"]);
  if (un.code !== 0) return true;
  return text(un.stdout) !== "";
}

/** `_hk_worktree_unshared <path> <ignored>`: the first repository in the ignored files holding work nowhere else, or "". */
async function worktreeUnshared(ctx: JigCtx, path: string, list: readonly string[]): Promise<string> {
  for (const rel0 of list) {
    const rel = rel0.endsWith("/") ? rel0.slice(0, -1) : rel0;
    if (rel === "") continue;
    const p = `${path}/${rel}`;
    if (!exists(p)) continue;
    if (!`/${rel}`.endsWith("/.git") && !isDir(p)) continue;
    for (const dot of findDotGits(p)) {
      if (!dot.endsWith("/.git")) continue;
      const repo = dot.slice(0, -5);
      if (!(await repoHoldsWork(ctx, repo))) continue;
      return repo;
    }
  }
  return "";
}

/** `_hk_ignored_summary <ignored>`: up to five of those paths, Jig's own left out, then a count. */
function ignoredSummary(list: readonly string[]): string {
  let n = 0;
  let out = "";
  for (const l of list) {
    if (l === "" || /^[ \t]*$/.test(l)) continue;
    if (l.startsWith(".ai/")) continue;
    n++;
    if (n <= 5) out += (out === "" ? "" : ",") + l;
  }
  if (n > 5) out += `,+${n - 5}-more`;
  return out;
}

/** What retiring a worktree did, as a --verbose line and as a note in the grouped report. */
export interface WorktreeSay {
  line: string;
  note: string;
}

/** `_hk_worktree_retire <dry> <task-id> <path>`: false, having said why, when the worktree has to stay. */
export async function worktreeRetire(ctx: JigCtx, dry: boolean, tid: string, path: string, say: WorktreeSay): Promise<boolean> {
  const root = physicalDir(worktreeRoot(ctx)) ?? "";
  const ours = root !== "" && path.startsWith(`${root}/`);
  let reason = "";
  let ignored: string[] = [];
  let nested = "";
  if (ours && holdsNonLink(`${path}/.ai/workspace/tasks`)) reason = "own-workspace";
  if (reason === "") {
    const st = await git(ctx, path, ["status", "--porcelain"]);
    if (text(st.stdout) !== "") reason = "uncommitted-changes";
  }
  if (reason === "" && (await worktreeLocked(ctx, path))) reason = "locked";
  if (reason === "" && ours) {
    const ig = await worktreeIgnored(ctx, path);
    if (ig === undefined) {
      ignored = [];
      reason = "ignored-unknown";
    } else {
      ignored = ig;
      if (ig.length > 0) {
        nested = await worktreeUnshared(ctx, path, ig);
        if (nested !== "") reason = "nested-repository";
      }
    }
  }
  if (reason === "" && ours && !dry) {
    if ((await git(ctx, ctx.root, ["worktree", "remove", path])).code !== 0) reason = "git-refused";
    if (reason === "" && exists(path)) {
      if (!worktreeLeftover(path)) reason = "leftover";
    }
  }
  if (reason !== "") {
    say.line = `worktree ${path} kept (${reason})`;
    switch (reason) {
      case "own-workspace":
        say.note = `worktree kept, it holds a task workspace of its own (${path})`;
        break;
      case "uncommitted-changes":
        say.note = `worktree kept, it has uncommitted changes (${path})`;
        break;
      case "locked":
        say.note = `worktree kept, it is locked, a session may still be using it (${path})`;
        break;
      case "nested-repository":
        say.note = `worktree kept, an ignored folder in it holds a git repository with work that is nowhere else (${nested})`;
        break;
      case "ignored-unknown":
        say.note = `worktree kept, git would not say which of its files are ignored, and those are the ones it deletes without a word (${path})`;
        break;
      case "leftover":
        say.note = `worktree removed by git, but files remain in its directory (${path})`;
        break;
      default:
        say.note = `worktree kept, git refused to remove it (${path})`;
    }
    if (!dry) hkLogAt(ctx, `task=${tid} worktree=${path} action=keep reason=${reason}`);
    return false;
  }
  if (!ours) {
    say.line = `worktree ${path} left in place (outside-worktree-root)`;
    say.note = `worktree left in place, jig did not create it (${path})`;
    if (!dry) hkLogAt(ctx, `task=${tid} worktree=${path} action=leave reason=outside-worktree-root`);
    return true;
  }
  if (dry) {
    say.line = `would-remove worktree ${path}`;
    say.note = "worktree would be removed";
  } else {
    say.line = `remove worktree ${path}`;
    say.note = "worktree removed";
    const gone = ignoredSummary(ignored);
    hkLogAt(ctx, `task=${tid} worktree=${path} action=remove${gone !== "" ? ` ignored=${gone}` : ""}`);
  }
  return true;
}

/** `_hk_checkout_keep <dry> <task-id>`: false, having said why, when this checkout has uncommitted changes. */
export async function checkoutKeep(ctx: JigCtx, dry: boolean, tid: string, say: WorktreeSay): Promise<boolean> {
  const st = await git(ctx, ctx.root, ["status", "--porcelain"]);
  if (text(st.stdout) === "") return true;
  say.line = `checkout ${ctx.root} kept (uncommitted-changes)`;
  say.note = "this checkout has uncommitted changes on the task's branch";
  if (!dry) hkLogAt(ctx, `task=${tid} worktree=${ctx.root} action=keep reason=uncommitted-changes`);
  return false;
}
