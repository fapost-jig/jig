// Carrying into a task worktree the state git does not track (scripts/lib/bootstrap.sh, `_task_carry_into` and
// `task_bootstrap` of scripts/lib/task.sh; adr-20260924-a-worktree-carries-what-git-does-not).
//
// A task worktree is a git checkout, so it holds exactly what git tracks; every project with an install step keeps the
// rest outside git — vendor/, node_modules/, .env. What is carried is declared, never guessed: a profile declares its
// stack's derived state (`carry` in profile.yaml), a project its own layout (`worktree.carry`). Two actions, for two
// natures of state: derived state is copied from the checkout that owns the worktree (carry); a directory that must stay
// single — separate repositories wired in as path repositories, `packages/` — is shared (`worktree.share`, a task's
// `--share`): the worktree gets a real directory whose every entry is a link to the owner's
// (adr-20261002-a-worktree-shares-a-directory-by-mirroring-it). Last, the project's own `worktree.setup` finishes what a copy
// cannot (adr-20261026-a-worktree-is-finished-by-the-projects-command), bounded by `worktree.setup_timeout` with its whole
// process tree stopped at the limit.
//
// Never fatal and never a rollback: by the time it runs the task is started; a tree missing a dependency is not a broken
// task, and `jig task bootstrap` tries again. Every refusal and every skip is reported. Whatever is placed is built in a
// staging directory under `.ai/runtime/` and renamed into place, and kept only when git sees nothing new in the worktree:
// anything git can see stops `git worktree remove` for good.
//
// The temporary tree a conflicting landing is resolved in (`.land-<id>`, core/task/land.ts) is prepared by the same run, from
// the same checkout: it is a checkout too, and the project's checks and hooks run in it. `TreeWords` is all that differs.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git, ownPid, runProjectCommand, text } from "../exec.ts";
import { relpathFrom } from "../install/init.ts";
import { bashTempDir, hostPlatform, paths } from "../os/paths.ts";
import { shareCandidates } from "../checkout/share.ts";
import { taskWorktrees, worktreeFor } from "../housekeeping/worktree.ts";
import { cfg, cfgList } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import {
  copyKind,
  copyTreeOk,
  dirEntriesRaw,
  dirLinkKind,
  exists,
  inodeOf,
  isDir,
  isFile,
  isSymlink,
  lexists,
  linkDir,
  makeDirOnce,
  makeDirsOk,
  physicalDir,
  readText,
  removeTreeQuietly,
  renameOk,
  sameBytes,
  symlinkOk,
} from "../storage/taskwrite.ts";
import { Profiles } from "../verify/profiles.ts";
import { borrowedTasksRoot } from "./new.ts";
import { stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { worktreeHolds } from "./workspace.ts";
import { guard, info, rewriteState, rewriteStateRemove, warn } from "./write.ts";
import type { Say } from "./write.ts";

const AI = ".ai";

/** The TMPDIR a link probe is made under, as bash's `mktemp` takes it. */
export function linkProbeDir(ctx: Pick<JigCtx, "env">): string {
  return paths.fromOs(bashTempDir(ctx.env));
}

/** A refusal bash prints as it is, with no `jig: error:` before it, and exits 1 (`_task_share_arg`). */
export class ShareRefused extends JigError {
  readonly printed: string;
  constructor(printed: string) {
    super("usage", printed.replace(/\n+$/, ""));
    this.printed = printed;
  }
}

/** `_task_share_arg <verb> <dir>`: the directory without trailing slashes, or the refusal bash prints without a prefix. */
export function shareArg(verb: string, dir: string): string {
  let d = dir;
  while (d.length > 1 && d.endsWith("/")) d = d.slice(0, -1);
  if (d === "" || d.startsWith("/") || d.includes(",") || /\s/.test(d) || d === ".." || d.startsWith("../") || d.includes("/../") || d.endsWith("/..") || d === "." || d.startsWith("./")) {
    throw new ShareRefused(`${verb}: --share takes a directory of this checkout, relative and without commas or blanks: ${dir}\n`);
  }
  return d;
}

// --- paths -----------------------------------------------------------------------------------------------------------

/** `_bootstrap_trim_slash`: `packages/` is .gitignore's spelling of a directory, so the slash is normalised away. */
function trimSlash(p: string): string {
  let s = p;
  while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

/** `_bootstrap_lower`: ASCII lowercase, as `tr '[:upper:]' '[:lower:]'` in the C locale. */
function lower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** `_bootstrap_path_problem`: why a declared path may not be carried, or undefined when it may. */
function pathProblem(p: string): string | undefined {
  if (p === "") return "it is empty";
  if (p.startsWith("/")) return "it is absolute";
  if (/[\t \n]/.test(p)) return "it holds a space, a tab or a newline";
  const w = `/${p}/`;
  if (w.includes("/../") || w.includes("/./") || w.includes("//")) return "it is not a plain repository-relative path";
  // Lowercased, on every segment: a case-insensitive file system opens `.AI/state` as `.ai/state`.
  const l = `/${lower(p)}/`;
  if (l.includes(`/${lower(AI)}/`)) return `it is inside ${AI}/, which a worktree borrows by link and must never copy`;
  if (l.includes("/.git/")) return "it is inside .git/";
  return undefined;
}

function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  if (i < 0) return ".";
  return i === 0 ? "/" : p.slice(0, i);
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

function within(dir: string, root: string): boolean {
  return `${dir}/`.startsWith(`${root}/`);
}

/** `_bootstrap_under <root> <path>`: the deepest existing component of `path` lies physically inside `root`; a link is judged by where it lies. */
function under(root: string, path: string): boolean {
  let probe = path;
  while (!lexists(probe) && probe !== "/" && probe !== root && probe !== ".") probe = dirname(probe);
  if (!lexists(probe)) return false;
  if (isSymlink(probe) || !isDir(probe)) probe = dirname(probe);
  const dir = physicalDir(probe);
  return dir !== undefined && within(dir, root);
}

/** `_bootstrap_dest_ok`: inside the worktree, and not inside its `.ai/`. */
function destOk(root: string, dst: string): boolean {
  if (!under(root, dst)) return false;
  const ai = physicalDir(`${root}/${AI}`);
  if (ai === undefined) return true;
  return !under(ai, dst);
}

/** `_bootstrap_inside`: the path's own directory lies physically inside `root`. */
function inside(root: string, path: string): boolean {
  const dir = physicalDir(dirname(path));
  return dir !== undefined && within(dir, root);
}

/** `_bootstrap_join`: words, comma separated. */
function joinWords(words: readonly string[]): string {
  return words.join(", ");
}

// --- one run ---------------------------------------------------------------------------------------------------------

/** What the messages of a run say of the tree it prepares. */
export interface TreeWords {
  /** Why nothing git can see may stay there. */
  readonly visible: string;
  /** What to do about a declared path git does not ignore: `path` is how the sentence names it. */
  readonly ignoreIt: (path: string, action: "carry" | "share") => string;
  /** What to do about a `worktree.setup` that failed. */
  readonly setupFailed: string;
  /** What files `worktree.setup` left or changed mean, before the list of them. */
  readonly setupLeft: string;
  /** How a directory the tree lacks is shared with it. */
  readonly toShare: (path: string) => string;
  /** The tree holds a merge in progress: a conflicted file `worktree.setup` rewrote is told by its content, since git's status of it stays the same. */
  readonly merging: boolean;
}

/** A task's own worktree: it lives until the task is closed, and `jig task bootstrap` prepares it again. */
function taskTree(id: string): TreeWords {
  const forId = id === "" ? "<id>" : id;
  return {
    visible: "anything git can see in a worktree stops that worktree from ever being removed",
    ignoreIt: (path, action) => `add ${path} to .gitignore, then ${action === "share" ? "run `jig task bootstrap`" : "carry it again"}`,
    setupFailed: `fix it and run \`jig task bootstrap ${forId}\``,
    setupLeft: "left files git can see, and a worktree holding them can never be removed; add them to .gitignore or have the command not make them",
    toShare: (path) => `if this task edits it: \`jig task bootstrap ${forId} --share ${path}\``,
    merging: false,
  };
}

/**
 * The temporary tree a landing merges in: what git sees there can end in the merge commit. `stopped`: the landing stopped for
 * the agent, and `jig task land` again prepares the tree again; a landing that goes on has no second run to offer. No message
 * sends the reader to edit `.ai/config.yaml` or `.gitignore` and land again: in the task's checkout that is a change after the
 * review, which the landing then refuses as stale. The declaration is mended in a change of its own, this tree by hand.
 */
export function landingTree(id: string, stopped: boolean): TreeWords {
  return {
    visible: "anything git can see in this tree can go into the merge commit",
    ignoreIt: (path) => `add ${path} to .gitignore in a change of its own${stopped ? "; for this landing put it there by hand and do not `git add` it" : ""}`,
    setupFailed: stopped ? `finish by hand in this tree what it was to do, or run \`jig task land ${id}\` once the cause is gone (a fix to a tracked file is a change of its own)` : "the landing goes on without it",
    setupLeft: "changed files git can see; `git add` only what the merge needs, and take the rest back with `git restore` (`git restore --merge` for a file still in conflict) or delete it",
    toShare: () => "if the project's checks need it, list it in worktree.share in a change of its own",
    merging: true,
  };
}

class Run {
  readonly ctx: JigCtx;
  readonly err: Say;
  readonly verb: string;
  readonly tree: string;
  readonly staging: string;
  readonly words: TreeWords;
  baseline: string[] = [];
  made: string[] = [];

  constructor(ctx: JigCtx, err: Say, verb: string, tree: string, words: TreeWords) {
    this.ctx = ctx;
    this.err = err;
    this.verb = verb;
    this.tree = tree;
    this.words = words;
    // Inside the worktree, so the rename is within one file system, and under `.ai/runtime/`, which git ignores.
    this.staging = `${tree}/${AI}/runtime/bootstrap`;
  }

  info(t: string): void {
    info(this.ctx, this.err, `${this.verb}: ${t}`);
  }

  warn(t: string): void {
    warn(this.err, `${this.verb}: ${t}`);
  }

  /** `_bootstrap_sweep`: the staging directory removed, its path shape-checked first. */
  sweep(): void {
    if (this.staging.endsWith(`/${AI}/runtime/bootstrap`)) removeTreeQuietly(this.staging);
  }

  /** `_bootstrap_discard <root> <path>`: `path`, inside `root` and not `root`, removed; true only when it is gone. */
  discard(root: string, path: string): boolean {
    if (path === "") return true;
    if (path === root) return false;
    if (!under(root, path)) return false;
    removeTreeQuietly(path);
    return !lexists(path);
  }

  /** `_bootstrap_dirt`: what git reports in the worktree, sorted; ignored files are not listed. */
  async dirt(): Promise<string[]> {
    const r = await git(this.ctx, this.tree, ["status", "--porcelain"]);
    return text(r.stdout)
      .split("\n")
      .filter((l) => l !== "")
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }

  /** `_bootstrap_new_dirt`: the lines git reports now that it did not report in the baseline. */
  async newDirt(): Promise<string[]> {
    const base = new Set(this.baseline);
    return (await this.dirt()).filter((l) => !base.has(l));
  }

  /** The conflicted files of a merge in progress, each with what it holds; none where the tree holds no merge. */
  async conflicted(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!this.words.merging) return out;
    const r = await git(this.ctx, this.tree, ["diff", "--name-only", "-z", "--diff-filter=U"]);
    for (const f of text(r.stdout).split("\0")) if (f !== "") out.set(f, readText(`${this.tree}/${f}`) ?? "");
    return out;
  }

  /** `_bootstrap_take_back`: what this run made moved into staging and deleted there; true only when git agrees it is gone. */
  async takeBack(): Promise<boolean> {
    let n = 0;
    for (const p of this.made) {
      if (!p.startsWith(`${this.tree}/`) || p.length <= this.tree.length + 1) continue;
      if (!under(this.tree, p)) continue;
      if (!lexists(p)) continue;
      n++;
      const tmp = `${this.staging}/undo.${n}.${ownPid()}`;
      if (renameOk(p, tmp)) this.discard(this.staging, tmp);
    }
    return (await this.newDirt()).length === 0;
  }

  /**
   * `_bootstrap_place <staged> <dst> <path> <carry|share>`: a tree built in staging put at its destination, and kept only
   * when git sees nothing new; the staged tree is gone either way.
   */
  async place(staged: string, dst: string, path: string, action: "carry" | "share"): Promise<boolean> {
    const share = action === "share";
    const doing = share ? "sharing" : "carrying";
    const done = share ? "shared" : "carried";
    // Tested again here, not only before the tree was built: a rename onto something that appeared meanwhile would bury it.
    if (lexists(dst)) {
      this.warn(`${path} appeared in the worktree while it was being ${done}; left alone`);
      this.discard(this.staging, staged);
      return false;
    }
    const stagedInode = inodeOf(staged);
    if (!renameOk(staged, dst)) {
      this.warn(`could not ${share ? "share" : "carry"} ${path} into the worktree`);
      this.discard(this.staging, staged);
      return false;
    }
    // The second echelon: a rename that nested the tree one level down, told by two inodes (see bootstrap.sh).
    const inner = `${dst}/${basename(staged)}`;
    if (stagedInode !== undefined && exists(inner) && inodeOf(inner) === stagedInode && inodeOf(dst) !== stagedInode) {
      renameOk(inner, staged);
      this.warn(`could not put ${path} in the worktree without nesting it; left alone`);
      this.discard(this.staging, staged);
      return false;
    }
    this.made = [dst];
    if ((await this.newDirt()).length > 0) {
      this.warn(`not ${doing} ${path}: git does not ignore it, and ${this.words.visible}; ${this.words.ignoreIt("it", action)}`);
      if (!(await this.takeBack())) {
        this.warn(`and could not take ${path} back out; the worktree needs you`);
        this.baseline = await this.dirt();
      }
      return false;
    }
    return true;
  }

  /**
   * `_bootstrap_link_entry <target-abs> <link-abs> <target-rel>`: one entry of a shared directory linked — a symlink holding
   * the relative target (an absolute one on Windows), else a junction for a directory. 0 linked, 2 a file where only a
   * symlink could link it, 1 any other failure.
   */
  linkEntry(target: string, link: string, rel: string): 0 | 1 | 2 {
    const kind = dirLinkKind(linkProbeDir(this.ctx));
    if (kind === "symlink") {
      const win = hostPlatform() === "win32";
      return symlinkOk(win ? target : rel, link, isDir(target) ? "dir" : "file") ? 0 : 1;
    }
    if (!isDir(target)) return 2;
    return linkDir(linkProbeDir(this.ctx), target, link) ? 0 : 1;
  }

  /** `_bootstrap_report_share`: one line for one shared path. */
  reportShare(path: string, linked: string, failed: string, needs: string): void {
    let tail = failed === "" ? "" : `; could not link ${failed}`;
    if (needs !== "") tail += `; not linked ${needs}: a file is shared only by a symbolic link, and this machine cannot make one`;
    if (linked !== "") this.info(`shared ${path}: linked ${linked}${tail}`);
    else if (tail !== "") this.warn(`shared ${path}: nothing linked${tail}`);
  }

  /** `_bootstrap_share <owner> <path>`: the worktree given a mirror of the owner's directory, or an existing mirror topped up. */
  async share(owner: string, path: string): Promise<void> {
    const src = `${owner}/${path}`;
    const dst = `${this.tree}/${path}`;
    if (!lexists(src)) {
      this.info(`${path} is absent in this checkout too, so nothing was shared`);
      return;
    }
    if (isSymlink(src)) return this.warn(`refusing to share ${path}: it is a link in this checkout`);
    if (!isDir(src)) return this.warn(`refusing to share ${path}: it is not a directory, and share mirrors a directory`);
    if (!inside(owner, src)) return this.warn(`refusing to share ${path}: it resolves outside this checkout`);
    if (lexists(`${src}/.git`)) return this.warn(`refusing to share ${path}: it is a git repository itself; share the directory that holds repositories`);
    if (!destOk(this.tree, dst)) return this.warn(`refusing to share ${path}: in the worktree it resolves outside the tree, or into ${AI}/`);

    if (lexists(dst)) {
      if (isSymlink(dst) || !isDir(dst)) {
        this.info(`not sharing ${path}: the worktree already has it, and it is not a directory to mirror into`);
        return;
      }
      // A directory git tracks anything in is git's; asked from inside it, so the file system decides the case.
      const r = await git(this.ctx, dst, ["ls-files"]);
      if (r.code !== 0) return this.warn(`not sharing ${path}: git would not say what it tracks there; left alone`);
      if (text(r.stdout) !== "") {
        this.info(`not sharing ${path}: git tracks files in it, so the worktree has its own; nothing was linked`);
        return;
      }
      await this.topUp(src, dst, path);
      return;
    }

    if (!makeDirsOk(dirname(dst))) return this.warn(`could not make room for ${path} in the worktree`);
    const staged = `${this.staging}/share.${path.replace(/\//g, "_")}`;
    this.discard(this.staging, staged);
    if (!makeDirOnce(staged)) return this.warn(`could not share ${path} into the worktree`);
    // The links are made in staging but read from <dst>, so their targets are counted from there.
    const srcPhys = physicalDir(src);
    let dstPhys = physicalDir(dirname(dst));
    if (srcPhys === undefined || dstPhys === undefined) {
      this.warn(`could not share ${path} into the worktree`);
      this.discard(this.staging, staged);
      return;
    }
    dstPhys = `${dstPhys.replace(/\/$/, "")}/${basename(dst)}`;
    let n = 0;
    const failed: string[] = [];
    const needs: string[] = [];
    for (const e of dirEntriesRaw(src) ?? []) {
      if (e.name.includes("\n")) {
        failed.push("(a name holding a newline)");
        continue;
      }
      const rc = this.linkEntry(`${src}/${e.name}`, `${staged}/${e.name}`, relpathFrom(dstPhys, `${srcPhys}/${e.name}`));
      if (rc === 0) n++;
      else if (rc === 2) needs.push(e.name);
      else failed.push(e.name);
    }
    if (!(await this.place(staged, dst, path, "share"))) return;
    let linked = "";
    if (n > 0) linked = `${n} entries (${dirLinkKind(linkProbeDir(this.ctx))})`;
    else if (failed.length === 0 && needs.length === 0) linked = "no entries, the directory is empty";
    this.reportShare(path, linked, failed.join(", "), needs.join(", "));
  }

  /** `_bootstrap_top_up`: each entry of the owner's directory the mirror lacks linked in place; taken back if git sees it. */
  async topUp(src: string, dst: string, path: string): Promise<void> {
    this.made = [];
    const srcPhys = physicalDir(src);
    const dstPhys = physicalDir(dst);
    if (srcPhys === undefined || dstPhys === undefined) return this.warn(`could not share what ${path} gained into the worktree`);
    const added: string[] = [];
    const failed: string[] = [];
    const needs: string[] = [];
    for (const e of dirEntriesRaw(src) ?? []) {
      if (e.name.includes("\n")) {
        failed.push("(a name holding a newline)");
        continue;
      }
      if (lexists(`${dst}/${e.name}`)) continue;
      const rc = this.linkEntry(`${src}/${e.name}`, `${dst}/${e.name}`, relpathFrom(dstPhys, `${srcPhys}/${e.name}`));
      if (rc === 0) {
        this.made.push(`${dst}/${e.name}`);
        added.push(e.name);
      } else if (rc === 2) needs.push(e.name);
      else failed.push(e.name);
    }
    if (added.length > 0 && (await this.newDirt()).length > 0) {
      this.warn(`not sharing what ${path} gained: git does not ignore it, and ${this.words.visible}; ${this.words.ignoreIt(path, "share")}`);
      if (!(await this.takeBack())) {
        this.warn("and could not take it back out; the worktree needs you");
        this.baseline = await this.dirt();
      }
      return;
    }
    this.reportShare(path, added.join(", "), failed.join(", "), needs.join(", "));
  }
}

// --- the declarations ---------------------------------------------------------------------------------------------------

/** `_profiles_declared <key>`: `[profile, item]` for every item the stack's installed profiles declare, first occurrence kept. */
function profilesDeclared(prof: Profiles, key: string): Array<readonly [string, string]> {
  const s = prof.stack([]);
  const names = "names" in s ? s.names : prof.active();
  const root = prof.installedDir();
  const seen = new Set<string>();
  const out: Array<readonly [string, string]> = [];
  for (const name of names) {
    const dir = prof.dir(root, name);
    if (!isDir(dir)) continue;
    for (const item of prof.listLines(dir, key)) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push([name, item]);
    }
  }
  return out;
}

/** `_bootstrap_declared`: `[source, path]` for everything declared, the profiles first, then the project's own list. */
function declared(ctx: JigCtx, prof: Profiles): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = profilesDeclared(prof, "carry").filter(([, item]) => item !== "");
  for (const item of cfgList(ctx, ctx.keys, "worktree.carry")) if (item !== "") out.push(["project", item]);
  return out;
}

/** `jig_duration_seconds`: `<n>[dhms]`, a bare number of days; undefined for anything else. */
function durationSeconds(d: string): number | undefined {
  const m = /^([0-9]*)([dhms]?)$/.exec(d);
  if (m === null) return undefined;
  const n = m[1] as string;
  if (n === "") return undefined;
  const v = Number.parseInt(n, 10);
  switch (m[2]) {
    case "h":
      return v * 3600;
    case "m":
      return v * 60;
    case "s":
      return v;
    default:
      return v * 86400;
  }
}

/** `_bootstrap_dangling`: the links inside the declared carry paths of the worktree that lead nowhere, relative to it. */
function dangling(ctx: JigCtx, prof: Profiles, tree: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of dirEntriesRaw(dir) ?? []) {
      const p = `${dir}/${e.name}`;
      if (e.kind === "symlink") {
        if (!exists(p)) out.push(p.slice(tree.length + 1));
      } else if (e.kind === "dir") walk(p);
    }
  };
  for (const [, raw] of declared(ctx, prof)) {
    const path = trimSlash(raw);
    if (pathProblem(path) !== undefined) continue;
    const at = `${tree}/${path}`;
    if (!exists(at) || isSymlink(at)) continue;
    if (isDir(at)) walk(at);
  }
  return out;
}

// --- the engine ----------------------------------------------------------------------------------------------------

/**
 * `jig_bootstrap_worktree <owner> <tree> <verb> [id] [task-shares]`: share, then carry, then run `worktree.setup`. Never
 * fatal; answers the setup's outcome (`_JIG_SETUP_OUTCOME`): "" when the project has none, else `ok`, `failed (exit <n>)` or
 * `timed out (<duration>)`. `words` says which kind of tree it is; a task's own worktree when absent.
 */
export async function bootstrapWorktree(
  ctx: JigCtx,
  owner: string,
  tree: string,
  verb: string,
  id: string,
  taskShares: readonly string[],
  err: Say,
  words: TreeWords = taskTree(id),
): Promise<string> {
  const ownerRoot = physicalDir(owner);
  const treeRoot = physicalDir(tree);
  if (ownerRoot === undefined || treeRoot === undefined || ownerRoot === treeRoot) return "";
  const run = new Run(ctx, err, verb, treeRoot, words);
  const prof = new Profiles(ctx, (m) => warn(err, m));
  // One staging directory for the whole run, cleared on the way in and swept on the way out however the run ends.
  run.sweep();
  makeDirsOk(run.staging);
  try {
    run.baseline = await run.dirt();
    const started = Date.now(); // real clock: elapsed time

    for (const path of await shareCandidates(ctx, ownerRoot, taskShares)) {
      run.info(`${path}/ is not shared with this worktree; ${words.toShare(path)}`);
    }

    // Shared first: a directory declared as shared is a source of truth, and the carry below refuses to copy what overlaps one.
    const seen = new Set<string>();
    const sharedPaths: string[] = [];
    let sharedHere: string[] = [];
    const shareDecls: Array<readonly [string, string]> = [
      ...cfgList(ctx, ctx.keys, "worktree.share").map((p) => ["project", p] as const),
      ...taskShares.filter((p) => /\S/.test(p)).map((p) => ["task", p] as const),
    ];
    for (const [origin, raw] of shareDecls) {
      if (raw === "") continue;
      const path = trimSlash(raw);
      const problem = pathProblem(path);
      if (problem !== undefined) {
        run.warn(`refusing to share ${path}: ${problem}`);
        continue;
      }
      if (seen.has(path)) {
        if (origin !== "task") run.warn(`${path} is declared more than once; shared once`);
        continue;
      }
      seen.add(path);
      sharedPaths.push(path);
      await run.share(ownerRoot, path);
      if (isDir(`${treeRoot}/${path}`) && !isSymlink(`${treeRoot}/${path}`)) sharedHere.push(path);
    }

    const carried: string[] = [];
    const missing: Array<readonly [string, string]> = [];
    for (const [source, raw] of declared(ctx, prof)) {
      const path = trimSlash(raw);
      const problem = pathProblem(path);
      if (problem !== undefined) {
        run.warn(`refusing to carry ${path}: ${problem}`);
        continue;
      }
      const over = overlap(path, sharedPaths);
      if (over !== undefined) {
        run.warn(`not carrying ${path}: it overlaps ${over}, which is shared; a copy of shared work would be a second, diverging clone`);
        continue;
      }
      if (seen.has(path)) {
        run.warn(`${path} is declared more than once; carried once`);
        continue;
      }
      seen.add(path);
      const src = `${ownerRoot}/${path}`;
      const dst = `${treeRoot}/${path}`;
      // Something already at the destination is git's, the worktree's own: the carry only ever fills a gap.
      if (lexists(dst)) continue;
      if (!lexists(src)) {
        missing.push([source, path]);
        continue;
      }
      if (isSymlink(src)) {
        run.warn(`refusing to carry ${path}: it is a link in this checkout`);
        continue;
      }
      if (!inside(ownerRoot, src)) {
        run.warn(`refusing to carry ${path}: it resolves outside this checkout`);
        continue;
      }
      if (!destOk(treeRoot, dst)) {
        run.warn(`refusing to carry ${path}: in the worktree it resolves outside the tree, or into ${AI}/`);
        continue;
      }
      if (!makeDirsOk(dirname(dst))) {
        run.warn(`could not make room for ${path} in the worktree`);
        continue;
      }
      // Built in staging and renamed into place, so <dst> exists only when a carry finished.
      const staged = `${run.staging}/${path.replace(/\//g, "_")}`;
      run.discard(run.staging, staged);
      if (copyTreeOk(src, staged)) {
        if (await run.place(staged, dst, path, "carry")) carried.push(path);
        continue;
      }
      run.discard(run.staging, staged);
    }

    let elapsed = Math.floor((Date.now() - started) / 1000); // real clock: elapsed time
    if (!(elapsed >= 0)) elapsed = 0;
    if (carried.length > 0) run.info(`carried ${joinWords(carried)} (${copyKind()}, ${elapsed}s)`);
    missingReport(run, prof, missing);
    staleReport(run, prof, ownerRoot, treeRoot);
    sharedHere = sharedHere.filter((p) => p !== "");
    return await setup(ctx, run, prof, ownerRoot, treeRoot, id, sharedHere);
  } finally {
    run.sweep();
  }
}

/** `_bootstrap_overlap <path> <list>`: the first entry that is `path`, holds it or lies inside it; compared lowercased. */
function overlap(path: string, list: readonly string[]): string | undefined {
  const p = lower(path);
  for (const s of list) {
    if (s === "") continue;
    const l = lower(s);
    if (`${l}/`.startsWith(`${p}/`)) return s;
    if (`${p}/`.startsWith(`${l}/`)) return s;
  }
  return undefined;
}

/** `_bootstrap_missing_report`: one line per declared path the owner lacks too, naming the profile's install command. */
function missingReport(run: Run, prof: Profiles, missing: ReadonlyArray<readonly [string, string]>): void {
  for (const [source, path] of missing) {
    let install = "";
    if (source !== "project") {
      try {
        install = prof.get(prof.dir(prof.installedDir(), source), "install");
      } catch {
        install = "";
      }
    }
    if (install !== "") run.info(`${path} is absent in this checkout too, so nothing was carried; run \`${install}\` in the worktree`);
    else if (source === "project") run.info(`${path} is absent in this checkout too, so nothing was carried`);
    else run.info(`${path} is absent in this checkout too, so nothing was carried; install this stack's dependencies in the worktree`);
  }
}

/** The lock files the stack's profiles declare, relative to a checkout. */
function lockFiles(prof: Profiles): string[] {
  return profilesDeclared(prof, "lock")
    .map(([, raw]) => trimSlash(raw))
    .filter((item) => item !== "" && pathProblem(item) === undefined);
}

/** What the declared lock files hold in `tree`, as one text to compare: a tree whose answer moved was prepared for other dependencies. */
export function lockTexts(ctx: JigCtx, tree: string): string {
  return JSON.stringify(lockFiles(new Profiles(ctx, () => undefined)).map((item) => [item, readText(`${tree}/${item}`) ?? null]));
}

/** `_bootstrap_stale`: a warning for each declared lock file that differs between the owner and the worktree. */
function staleReport(run: Run, prof: Profiles, owner: string, tree: string): void {
  for (const item of lockFiles(prof)) {
    if (!isFile(`${owner}/${item}`) || !isFile(`${tree}/${item}`)) continue;
    if (sameBytes(`${owner}/${item}`, `${tree}/${item}`)) continue;
    run.warn(`${item} differs from this checkout's; what was carried may be stale`);
  }
}

/** `jig_bootstrap_setup`: the project's `worktree.setup` run in the worktree, bounded; its outcome, "" when there is none. */
async function setup(ctx: JigCtx, run: Run, prof: Profiles, owner: string, tree: string, id: string, shared: readonly string[]): Promise<string> {
  const cmd = cfg(ctx, ctx.keys, "worktree.setup", "");
  if (cmd === "") return "";
  let limit = cfg(ctx, ctx.keys, "worktree.setup_timeout", "10m");
  let secs = durationSeconds(limit);
  if (secs === undefined) {
    run.warn(`worktree.setup_timeout ${limit} is not a duration; using 10m`);
    limit = "10m";
    secs = 600;
  }
  const dang = dangling(ctx, prof, tree).join("\n");
  const conflicted = await run.conflicted();
  run.info(`running worktree.setup: ${cmd}`);
  const rc = await runProjectCommand(cmd, {
    cwd: tree,
    env: { JIG_TASK_ID: id, JIG_OWNER_CHECKOUT: owner, JIG_SHARED: shared.join(" "), JIG_DANGLING: dang },
    seconds: secs,
  });
  let outcome: string;
  if (rc === 0) outcome = "ok";
  else if (rc === "timeout") {
    outcome = `timed out (${limit})`;
    run.warn(`worktree.setup did not finish in ${limit} and was stopped; ${run.words.setupFailed}`);
  } else {
    outcome = `failed (exit ${rc})`;
    run.warn(`worktree.setup exited ${rc}; ${run.words.setupFailed}`);
  }
  const changed = (await run.newDirt()).map((l) => l.slice(3));
  for (const [f, held] of conflicted) if (!changed.includes(f) && (readText(`${tree}/${f}`) ?? "") !== held) changed.push(f);
  if (changed.length > 0) run.warn(`worktree.setup ${run.words.setupLeft}: ${changed.join(" ")}`);
  return outcome;
}

// --- the commands ----------------------------------------------------------------------------------------------------

/** The directories recorded as shared with the task (`--share`). */
export function recordedShares(ctx: JigCtx, id: string): string[] {
  return stateGet(ctx, id, "share").split(",").filter((d) => d !== "");
}

/**
 * `_task_carry_into <owner> <tree> <verb> <id>`: the directories asked for with `--share` joined to the task's `share`, then
 * the bootstrap; its setup's outcome kept as `setup`, or an old one dropped when no command ran.
 */
export async function carryInto(ctx: JigCtx, owner: string, tree: string, verb: string, id: string, addShares: readonly string[], err: Say): Promise<void> {
  const shares = recordedShares(ctx, id);
  if (addShares.length > 0) {
    for (const one of addShares) {
      if (one !== "" && !shares.includes(one)) shares.push(one);
    }
    await rewriteState(ctx, id, verb, "share", shares.join(","), err);
  }
  const outcome = await bootstrapWorktree(ctx, owner, tree, verb, id, shares, err);
  if (outcome !== "") await rewriteState(ctx, id, verb, "setup", outcome, err);
  else if (stateGet(ctx, id, "setup") !== "") await rewriteStateRemove(ctx, id, verb, "setup", err);
}

/** `_task_borrowed_workspace <id>`: the owner's physical workspace of `id` when this checkout borrows it, else undefined. */
async function borrowedWorkspace(ctx: JigCtx, id: string): Promise<string | undefined> {
  const root = await borrowedTasksRoot(ctx);
  if (root !== undefined && !isSymlink(`${root}/${id}`)) return isDir(`${root}/${id}`) ? `${root}/${id}` : undefined;
  const link = `${ctx.root}/${AI}/workspace/tasks/${id}`;
  if (!isSymlink(link)) return undefined;
  const real = physicalDir(link);
  if (real === undefined) return undefined;
  return (await worktreeHolds(ctx, real, `${AI}/workspace/tasks/${id}`)) ? real : undefined;
}

/** The checkout this task worktree borrows the workspace of `id` from; undefined in the checkout that owns it. */
export async function lendingCheckout(ctx: JigCtx, id: string): Promise<string | undefined> {
  const workspace = await borrowedWorkspace(ctx, id);
  if (workspace === undefined) return undefined;
  const suffix = `/${AI}/workspace/tasks/${id}`;
  return workspace.endsWith(suffix) ? workspace.slice(0, -suffix.length) : workspace;
}

/**
 * `jig task bootstrap <id> [--share <dir>]...` (`task_bootstrap`): carry the declared state into the task's existing
 * worktree again, from either side — in the owning checkout git says where the branch is checked out; inside the worktree
 * the borrowed workspace says which checkout owns it. Idempotent: it fills only what the worktree lacks.
 */
export async function taskBootstrap(ctx: JigCtx, args: readonly string[], err: Say): Promise<void> {
  const verb = "task bootstrap";
  if (args.length < 1) throw usageError(taskUsage("bootstrap") as string);
  const id = args[0] as string;
  const add: string[] = [];
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--share") {
      if (i + 1 >= args.length) throw die("task bootstrap: --share needs a directory");
      add.push(shareArg(verb, args[i + 1] as string));
      i += 2;
    } else throw die(`task bootstrap: unknown argument: ${a}`);
  }
  if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
  await guard(ctx, id, verb);
  const branch = stateGet(ctx, id, "branch");
  if (branch === "") throw die(`task bootstrap: ${id} has not been started yet`);

  let owner: string;
  let tree: string;
  const lender = await lendingCheckout(ctx, id);
  const here = physicalDir(ctx.root);
  if (here === undefined) throw die("task bootstrap: cannot resolve this checkout");
  if (lender !== undefined) {
    tree = here;
    owner = lender;
  } else {
    owner = here;
    tree = worktreeFor(branch, await taskWorktrees(ctx));
    if (tree === "") throw die(`task bootstrap: ${id} has no worktree of its own`);
  }
  if (!isDir(owner)) throw die(`task bootstrap: cannot find the checkout that owns ${id}`);
  if (owner === tree) throw die(`task bootstrap: ${id} is not in a worktree of its own`);
  await carryInto(ctx, owner, tree, verb, id, add, err);
}
