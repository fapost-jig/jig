// A task's worktree when its work is done (scripts/lib/housekeeping.sh: `_hk_worktree_retire`, `_hk_worktree_ignored`,
// `_hk_repo_holds_work`, `_hk_worktree_unshared`, `_hk_ignored_summary`, `_hk_worktree_locked`, `_hk_checkout_keep`; and
// `_task_worktree_root`, `_task_worktrees` of task.sh). The one deletion outside .ai/ (RULES.md), narrow on purpose:
// only a worktree under git.worktree_root, removed by git without --force, and only when no git inside its ignored files
// holds work that is nowhere else (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { absoluteRoot, paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { exists, findDotGits, holdsNonLink, isDir, lstatKind, physicalDir, readDirEntries } from "../storage/housekeeping.ts";
import { worktreeLeftover } from "../storage/pr.ts";
import { cloneRoot } from "../storage/revision.ts";
import { hasState } from "../storage/tasks.ts";
import { hkLogAt, keepFields } from "./log.ts";

/** `_task_worktree_root`: where Jig makes task worktrees, absolute; a relative root and the default are joined to `checkout`. */
export function worktreeRoot(ctx: JigCtx, checkout: string = ctx.root): string {
  let root = cfg(ctx, ctx.keys, "git.worktree_root", "");
  if (root === "") root = `../${paths.basename(checkout)}.worktrees`;
  return absoluteRoot(root) ?? `${checkout}/${root}`;
}

/** The task whose worktree, made by Jig, this checkout is: its directory under the main checkout's worktree root, named after it; "" for any other checkout. */
export function worktreeTask(ctx: JigCtx): string {
  const main = cloneRoot(ctx.root);
  if (main === ctx.root) return "";
  const here = physicalDir(ctx.root);
  const root = physicalDir(worktreeRoot(ctx, main));
  if (here === undefined || root === undefined || !paths.same(paths.dirname(here), root)) return "";
  const id = paths.basename(here);
  return hasState(ctx, id) ? id : "";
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

/** The line of a git's stderr that says what went wrong, at most 200 characters: its first error, a warning only without one. */
function firstSaid(stderr: Buffer): string {
  const said = text(stderr)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return [...(said.find((l) => /^(fatal|error): /.test(l)) ?? said[0] ?? "")].slice(0, 200).join("");
}

const byteOrder = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Whether git still lists a worktree at <path>; a git that cannot answer is taken to. */
async function worktreeListed(ctx: JigCtx, want: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return true;
  return text(r.stdout)
    .split("\n")
    .some((l) => l.startsWith("worktree ") && paths.same(physicalDir(l.slice(9)) ?? "", want));
}

/**
 * `_hk_worktree_locked <path>`: undefined when git does not list it as locked; else the lock's reason ("" when it gave none, and
 * when git cannot list worktrees at all, which keeps the worktree as a lock does).
 */
async function worktreeLocked(ctx: JigCtx, want: string): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return "";
  let cur = "";
  for (const line of text(r.stdout).split("\n")) {
    if (line.startsWith("worktree ")) cur = line.slice(9);
    if (line.startsWith("locked")) {
      if (cur === "") continue;
      const p = physicalDir(cur);
      if (p !== undefined && p === want) return [...line.slice(6).trim()].slice(0, 200).join("");
    }
  }
  return undefined;
}

/** `_hk_worktree_ignored <path>`: what the project ignores in the worktree, as git names it; `list` is undefined when git did not say, and `said` what it did say. */
async function worktreeIgnored(ctx: JigCtx, path: string): Promise<{ list: string[] | undefined; said: string }> {
  const r = await git(ctx, path, ["status", "--porcelain", "-z", "--ignored", "--untracked-files=normal"]);
  if (r.code !== 0) return { list: undefined, said: firstSaid(r.stderr) };
  const out: string[] = [];
  for (const e of text(r.stdout).split("\0")) if (e.startsWith("!! ")) out.push(e.slice(3));
  return { list: out, said: "" };
}

/** Why a repository inside an ignored folder keeps its worktree: "" when it does not. Jig's reason codes name the worktree, never these. */
export type HoldsCause = "" | "unreadable" | "uncommitted" | "no-remote" | "unpushed";

/**
 * Why the repository at <repo> keeps its worktree ("" when it does not). A `.git` that is no repository (an empty folder) makes
 * git walk up and answer for the worktree around it: such an answer decides as it always did, but the cause is that git cannot
 * read this one, or the step would send a person to change the remotes of the project itself.
 */
async function repoHoldsWork(ctx: JigCtx, repo: string): Promise<HoldsCause> {
  if ((await git(ctx, repo, ["rev-parse", "--git-dir"])).code !== 0) return "unreadable";
  const cause = await answeredWork(ctx, repo);
  if (cause === "") return "";
  const prefix = await git(ctx, repo, ["rev-parse", "--show-prefix"]);
  return prefix.code === 0 && text(prefix.stdout).trim() !== "" ? "unreadable" : cause;
}

/** `_hk_repo_holds_work <repo>`: why the repository git answers for at <repo> holds work no other has; a git that cannot answer keeps it. */
async function answeredWork(ctx: JigCtx, repo: string): Promise<HoldsCause> {
  const st = await git(ctx, repo, ["status", "--porcelain"]);
  if (st.code !== 0) return "unreadable";
  if (text(st.stdout) !== "") return "uncommitted";
  const rem = await git(ctx, repo, ["remote"]);
  if ((rem.code === 0 ? text(rem.stdout) : "") === "") {
    const all = await git(ctx, repo, ["rev-list", "--max-count=1", "--all"]);
    if (all.code !== 0) return "unreadable";
    return text(all.stdout) !== "" ? "no-remote" : "";
  }
  const un = await git(ctx, repo, ["rev-list", "--max-count=1", "--all", "--not", "--remotes", "--tags"]);
  if (un.code !== 0) return "unreadable";
  return text(un.stdout) !== "" ? "unpushed" : "";
}

/** The first repository in the ignored files that holds work nowhere else: its path and the ignored entry git named, both relative to the worktree. */
export interface Unshared {
  repo: string;
  cause: Exclude<HoldsCause, "">;
  ignored: string;
}

/** `_hk_worktree_unshared <path> <ignored>`: the first repository in the ignored files holding work nowhere else, or undefined. */
async function worktreeUnshared(ctx: JigCtx, path: string, list: readonly string[]): Promise<Unshared | undefined> {
  for (const rel0 of list) {
    const rel = rel0.endsWith("/") ? rel0.slice(0, -1) : rel0;
    if (rel === "") continue;
    const p = `${path}/${rel}`;
    if (!exists(p)) continue;
    if (!`/${rel}`.endsWith("/.git") && !isDir(p)) continue;
    for (const dot of findDotGits(p)) {
      if (!dot.endsWith("/.git")) continue;
      const repo = dot.slice(0, -5);
      const cause = await repoHoldsWork(ctx, repo);
      if (cause === "") continue;
      return { repo: repo.slice(path.length + 1), cause, ignored: rel };
    }
  }
  return undefined;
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

/** The first changed path of `git status --porcelain -z`, raw: a record is `XY <path>`, and a rename or copy one carries its source as a second field. */
function firstChanged(stdout: Buffer): string {
  const first = text(stdout).split("\0")[0] ?? "";
  return first.length > 3 ? first.slice(3) : "";
}

/** The first entry, in byte order, of the task folder of a worktree that is no link: what makes the folder "its own". */
function ownWorkspaceHolds(path: string): string {
  const names = (readDirEntries(`${path}/.ai/workspace/tasks`) ?? []).filter((e) => e.kind !== "symlink").map((e) => e.name);
  names.sort(byteOrder);
  return names.length === 0 ? "" : `.ai/workspace/tasks/${names[0] as string}`;
}

/** The first file left in a directory git forgot, in a sorted walk that passes links by; "" when none. Relative to <path>. */
function firstLeftoverFile(path: string): string {
  const walk = (dir: string, rel: string): string => {
    const entries = (readDirEntries(dir) ?? []).map((e) => e.name);
    entries.sort(byteOrder);
    for (const name of entries) {
      const p = `${dir}/${name}`;
      const kind = lstatKind(p);
      if (kind === "symlink") continue;
      const r = rel === "" ? name : `${rel}/${name}`;
      if (kind === "dir") {
        const found = walk(p, r);
        if (found !== "") return found;
      } else return r;
    }
    return "";
  };
  return walk(path, "");
}

/** `_hk_worktree_retire <dry> <task-id> <path>`: false, having said why, when the worktree has to stay. */
export async function worktreeRetire(ctx: JigCtx, dry: boolean, tid: string, path: string, say: WorktreeSay): Promise<boolean> {
  const root = physicalDir(worktreeRoot(ctx)) ?? "";
  const ours = root !== "" && path.startsWith(`${root}/`);
  let reason = "";
  let ignored: string[] = [];
  let nested: Unshared | undefined;
  // What the keep line says beside the reason, so that `jig status` can name what keeps the worktree and the step that helps.
  let holds = "";
  let said = "";
  if (ours && holdsNonLink(`${path}/.ai/workspace/tasks`)) {
    reason = "own-workspace";
    holds = ownWorkspaceHolds(path);
  }
  if (reason === "") {
    const st = await git(ctx, path, ["status", "--porcelain", "-z"]);
    if (text(st.stdout) !== "") {
      reason = "uncommitted-changes";
      holds = firstChanged(st.stdout);
    }
  }
  if (reason === "") {
    const lock = await worktreeLocked(ctx, path);
    if (lock !== undefined) {
      reason = "locked";
      said = lock;
    }
  }
  if (reason === "" && ours) {
    const ig = await worktreeIgnored(ctx, path);
    if (ig.list === undefined) {
      ignored = [];
      reason = "ignored-unknown";
      said = ig.said;
    } else {
      ignored = ig.list;
      if (ig.list.length > 0) {
        nested = await worktreeUnshared(ctx, path, ig.list);
        if (nested !== undefined) {
          reason = "nested-repository";
          holds = nested.repo;
        }
      }
    }
  }
  if (reason === "" && ours && !dry) {
    const rm = await git(ctx, ctx.root, ["worktree", "remove", path]);
    if (rm.code !== 0) {
      // A removal that fails at a file it cannot delete has unregistered the worktree already: what is left is a folder.
      const gone = exists(path) && !(await worktreeListed(ctx, path));
      reason = gone ? "leftover" : "git-refused";
      said = firstSaid(rm.stderr);
      if (gone) holds = firstLeftoverFile(path);
    }
    if (reason === "" && exists(path)) {
      if (!worktreeLeftover(path)) {
        reason = "leftover";
        holds = firstLeftoverFile(path);
      }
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
        say.note =
          nested?.cause === "unreadable"
            ? `worktree kept, an ignored folder in it holds a git repository that git cannot read (${path}/${holds})`
            : `worktree kept, an ignored folder in it holds a git repository with work that is nowhere else (${path}/${holds})`;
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
    if (!dry) {
      const facts = keepFields({ cause: nested?.cause ?? "", ignored: nested?.ignored ?? "", holds, said });
      hkLogAt(ctx, `task=${tid} worktree=${path} action=keep reason=${reason}${facts}`);
    }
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
  const st = await git(ctx, ctx.root, ["status", "--porcelain", "-z"]);
  if (text(st.stdout) === "") return true;
  say.line = `checkout ${ctx.root} kept (uncommitted-changes)`;
  say.note = "this checkout has uncommitted changes on the task's branch";
  if (!dry) hkLogAt(ctx, `task=${tid} worktree=${ctx.root} action=keep reason=uncommitted-changes${keepFields({ cause: "", ignored: "", holds: firstChanged(st.stdout), said: "" })}`);
  return false;
}
