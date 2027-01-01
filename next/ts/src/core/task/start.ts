// `jig task start <id>` (task_start and its helpers in scripts/lib/task.sh), the text form: begin work on a filed task —
// cut its branch from the freshest base (the epic of the spec its `Spec:` line names, else `git.base_branch`), check it
// out here, and record where it forked from (ADR-0026, ADR-0039, ADR-0040); or, with `--worktree`, cut it in a worktree
// of its own that borrows this checkout's task workspaces by link (ADR-0029), undoing itself when it cannot finish, and
// carry into it the state git does not track (core/task/bootstrap.ts) unless `--no-bootstrap` says not to. `--worktree` on
// a task already started moves it out of this checkout into a worktree of its own (`_task_move_to_worktree`). A task the
// queue outranks starts only `--out-of-order` with a reason.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { trimStart } from "../storage/flat.ts";
import { ShareRefused, carryInto, shareArg } from "./bootstrap.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import { realNow } from "../forge/net.ts";
import { freshBaseRef } from "../git/fresh.ts";
import { baseRef } from "../git/read.ts";
import { isAncestor, sha as refSha } from "../git/refs.ts";
import { nowUtc, today } from "../clock.ts";
import { readForgeCache } from "../staging/forgecache.ts";
import { stagingInUse } from "../staging/parked.ts";
import { liveTaskOn, roundPr } from "./adopted.ts";
import { branchNameOk } from "../git/refs.ts";
import { cfgBool, taskBranchName } from "../housekeeping/branches.ts";
import { taskWorktrees, worktreeFor, worktreeRoot } from "../housekeeping/worktree.ts";
import { checkoutHolders } from "../checkout/held.ts";
import { verifyHere } from "../checkout/leave.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { queueAhead, queueSkippedAbove } from "../queue/next.ts";
import { queuePlace } from "../queue/read.ts";
import { specEpic, specLink, taskHasGoal } from "../queue/facts.ts";
import { cfg } from "../storage/config.ts";
import { readQueueLines } from "../storage/queue.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import { readRoadmap, readTaskMd } from "../storage/taskfiles.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { dirLinkKind, exists, isDir, isSymlink, linkDir, makeDirsOk, physicalDir, removeEmptyDirQuietly, removeQuietly } from "../storage/taskwrite.ts";
import { candidatesForBranch } from "./current.ts";
import { holderWords } from "./park.ts";
import { stateGet, usageError, workspaceDir } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { guard, info, landState, stateSet, warn, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

export { ShareRefused };

const VERB = "task start";

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** The TMPDIR a probe is made under, as bash's `mktemp` takes it. */
function tmpdir(ctx: JigCtx): string {
  return paths.fromOs(bashTempDir(ctx.env));
}

/** `_task_current_branch`: the branch checked out here, or `detached`. */
async function currentBranchOrDetached(ctx: JigCtx): Promise<string> {
  const r = await git(ctx, ctx.root, ["symbolic-ref", "--short", "HEAD"]);
  return r.code === 0 ? chomp(text(r.stdout)) : "detached";
}

/** `jig_tracked_changes`: the lines of `git status --porcelain` git already tracks (never `??`). */
async function trackedChanges(ctx: JigCtx): Promise<string[]> {
  const r = await git(ctx, ctx.root, ["status", "--porcelain"]);
  return text(r.stdout)
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("??"));
}

/** `_task_started <id>`: a branch and a fork point are recorded. */
export function started(ctx: JigCtx, id: string): boolean {
  return stateGet(ctx, id, "branch") !== "" && stateGet(ctx, id, "base_commit") !== "";
}

/**
 * `_task_start_refusal <id>`: why `jig task start <id>` refuses this task by its state, or "": a task with a fork point is
 * started. The one guard the command and the actions table both ask.
 */
export function startRefusal(ctx: JigCtx, id: string): string {
  if (!started(ctx, id)) return "";
  return `task start: already started on ${stateGet(ctx, id, "branch")}; to give it a worktree of its own: \`jig task start ${id} --worktree\``;
}

/** `_task_start_goal_refusal <id>`: a T3/T4 task with no goal is refused. */
export function goalRefusal(ctx: JigCtx, id: string): string {
  const cls = stateGet(ctx, id, "class");
  if (cls !== "T3" && cls !== "T4") return "";
  if (taskHasGoal(readTaskMd(ctx, id) ?? "")) return "";
  return `task start: ${id} is ${cls} and has no goal: \`## Goal\` in task.md is empty; write it first with \`jig task artifact write ${id} task --from <file>\``;
}

/** `_task_branch_name <id>`: the branch `git.branch_template` names; dies on a template, name or branch that cannot be used. */
async function branchName(ctx: JigCtx, id: string): Promise<string> {
  const template = cfg(ctx, ctx.keys, "git.branch_template", "task/{id}");
  if (!template.includes("{id}")) throw die(`task start: git.branch_template must contain {id}: ${template}`);
  const name = taskBranchName(ctx, id);
  if (!(await branchNameOk(ctx, name))) throw die(`task start: git rejects the branch name: ${name}`);
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).code === 0) {
    throw die(`task start: branch already exists: ${name} (reusing it would attach this task to someone else's work)`);
  }
  return name;
}

/** `_task_start_note_no_epic <spec> <default>`: the note for a spec with no epic of which nothing has merged yet. */
function noteNoEpic(ctx: JigCtx, spec: string, def: string, err: Say): void {
  const roadmap = readRoadmap(ctx, spec);
  if (roadmap !== undefined && roadmap.split("\n").some((l) => /^[ \t\n\v\f\r]*[-*][ \t\n\v\f\r]+\[[xX]\]/.test(l))) return;
  for (const id of taskIdsWithState(ctx)) {
    if (readStateValue(ctx, id, "status") !== "consolidated") continue;
    const md = readTaskMd(ctx, id);
    if (md === undefined) continue;
    const link = specLink(md);
    if (link.kind === "spec" && link.id === spec) return;
  }
  info(ctx, err, `task start: spec ${spec} has no epic; its tasks will merge into ${def}`);
}

/** What a task starts from: the branch it is cut from, and the base its pull request goes to. The same, but for a finishing task. */
interface Start {
  readonly cut: string;
  readonly base: string;
  /** Whether the project is on the staging flow, read before the branch is cut: the epic it is cut from may not carry the setting. */
  readonly staging: boolean;
}

/** How long `task start` waits for the staging branch: it only feeds a hint, and the task starts without it. */
const STAGING_FETCH_SECONDS = 15;

/** origin/staging refreshed for a task that will land there, for the `staging:` lines of `jig context` (core/staging/files.ts). */
async function fetchStaging(ctx: JigCtx, forge: Forge): Promise<void> {
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return;
  forge.deadline.at = realNow() + STAGING_FETCH_SECONDS;
  try {
    await forge.fetchBranches(VERB, [staging]);
  } finally {
    forge.deadline.at = undefined;
  }
}

/**
 * `_task_start_base <id>`: the base the task is cut from, refreshed from origin; every way a phase could land on main dies.
 * With <finish> the task finishes the epic of its spec: cut from the epic, and its base is the base branch (on the direct flow
 * it holds the review of the whole epic, and `jig spec ship` ships the epic from its branch).
 */
async function startBase(ctx: JigCtx, id: string, finish: boolean, err: Say): Promise<Start> {
  const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
  let base = def;
  let spec = "";
  const md = readTaskMd(ctx, id);
  if (md !== undefined) {
    const link = specLink(md);
    if (link.kind === "conflict") throw die(`task start: ${id} links to more than one spec; keep one Spec: line`);
    if (link.kind === "spec") {
      spec = link.id;
      const roadmap = readRoadmap(ctx, spec);
      if (roadmap === undefined) throw die(`task start: ${id} links to spec ${spec}, which this checkout does not have; switch to a branch that has it`);
      const epic = specEpic(roadmap);
      if (epic.kind === "conflict") throw die(`task start: spec ${spec} declares more than one epic; keep one Epic: line`);
      if (epic.kind === "epic") {
        base = epic.branch;
        if (epic.state !== "open") {
          throw die(`task start: spec ${spec} marks epic ${base} finished; drop "— finished" from its Epic: line to cut tasks from it, or link the task to another spec`);
        }
      }
    }
  }
  if (finish) {
    if (base === def) throw die(`task start: --finish-epic needs the spec whose epic ${id} finishes: a line \`Spec: .ai/specs/<spec>/\` in task.md, and an open epic in that spec's roadmap`);
    if (base !== `epic/${spec}`) throw die(`task start: --finish-epic: the epic of spec ${spec} is ${base}, not epic/${spec}; without that name nobody can tell from git that the task finishes it`);
    if (!cfgBool(ctx, "git.branch_per_task", true)) throw die("task start: --finish-epic needs git.branch_per_task: true; the task that finishes an epic has a branch of its own");
  }
  if (!(await branchNameOk(ctx, base))) throw die(`task start: git rejects the base branch name: ${base}`);
  const forge = new Forge(ctx, { at: undefined }, err);
  if (base === def) {
    await forge.fetchBranches(VERB, [def]);
    if (spec !== "") noteNoEpic(ctx, spec, def, err);
  } else {
    await forge.fetchBranches(VERB, [def, base]);
    if ((await baseRef(ctx, base)) === "") {
      throw die(`task start: epic ${base} of spec ${spec} exists neither here nor on origin; push it, or create it with \`jig spec epic ${spec}\``);
    }
  }
  if (finish || base === def) await fetchStaging(ctx, forge);
  return { cut: base, base: finish ? def : base, staging: cfg(ctx, ctx.keys, "git.flow", "direct") === "staging" };
}

/** `_task_dirty_only_spec <lines>`: the one spec every tracked change lies under, or "". */
function dirtyOnlySpec(ctx: JigCtx, tracked: readonly string[]): string {
  const ids = new Set<string>();
  for (const line of tracked) {
    let p = line.slice(3);
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4);
    if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
    if (p.startsWith(".ai/specs/")) {
      const rest = p.slice(".ai/specs/".length);
      const slash = rest.indexOf("/");
      ids.add(slash >= 0 ? rest.slice(0, slash) : rest);
    } else ids.add("");
  }
  if (ids.size !== 1) return "";
  const id = [...ids][0] as string;
  if (id === "" || !validTaskId(id) || !isDir(paths.join(ctx.root, ".ai", "specs", id))) return "";
  return id;
}

/** What a take of an existing branch (`--on-branch`) changes in the words of a refusal: its command, and whether HEAD is on it. */
interface Take {
  branch: string;
  base: string;
  onIt: boolean;
}

/** The command that starts <id> in a worktree of its own; a take keeps its flags, or it would cut a new branch. */
function worktreeRoad(id: string, take: Take | undefined): string {
  const flags = take === undefined ? "" : ` --on-branch ${take.branch}${take.base === "" ? "" : ` --base ${take.base}`}`;
  return `\`jig task start ${id}${flags} --worktree\``;
}

/**
 * `_task_refuse_dirty_tree <branch> <id>`: a tracked change refuses the start, naming the way out. A take never advises a
 * commit: the branch's tip would become the fork point, and a round's fixes committed before it are outside the task's change.
 */
async function refuseDirty(ctx: JigCtx, branch: string, id: string, take?: Take): Promise<void> {
  const tracked = await trackedChanges(ctx);
  if (tracked.length === 0) return;
  const aside = `do not commit them: what is committed before the take is outside the task's change, and review does not read it. Set them aside with \`git stash push -m ${id}\`, run this command again, then take back with \`git stash pop stash@{n}\` the entry that \`git stash list\` shows named ${id} (every worktree shares that list)`;
  // On the branch itself the changes are the round's, whatever else they look like, and a worktree is refused there.
  if (take?.onIt === true) throw die(`task start: uncommitted changes on ${take.branch}; if they are this round's fixes, ${aside}`);
  const fork = cfgBool(ctx, "git.branch_per_task", true) ? `, or start it in its own worktree: ${worktreeRoad(id, take)}` : "";
  const spec = dirtyOnlySpec(ctx, tracked);
  if (spec !== "") throw die(`task start: uncommitted changes under .ai/specs/${spec}/; ship it first: \`jig spec ship ${spec}\`${fork}`);
  const candidates = await candidatesForBranch(ctx, branch);
  if (candidates.length === 1) {
    const owner = candidates[0] as string;
    throw die(`task start: uncommitted changes in the working tree, likely from task ${owner}; run \`jig task pause ${owner} --stash\` first${fork}`);
  }
  if (take !== undefined) throw die(`task start: uncommitted changes in the working tree; if they are this round's fixes, ${aside}; if they are other work, pause the task that owns them with --stash${fork}`);
  throw die(`task start: uncommitted changes in the working tree; commit them, or pause the task that owns them with --stash${fork}`);
}

/** `_task_refuse_busy_checkout <id>`: another started task holds HEAD here: what is known of it, and the ways out (fapost-jig/jig#1054). */
async function refuseBusy(ctx: JigCtx, id: string, take?: Take): Promise<void> {
  const occ = await checkoutHolders(ctx, id);
  const first = occ[0];
  if (first === undefined) return;
  const more = occ.length > 1 ? ` (and ${occ.length - 1} more)` : "";
  throw die(
    `task start: this checkout is in use: ${first.why}${more}; ${await holderWords(ctx, first.name)}; start ${id} in its own worktree: ${worktreeRoad(id, take)}, or wait until that work has finished`,
  );
}

/**
 * A `jig verify` running here, which a new branch would pull the tree out from under. The record of its task refused before; a
 * pause ends that (adr-20261227-a-pause-frees-the-checkout), and the run may go on past it.
 */
function refuseVerifying(ctx: JigCtx, id: string): void {
  if (!cfgBool(ctx, "git.branch_per_task", true) || !verifyHere(ctx)) return;
  throw die(`task start: \`jig verify\` is running in this checkout, and a new branch would change the files under it; start ${id} in its own worktree: \`jig task start ${id} --worktree\`, or wait until it ends`);
}

/** `_task_executor_freeze <id>`: each effective executor field of <state>, and where it came from, as keys and values. */
function executorFields(ctx: JigCtx, state: string): Array<readonly [string, string]> {
  return ["implement_runtime", "review_runtime", "implement_model", "review_model"].flatMap((key) => {
    let value = valueIn(state, `executor_${key}`);
    let source = "task";
    if (value === "") {
      value = cfg(ctx, ctx.keys, `executor.${key}`, "");
      source = value !== "" ? "local config" : "default";
    }
    return [[`executor_${key}`, value], [`executor_${key}_source`, source]] as const;
  });
}

/**
 * What a start records, as one write over the state as it is then: its keys and the frozen executor fields. A start has made
 * its branch by now, so it never refuses.
 */
async function recordStart(ctx: JigCtx, id: string, fields: ReadonlyArray<readonly [string, string]>, err: Say): Promise<void> {
  await guard(ctx, id, VERB);
  const day = today(ctx.clock);
  landState(ctx, id, (state) => [...fields, ...executorFields(ctx, state)].reduce((t, [key, value]) => stateSet(t, key, value, day), state), err);
}

/** `_task_base_hint` and `_task_paused_hint`. */
function baseHint(ctx: JigCtx, id: string, { cut, base, staging }: Start, err: Say): void {
  if (cut !== base) {
    const spec = cut.slice("epic/".length);
    if (!staging) {
      info(ctx, err, `task start: ${id} finishes ${cut} and goes into ${base}; merge ${base} into it, review the whole epic here, run \`jig spec epic ${spec} --finish\` on its branch, then \`jig spec ship ${spec}\` from it ships the epic`);
      return;
    }
    info(ctx, err, `task start: ${id} finishes ${cut} and goes into ${base} through staging; merge ${base} into it, then run \`jig spec epic ${spec} --finish\` on its branch`);
    return;
  }
  if (base !== cfg(ctx, ctx.keys, "git.base_branch", "main")) info(ctx, err, `task start: ${id} is cut from ${base}; open its pull request into ${base}`);
}

function pausedHint(ctx: JigCtx, id: string, where: string, err: Say): void {
  if (stateGet(ctx, id, "paused") === "true") info(ctx, err, `task start: ${id} is paused; run \`jig task resume ${id}\`${where} to make it current`);
}

/** `_task_record_out_of_order`: the task it went ahead of and the reason, when the start was asked to go out of order. */
async function recordOutOfOrder(ctx: JigCtx, id: string, asked: boolean, ahead: string, reason: string, err: Say): Promise<void> {
  if (!asked) return;
  if (ahead === "") {
    const placed = queuePlace(readQueueLines(ctx), id) !== undefined;
    // Tasks above it that the advice skips (started, taken, paused, waiting, held) do not outrank it, but it is not first.
    const skipped = placed ? await queueSkippedAbove(ctx, id) : [];
    const tail = "--out-of-order was not needed and nothing was recorded";
    if (skipped.length === 0) info(ctx, err, `task start: ${id} is ${placed ? "first in the queue" : "not in the queue"}; ${tail}`);
    else if (skipped.length === 1) info(ctx, err, `task start: nothing the queue advises outranks ${id}: ${skipped[0]!.ref}, above it, is ${skipped[0]!.why}; ${tail}`);
    else info(ctx, err, `task start: nothing the queue advises outranks ${id}: ${skipped.map((k) => `${k.ref} (${k.why})`).join(", ")} above it are skipped by the advice; ${tail}`);
    return;
  }
  const r = reason.replace(/[\t\r\n]/g, " ");
  await guard(ctx, id, VERB);
  const day = today(ctx.clock);
  landState(ctx, id, (t) => stateSet(stateSet(t, "out_of_order_over", ahead, day), "out_of_order_reason", r, day), err);
  info(ctx, err, `task start: ${id} was started ahead of ${ahead}; the reason is recorded: ${r}`);
}

/** `_task_link_workspace <owner> <tree> <id>`: the owner's whole `tasks/` linked into the tree, else this task alone. */
async function linkWorkspace(ctx: JigCtx, owner: string, tree: string, id: string): Promise<boolean> {
  const rel = ".ai/workspace/tasks";
  const tasks = `${tree}/${rel}`;
  if (!makeDirsOk(`${tree}/.ai/workspace`)) return false;
  if ((await git(ctx, tree, ["check-ignore", "-q", rel])).code === 0) {
    removeEmptyDirQuietly(tasks);
    if (!exists(tasks) && !isSymlink(tasks)) {
      if (linkDir(tmpdir(ctx), paths.dirname(owner), tasks)) return true;
    }
  }
  if (!makeDirsOk(tasks)) return false;
  return linkDir(tmpdir(ctx), owner, `${tasks}/${id}`);
}

/** `_task_undo_worktree_start`: what a failed `--worktree` start made, taken back; a branch anyone committed to stays. */
async function undoWorktreeStart(ctx: JigCtx, branch: string, path: string, commit: string): Promise<void> {
  await git(ctx, ctx.root, ["worktree", "remove", path]);
  await git(ctx, ctx.root, ["worktree", "prune"]);
  if (worktreeFor(branch, await taskWorktrees(ctx)) === "") await git(ctx, ctx.root, ["update-ref", "-d", `refs/heads/${branch}`, commit]);
}

const NEEDS_PER_TASK = "task start: --worktree needs git.branch_per_task: true (one branch cannot be checked out in two worktrees)";

/** `_task_start_in_worktree <id> <base>`: the task started on its own branch in a new worktree; prints its path. */
async function startInWorktree(ctx: JigCtx, id: string, from: Start, bootstrap: boolean, shares: readonly string[], err: Say): Promise<string> {
  if (!cfgBool(ctx, "git.branch_per_task", true)) throw die(NEEDS_PER_TASK);
  const branch = await branchName(ctx, id);
  let path = `${worktreeRoot(ctx)}/${id}`;
  if (exists(path) || isSymlink(path)) throw die(`task start: worktree path already exists: ${path}`);
  const owner = physicalDir(workspaceDir(ctx, id));
  if (owner === undefined) throw die(`task start: cannot resolve the workspace of ${id}`);
  if (dirLinkKind(tmpdir(ctx)) === "none") {
    throw die("task start: --worktree needs a directory link, and neither a symlink nor a junction can be made here; start the task in this checkout instead");
  }
  const start = await freshBaseRef(ctx, from.cut, VERB, err);
  const c = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${start}^{commit}`]);
  if (c.code !== 0) throw die(`task start: cannot resolve ${start}`);
  const commit = chomp(text(c.stdout));
  if ((await git(ctx, ctx.root, ["worktree", "add", "-q", "-b", branch, path, commit])).code !== 0) {
    await undoWorktreeStart(ctx, branch, path, commit);
    throw die(`task start: could not create worktree ${path}`);
  }
  if (!(await linkWorkspace(ctx, owner, path, id))) {
    await undoWorktreeStart(ctx, branch, path, commit);
    throw die(`task start: could not link the workspace of ${id} into ${path}`);
  }
  const real = physicalDir(path);
  if (real === undefined) throw die(`task start: cannot resolve worktree ${path}`);
  path = real;
  const epic: ReadonlyArray<readonly [string, string]> = from.cut !== from.base ? [["finishes_epic", from.cut]] : [];
  await recordStart(ctx, id, [["branch", branch], ["base_commit", commit], ["base_branch", from.base], ...epic], err);
  // Only now, with the task started and its workspace linked, is the state git does not track carried over: last, and
  // never fatal (adr-20260924-a-worktree-carries-what-git-does-not).
  if (bootstrap) await carryInto(ctx, ctx.root, path, VERB, id, shares, err);
  baseHint(ctx, id, from, err);
  pausedHint(ctx, id, " there", err);
  info(ctx, err, `task start: ${id} is on ${branch} in its own worktree; open a new agent session in ${path}`);
  return `${path}\n`;
}

/** `_task_undo_move <moved> <branch> <path>`: a half-made move undone; this checkout put back on the branch it left. */
async function undoMove(ctx: JigCtx, moved: boolean, branch: string, path: string, err: Say): Promise<void> {
  await git(ctx, ctx.root, ["worktree", "remove", path]);
  await git(ctx, ctx.root, ["worktree", "prune"]);
  if (!moved) return;
  if ((await git(ctx, ctx.root, ["switch", "-q", branch])).code !== 0) {
    info(ctx, err, `task start: could not put this checkout back on ${branch} (a worktree is still at ${path}); remove it with \`git worktree remove\`, then \`git switch ${branch}\``);
  }
}

/**
 * `_task_move_to_worktree <id> <branch> <bootstrap>`: a task already started given a worktree of its own — the branch freed
 * here (only from a clean tree, onto the task's base branch), the worktree added on it, the workspace linked, the declared
 * state carried. Nothing is recorded anew; every refusal comes before anything is changed, and a failure after the switch
 * puts HEAD back. The branch is never deleted.
 */
async function moveToWorktree(ctx: JigCtx, id: string, branch: string, bootstrap: boolean, shares: readonly string[], err: Say): Promise<string> {
  if (!cfgBool(ctx, "git.branch_per_task", true)) throw die(NEEDS_PER_TASK);
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code !== 0) {
    throw die(`task start: ${id} is started on ${branch}, which does not exist here; nothing to move`);
  }
  const other = worktreeFor(branch, await taskWorktrees(ctx));
  if (other !== "") throw die(`task start: ${id} is already on ${branch} in its own worktree: ${other}`);
  const here = await currentBranchOrDetached(ctx);
  let path = `${worktreeRoot(ctx)}/${id}`;
  if (exists(path) || isSymlink(path)) throw die(`task start: worktree path already exists: ${path}`);
  const owner = physicalDir(workspaceDir(ctx, id));
  if (owner === undefined) throw die(`task start: cannot resolve the workspace of ${id}`);
  if (dirLinkKind(tmpdir(ctx)) === "none") {
    throw die("task start: --worktree needs a directory link, and neither a symlink nor a junction can be made here");
  }
  let target = "";
  let moved = false;
  if (here === branch) {
    // This checkout holds the branch: it has to let go first.
    if ((await trackedChanges(ctx)).length > 0) {
      throw die(`task start: ${branch} is checked out here with uncommitted changes, and a worktree cannot take them along; commit them, or run \`jig task pause ${id} --stash\`, then move the task`);
    }
    target = stateGet(ctx, id, "base_branch");
    if (target === "") target = cfg(ctx, ctx.keys, "git.base_branch", "main");
    if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}`])).code !== 0) {
      throw die(`task start: cannot leave ${branch} here: base branch ${target} does not exist locally; switch this checkout to another branch, then run this again`);
    }
    if ((await git(ctx, ctx.root, ["switch", "-q", target])).code !== 0) {
      throw die(`task start: cannot leave ${branch} here: switching this checkout to ${target} failed (checked out in another worktree, or it would overwrite a file); switch it to another branch yourself, then run this again`);
    }
    moved = true;
  }
  if ((await git(ctx, ctx.root, ["worktree", "add", "-q", path, branch])).code !== 0) {
    await undoMove(ctx, moved, branch, path, err);
    throw die(`task start: could not create worktree ${path}; ${id} stays on ${branch}`);
  }
  if (!(await linkWorkspace(ctx, owner, path, id))) {
    await undoMove(ctx, moved, branch, path, err);
    throw die(`task start: could not link the workspace of ${id} into ${path}`);
  }
  const real = physicalDir(path);
  if (real === undefined) throw die(`task start: cannot resolve worktree ${path}`);
  path = real;
  if (bootstrap) await carryInto(ctx, ctx.root, path, VERB, id, shares, err);
  pausedHint(ctx, id, " there", err);
  if (moved) info(ctx, err, `task start: ${id} moved to its own worktree; this checkout is on ${target} now`);
  info(ctx, err, `task start: ${id} is on ${branch} in its own worktree; open a new agent session in ${path}`);
  return `${path}\n`;
}

/** `_task_start_branch <name> <base>`: the branch cut from the freshest base and checked out here; its commit. */
async function startBranch(ctx: JigCtx, name: string, base: string, err: Say): Promise<string | undefined> {
  let start: string;
  try {
    start = await freshBaseRef(ctx, base, VERB, err);
  } catch (e) {
    // bash dies inside the substitution: its message is printed, and the caller's refusal follows it.
    if (!(e instanceof JigError)) throw e;
    err(`jig: error: ${e.message}\n`);
    return undefined;
  }
  const c = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${start}^{commit}`]);
  if (c.code !== 0) return undefined;
  const commit = chomp(text(c.stdout));
  if ((await git(ctx, ctx.root, ["checkout", "-q", "-b", name, commit])).code !== 0) return undefined;
  return commit;
}

/** The base of the open pull request from `branch` that the local forge cache knows (no network), or "". */
async function cachedPrBase(ctx: JigCtx, branch: string): Promise<string> {
  for (const line of await readForgeCache(ctx)) {
    const f = line.split(/\t+/);
    if (f[0] === branch && (f[2] === "open" || f[2] === "opened") && (f[1] ?? "") !== "") return f[1] as string;
  }
  return "";
}

/** Where HEAD is: the branch checked out, or the commit of a detached HEAD. */
async function headPosition(ctx: JigCtx): Promise<{ branch: string; commit: string }> {
  const r = await git(ctx, ctx.root, ["symbolic-ref", "--short", "HEAD"]);
  if (r.code === 0) return { branch: chomp(text(r.stdout)), commit: "" };
  return { branch: "", commit: (await refSha(ctx, "HEAD")) as string };
}

/** What a take has done to git so far, for `undoTake`. */
interface Taken {
  /** The commit of the local branch this run made from origin's, "" when the branch was here already. */
  made: string;
  /** The worktree this run asked git to add, "" for none. */
  worktree: string;
  /** The link to the task's workspace this run made in a worktree that was there already, "" for none. */
  link: string;
  /** Where HEAD was before this run asked git to switch, undefined when it did not. */
  from: { branch: string; commit: string } | undefined;
}

/**
 * A take that failed, taken back: the worktree it added removed and pruned, HEAD put back, and only then the local branch it
 * made deleted, while its tip is still origin's and no checkout holds it. A branch that existed is never deleted, and a
 * fast-forward of one to origin's stays: nothing is lost by it.
 */
async function undoTake(ctx: JigCtx, id: string, branch: string, taken: Taken, err: Say): Promise<void> {
  if (taken.link !== "" && isSymlink(taken.link)) removeQuietly(taken.link);
  if (taken.worktree !== "") {
    // The workspace links go first, as links: git refuses to remove a worktree holding an untracked one.
    const tasks = `${taken.worktree}/.ai/workspace/tasks`;
    const link = isSymlink(tasks) ? tasks : `${tasks}/${id}`;
    if (isSymlink(link)) removeQuietly(link);
    await git(ctx, ctx.root, ["worktree", "remove", taken.worktree]);
    await git(ctx, ctx.root, ["worktree", "prune"]);
    if (exists(taken.worktree)) warn(err, `task start: could not remove the worktree ${taken.worktree}; remove it with \`git worktree remove\``);
  }
  const from = taken.from;
  if (from !== undefined) {
    const at = await headPosition(ctx);
    if (at.branch !== from.branch || at.commit !== from.commit) {
      const to = from.branch !== "" ? ["--no-guess", from.branch] : ["--detach", from.commit];
      await git(ctx, ctx.root, ["switch", "-q", ...to]);
      const now = await headPosition(ctx);
      if (now.branch !== from.branch || now.commit !== from.commit) warn(err, `task start: could not put this checkout back on ${from.branch || from.commit}; run \`git switch ${to.join(" ")}\``);
    }
  }
  if (taken.made !== "" && (await headPosition(ctx)).branch !== branch && worktreeFor(branch, await taskWorktrees(ctx)) === "") {
    await git(ctx, ctx.root, ["update-ref", "-d", `refs/heads/${branch}`, taken.made]);
  }
}

/** A take that moves HEAD, or the files here, is refused while `jig verify` runs here, with or without a branch per task. */
function refuseVerifyingTake(ctx: JigCtx, id: string, take: Take): void {
  if (!verifyHere(ctx)) return;
  const own = !take.onIt && cfgBool(ctx, "git.branch_per_task", true) ? `start ${id} in its own worktree: ${worktreeRoad(id, take)}, or ` : "";
  throw die(`task start: \`jig verify\` is running in this checkout, and taking ${take.branch} would change the files under it; ${own}wait until it ends`);
}

/**
 * `jig task start <id> --on-branch <branch> [--base <b>] [--worktree]`: the task takes a branch that already exists (the open pull
 * request of a review round) instead of cutting its own. Everything that can refuse comes before the first write to git; a
 * failure after it is undone (`undoTake`), and the state is written once, last.
 */
async function adoptBranch(ctx: JigCtx, id: string, branch: string, baseArg: string, worktree: boolean, bootstrap: boolean, shares: readonly string[], err: Say): Promise<string> {
  if (!(await branchNameOk(ctx, branch))) throw die(`task start: git rejects the branch name: ${branch}`);
  const def = cfg(ctx, ctx.keys, "git.base_branch", "main");
  if (branch === def) throw die(`task start: --on-branch ${branch} is the base branch; a round belongs on the branch of a pull request`);
  if (branch.startsWith("epic/")) throw die(`task start: --on-branch ${branch} is an epic branch; a round belongs on the branch of a pull request, and a commit on the epic's own line is never covered by its audit`);
  if (branch === (await stagingInUse(ctx))) throw die(`task start: --on-branch ${branch} is the staging branch; a round belongs on the branch of a pull request`);
  if (worktree && !cfgBool(ctx, "git.branch_per_task", true)) throw die(NEEDS_PER_TASK);
  const forge = new Forge(ctx, { at: undefined }, err);
  await forge.fetchBranches(VERB, [branch]);
  const local = (await refSha(ctx, `refs/heads/${branch}`)) as string;
  const remote = (await refSha(ctx, `refs/remotes/origin/${branch}`)) as string;
  if (local === "" && remote === "") throw die(`task start: branch ${branch} exists neither here nor on origin; nothing to take`);
  const behind = local !== "" && remote !== "" && local !== remote && (await isAncestor(ctx, local, remote));
  if (local !== "" && remote !== "" && local !== remote && !behind && !(await isAncestor(ctx, remote, local))) {
    throw die(`task start: ${branch} here and on origin have diverged; reconcile them yourself (merge or rebase), then run this again`);
  }
  const other = liveTaskOn(ctx, branch, id);
  if (other !== undefined) throw die(`task start: ${branch} is already led by task ${other}; make the fixes in that task, or close it first`);
  // What the forge says now goes before the cache, which may still call a merged pull request open; without an answer the cache stands.
  let known = await cachedPrBase(ctx, branch);
  const pr = await roundPr(forge, branch, baseArg || known);
  if (pr.kind === "merged") throw die(`task start: ${branch} has no open pull request and a merged one: its pull request is merged, so there is no round to take`);
  if (pr.kind === "open") known = pr.base;
  const prBase = baseArg || known;
  const base = prBase || def;
  if (!(await branchNameOk(ctx, base))) throw die(`task start: git rejects the base branch name: ${base}`);
  await forge.fetchBranches(VERB, [base]);
  const tip = local === "" || behind ? remote : local;
  const bref = await baseRef(ctx, base);
  if (bref !== "" && (await isAncestor(ctx, tip, bref))) throw die(`task start: ${branch} is already in ${base}: its pull request is merged, so there is no round to take`);
  const md = readTaskMd(ctx, id);
  if (md !== undefined) {
    const link = specLink(md);
    if (link.kind === "spec") {
      const epic = specEpic(readRoadmap(ctx, link.id) ?? "");
      if (epic.kind === "epic" && epic.branch !== base) info(ctx, err, `task start: ${id} links to spec ${link.id} (epic ${epic.branch}), but its round goes into ${base}, the base of the pull request; the spec does not choose it`);
    }
  }
  const elsewhere = worktreeFor(branch, await taskWorktrees(ctx));
  const head = await headPosition(ctx);
  const onIt = head.branch === branch;
  if (worktree && (onIt || elsewhere !== "")) throw die(`task start: ${branch} is checked out in ${onIt ? "this checkout" : elsewhere}; take it without --worktree there, or free the branch first`);
  if (!onIt && elsewhere !== "" && behind) throw die(`task start: ${branch} is checked out in ${elsewhere} and is behind origin; bring it up to origin/${branch} there, then run this again`);
  const moves = !worktree && !onIt && elsewhere === "";
  // Another worktree has the branch, so the round is worked there: it must see the task (the main checkout's workspaces, linked).
  const link = !worktree && !onIt && elsewhere !== "" && !exists(`${elsewhere}/.ai/workspace/tasks/${id}/state`);
  let path = "";
  let owner: string | undefined;
  if (worktree || link) {
    if (worktree) {
      path = `${worktreeRoot(ctx)}/${id}`;
      if (exists(path) || isSymlink(path)) throw die(`task start: worktree path already exists: ${path}`);
    } else if (isSymlink(`${elsewhere}/.ai/workspace/tasks`)) {
      throw die(`task start: ${branch} is checked out in ${elsewhere}, which reads another checkout's task workspaces; free the branch there, then run this again`);
    }
    owner = physicalDir(workspaceDir(ctx, id));
    if (owner === undefined) throw die(`task start: cannot resolve the workspace of ${id}`);
    if (dirLinkKind(tmpdir(ctx)) === "none") throw die(`task start: ${worktree ? "--worktree" : `taking ${branch}, which ${elsewhere} has checked out,`} needs a directory link, and neither a symlink nor a junction can be made here`);
  } else if (moves || onIt) {
    const take = { branch, base: baseArg, onIt };
    await refuseDirty(ctx, head.branch || "detached", id, take);
    if (moves) await refuseBusy(ctx, id, take);
    if (moves || behind) refuseVerifyingTake(ctx, id, take);
  }

  const taken: Taken = { made: "", worktree: "", link: "", from: undefined };
  let commit: string;
  try {
    // The local branch, from origin's when it is missing or behind it.
    if (local === "") {
      if ((await git(ctx, ctx.root, ["branch", "-q", "--track", branch, `refs/remotes/origin/${branch}`])).code !== 0) throw die(`task start: could not make ${branch} from origin/${branch}`);
      taken.made = remote;
    } else if (behind) {
      // Checked out here, the files come along; elsewhere it was refused above.
      const ff = onIt ? ["merge", "-q", "--ff-only", `refs/remotes/origin/${branch}`] : ["update-ref", `refs/heads/${branch}`, remote, local];
      if ((await git(ctx, ctx.root, ff)).code !== 0) throw die(`task start: could not fast-forward ${branch} to origin/${branch}`);
    }
    commit = (await refSha(ctx, `refs/heads/${branch}`)) || tip;
    if (worktree) {
      taken.worktree = path;
      if ((await git(ctx, ctx.root, ["worktree", "add", "-q", path, branch])).code !== 0) throw die(`task start: could not create worktree ${path}`);
      if (!(await linkWorkspace(ctx, owner as string, path, id))) throw die(`task start: could not link the workspace of ${id} into ${path}`);
      path = physicalDir(path) ?? path;
      taken.worktree = path;
    } else if (moves) {
      taken.from = head;
      if ((await git(ctx, ctx.root, ["switch", "-q", "--no-guess", branch])).code !== 0) throw die(`task start: could not switch to ${branch}`);
    } else if (link) {
      if (!(await linkWorkspace(ctx, owner as string, elsewhere, id))) throw die(`task start: could not link the workspace of ${id} into ${elsewhere}`);
      const tasks = `${elsewhere}/.ai/workspace/tasks`;
      taken.link = isSymlink(tasks) ? tasks : `${tasks}/${id}`;
    }
    // One write, so the task is started whole or not at all.
    const fields: Array<readonly [string, string]> = [
      ["branch", branch],
      ["base_commit", commit],
      ["base_branch", base],
      ["branch_adopted", nowUtc(ctx.clock)],
      ...(prBase !== "" ? [["pr_into", prBase] as const] : []),
    ];
    await recordStart(ctx, id, fields, err);
  } catch (e) {
    await undoTake(ctx, id, branch, taken, err);
    throw e;
  }
  if (worktree && bootstrap) await carryInto(ctx, ctx.root, path, VERB, id, shares, err);
  if (prBase === "") info(ctx, err, `task start: no base of the pull request of ${branch} is known here, so ${def} (git.base_branch) is assumed; name another with --base <branch>`);
  info(ctx, err, `task start: ${id} took ${branch} (round on the pull request into ${base}); its change is what comes after ${commit.slice(0, 12)}`);
  if (worktree) info(ctx, err, `task start: open a new agent session in ${path}`);
  else if (!onIt && elsewhere !== "") info(ctx, err, `task start: ${branch} is checked out in ${elsewhere}; open a session there`);
  info(ctx, err, `task start: a review thread that names wrong behaviour is a finding: jig task finding add ${id} --severity P0|P1 --where <path:line> --summary "<thread>" --found-by pull-request; write the other threads in task.md`);
  pausedHint(ctx, id, worktree ? " there" : "", err);
  return worktree ? `${path}\n` : `${branch}\n`;
}

/** `jig task start <id> [--worktree] [--no-bootstrap] [--share <dir>]... [--finish-epic] [--out-of-order --reason <text>]`; its stdout. */
export async function taskStart(ctx: JigCtx, args: readonly string[], err: Say): Promise<string> {
  if (args.length < 1) throw usageError(taskUsage("start") as string);
  const id = args[0] as string;
  let worktree = false;
  let bootstrap = true;
  let outOfOrder = false;
  let finish = false;
  let onBranch = "";
  let baseArg = "";
  let reason = "";
  let reasonGiven = false;
  const shares: string[] = [];
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--worktree") {
      worktree = true;
      i++;
    } else if (a === "--no-bootstrap") {
      bootstrap = false;
      i++;
    } else if (a === "--on-branch" || a === "--base") {
      if (i + 1 >= args.length) throw die(`task start: ${a} needs a branch`);
      if (a === "--base") baseArg = args[i + 1] as string;
      else onBranch = args[i + 1] as string;
      i += 2;
    } else if (a === "--finish-epic") {
      finish = true;
      i++;
    } else if (a === "--out-of-order") {
      outOfOrder = true;
      i++;
    } else if (a === "--reason") {
      if (i + 1 >= args.length) throw die("task start: --reason needs a text");
      reason = trimStart(args[i + 1] as string);
      reasonGiven = true;
      i += 2;
    } else if (a === "--share") {
      if (i + 1 >= args.length) throw die("task start: --share needs a directory");
      shares.push(shareArg(VERB, args[i + 1] as string));
      i += 2;
    } else throw die(`task start: unknown argument: ${a}`);
  }
  if (reasonGiven && !outOfOrder) throw die("task start: --reason gives the cause of --out-of-order; it needs --out-of-order");
  if (outOfOrder && !/[^ \t\n\v\f\r]/.test(reason)) {
    throw die(`task start: --out-of-order needs the reason: jig task start ${id} --out-of-order --reason "<why>"`);
  }
  if (baseArg !== "" && onBranch === "") throw die("task start: --base names the base of the pull request of a branch taken with --on-branch; it needs --on-branch");
  if (onBranch !== "" && finish) throw die("task start: --on-branch and --finish-epic cannot go together");
  if (!bootstrap && !worktree) throw die("task start: --no-bootstrap says what not to carry into a worktree; it needs --worktree");
  if (shares.length > 0 && !worktree) throw die("task start: --share gives a worktree a directory of this checkout; it needs --worktree");
  if (shares.length > 0 && !bootstrap) throw die("task start: --share is done by the bootstrap that --no-bootstrap skips; drop one of them");
  if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
  await guard(ctx, id, VERB);

  // A `branch` with no `base_commit` was recorded at filing: such a task was never started, and starting it repairs it.
  const existing = stateGet(ctx, id, "branch");
  if (started(ctx, id)) {
    if (worktree && !finish) return moveToWorktree(ctx, id, existing, bootstrap, shares, err);
    throw die(startRefusal(ctx, id));
  }
  const refusal = goalRefusal(ctx, id);
  if (refusal !== "") throw die(refusal);
  // The queue's order: a task another one outranks is started only on a reason (adr-20261022).
  const ahead = await queueAhead(ctx, id);
  if (ahead !== undefined && !outOfOrder) {
    const pri = ahead.priority === "-" ? "no priority" : `P${ahead.priority}`;
    throw die(`task start: first in the queue is ${ahead.ref} (${pri}); to start ${id} instead: jig task start ${id} --out-of-order --reason "<why>"`);
  }
  if (!taskHasGoal(readTaskMd(ctx, id) ?? "")) {
    warn(err, `task start: ${id} has no goal: \`## Goal\` in task.md is empty; write it with \`jig task artifact write ${id} task --from <file>\``);
  }
  if (existing !== "") info(ctx, err, `task start: ${id} recorded ${existing} when it was filed, with no fork point; starting it now`);

  if (onBranch !== "") {
    const out = await adoptBranch(ctx, id, onBranch, baseArg, worktree, bootstrap, shares, err);
    await recordOutOfOrder(ctx, id, outOfOrder, ahead?.ref ?? "", reason, err);
    return out;
  }
  const from = await startBase(ctx, id, finish, err);
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", "HEAD"])).code !== 0) {
    throw die("task start: the repository has no commits yet; commit something first (even a README), then start the task");
  }
  const aheadRef = ahead?.ref ?? "";

  if (worktree) {
    const out = await startInWorktree(ctx, id, from, bootstrap, shares, err);
    await recordOutOfOrder(ctx, id, outOfOrder, aheadRef, reason, err);
    return out;
  }

  await refuseDirty(ctx, await currentBranchOrDetached(ctx), id);
  await refuseBusy(ctx, id);
  refuseVerifying(ctx, id);

  let branch: string;
  let commit: string;
  if (cfgBool(ctx, "git.branch_per_task", true)) {
    branch = await branchName(ctx, id);
    const c = await startBranch(ctx, branch, from.cut, err);
    if (c === undefined) throw die(`task start: could not create branch ${branch}`);
    commit = c;
  } else {
    // A project that works on one branch by choice still gets a start: the task records where it began.
    branch = await currentBranchOrDetached(ctx);
    const h = await git(ctx, ctx.root, ["rev-parse", "HEAD"]);
    if (h.code !== 0) throw die("task start: cannot resolve HEAD");
    commit = chomp(text(h.stdout));
  }
  const epic: ReadonlyArray<readonly [string, string]> = from.cut !== from.base ? [["finishes_epic", from.cut]] : [];
  await recordStart(ctx, id, [["branch", branch], ["base_commit", commit], ["base_branch", from.base], ...epic], err);
  baseHint(ctx, id, from, err);
  pausedHint(ctx, id, "", err);
  await recordOutOfOrder(ctx, id, outOfOrder, aheadRef, reason, err);
  return `${branch}\n`;
}
