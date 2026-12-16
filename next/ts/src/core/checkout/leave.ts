// A finished task's branch leaves the checkout (adr-20261216-a-finished-branch-leaves-the-checkout): the one place that
// decides whether the branch this checkout stands on is finished, what stops the checkout from going back to the base
// branch, and how it goes back. `jig checkout base`, the housekeeping step, the status item and the task actions table all
// ask here, so what one offers the others accept. The switch never forces anything: git refuses over changes, and so do
// the blockers below before git is asked.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { baseRef } from "../git/read.ts";
import { branchDeletable, recordedBranches } from "../housekeeping/branches.ts";
import { branchInBase, isAncestor } from "../housekeeping/remote.ts";
import { textLines } from "../os/lines.ts";
import { busyHolder } from "../owntree/lock.ts";
import { paths } from "../os/paths.ts";
import { cacheEntry, readForgeCache } from "../staging/forgecache.ts";
import { recordChanged } from "../task/written.ts";
import { cfg } from "../storage/config.ts";
import { isDirectory, isRegularFile, mtimeSeconds, recordValue, runtimeDir } from "../storage/checkout.ts";
import { byteCompare } from "../storage/bytes.ts";
import { physicalDir, readDir } from "../storage/status.ts";
import { cloneRoot } from "../storage/revision.ts";
import { stateFile, validTaskId, readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { taskBase } from "../task/current.ts";
import { busyTtl } from "../verify/busy.ts";
import { checkoutOccupants } from "./occupants.ts";
import { busySeconds } from "./record.ts";
import { checkoutSession } from "./session.ts";
import { checkoutAgo } from "./taken.ts";

/** How a branch is finished: its task's closing status, or `merged` when its work is in the base. */
export type Finished = "consolidated" | "abandoned" | "archived" | "merged";

/** What the checkout stands on. */
export interface Leave {
  /** The branch HEAD names, "" when HEAD is detached. */
  readonly branch: string;
  /** The branch the checkout would go back to: `git.base_branch`. */
  readonly base: string;
  /** The task whose `branch:` is this one, when a workspace has one. */
  readonly task: string | undefined;
  /** Set when the branch is finished. */
  readonly finished: Finished | undefined;
  /** Why the branch is not finished ("" when it is). */
  readonly why: string;
  /** The branch's tip, "" when there is none. */
  readonly tip: string;
}

/** The codes of what stops a checkout from leaving; the first four are hard, none is bypassed by any caller. */
export type BlockerCode = "uncommitted-changes" | "verify-running" | "base-elsewhere" | "base-missing" | "checkout-in-use" | "unpushed-commits";

export interface Blocker {
  readonly code: BlockerCode;
  readonly text: string;
}

/** A refusal of `jig checkout base`: its failure code and its words. */
export interface Refusal {
  /** `unpushed-commits` is only ever the automatic switch's, never a refusal of the command. */
  readonly code: "not-finished" | "checkout-moved" | Exclude<BlockerCode, "unpushed-commits">;
  readonly message: string;
}

const CLOSED: readonly string[] = ["consolidated", "abandoned", "archived"];

async function gitLine(ctx: JigCtx, args: readonly string[]): Promise<string> {
  const r = await git(ctx, ctx.root, args);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** The pull requests of the cache from `branch` into `bases`, merged, whose head commit holds `tip`. */
async function mergedInForge(ctx: JigCtx, branch: string, tip: string, bases: readonly string[]): Promise<boolean> {
  if (tip === "") return false;
  const cache = await readForgeCache(ctx);
  for (const b of new Set(bases)) {
    const e = cacheEntry(cache, branch, b);
    if (e.state === "merged" && e.commit !== "" && (await isAncestor(ctx, tip, e.commit))) return true;
  }
  return false;
}

/** The merged head commits the cache knows for `branch` into `bases`, that exist here. */
async function mergedHeads(ctx: JigCtx, branch: string, bases: readonly string[]): Promise<string[]> {
  const cache = await readForgeCache(ctx);
  const out: string[] = [];
  for (const b of new Set(bases)) {
    const e = cacheEntry(cache, branch, b);
    if (e.state === "merged" && e.commit !== "") out.push(e.commit);
  }
  return out;
}

/** Whether the branch HEAD names is a finished task's, and why not when it is not. */
export async function finishedBranch(ctx: JigCtx): Promise<Leave> {
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const branch = await gitLine(ctx, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const tip = branch === "" ? "" : await gitLine(ctx, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const no = (why: string, task?: string): Leave => ({ branch, base, task, finished: undefined, why, tip });
  if (branch === "") return no("HEAD is detached");
  if (branch === base) return no(`${branch} is the base branch`);
  if (branch.startsWith("epic/") || branch.startsWith("spec/")) return no(`${branch} is an epic or spec branch, which only a person retires`);
  if (!branchDeletable(ctx, branch, () => recordedBranches(ctx))) return no(`${branch} is not a branch Jig made`);
  // The tasks of this workspace that name the branch: a live one decides, else the first closed one.
  let live: string | undefined;
  let closed: string | undefined;
  for (const id of taskIdsWithState(ctx)) {
    if (!validTaskId(id) || readStateValue(ctx, id, "branch") !== branch) continue;
    const status = readStateValue(ctx, id, "status") ?? "";
    if (CLOSED.includes(status)) closed ??= id;
    else live ??= id;
  }
  if (live !== undefined) {
    if (await mergedInForge(ctx, branch, tip, [taskBase(ctx, live), base])) return { branch, base, task: live, finished: "merged", why: "", tip };
    return no(`task ${live} is still open and its work is not in ${base}`, live);
  }
  if (closed !== undefined) {
    return { branch, base, task: closed, finished: readStateValue(ctx, closed, "status") as Finished, why: "", tip };
  }
  if (await mergedInForge(ctx, branch, tip, [base])) return { branch, base, task: undefined, finished: "merged", why: "", tip };
  const ref = await baseRef(ctx, base);
  if (ref !== "" && (await branchInBase(ctx, tip, ref))) return { branch, base, task: undefined, finished: "merged", why: "", tip };
  return no(`the work of ${branch} is not in ${base}`);
}

/** `_upgrade_verify_here`: a `jig verify` running in this very checkout. */
export function verifyHere(ctx: JigCtx): boolean {
  const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
  if (ttl <= 0) return false;
  const holder = busyHolder(`${cloneRoot(ctx.root)}/.ai/runtime/verify`, ttl);
  if (holder === undefined) return false;
  const checkout = holder.slice(holder.indexOf(" ") + 1);
  return (physicalDir(checkout) ?? checkout) === (physicalDir(ctx.root) ?? ctx.root);
}

/** The path of the worktree that has `branch` checked out, "" when none does. */
async function worktreeOf(ctx: JigCtx, branch: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return "";
  let path = "";
  for (const line of textLines(text(r.stdout))) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return "";
}

/** The live working records of other work in this checkout, for the automatic leave: `<name> <command> <age>` each. */
async function liveRecords(ctx: JigCtx, head: string, task: string | undefined): Promise<Array<{ name: string; command: string; age: number }>> {
  const working = `${runtimeDir(ctx)}/working`;
  if (!isDirectory(working)) return [];
  const ttl = busySeconds(ctx);
  const self = checkoutSession(ctx);
  const now = Math.floor(Date.now() / 1000); // real clock: against a file mtime
  const l = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  const listed = new Set(l.code === 0 ? textLines(text(l.stdout)) : []);
  const out: Array<{ name: string; command: string; age: number }> = [];
  for (const name of (readDir(working) ?? []).sort(byteCompare)) {
    const f = `${working}/${name}`;
    const mtime = mtimeSeconds(f);
    if (mtime === undefined || !isRegularFile(f)) continue;
    // This session's own record, and the finished task's own (the recorder names a record after the task on HEAD), are
    // not other work: whose a record is decides, never the command it ran.
    if (self !== "" && name === self) continue;
    if (task !== undefined && name === task) continue;
    const age = now < mtime ? 0 : now - mtime;
    if (age > ttl || recordValue(f, "ended") !== undefined) continue;
    const command = recordValue(f, "command") ?? "jig";
    const state = stateFile(ctx, name);
    if (validTaskId(name) && isRegularFile(state)) {
      if (CLOSED.includes(recordValue(state, "status") ?? "")) continue;
      const b = recordValue(state, "branch") ?? "";
      if (b !== "" && b !== head && listed.has(`branch refs/heads/${b}`)) continue;
    }
    out.push({ name, command, age });
  }
  return out;
}

/**
 * Everything that stops this checkout from leaving the finished branch, in the order of the contract. `command` is what
 * `jig checkout base` asks (the hard four, then the checkout's occupants); `auto` is what an unattended switch asks
 * (the hard four, then the work going on here and the commits nothing else holds).
 */
export async function leaveBlockers(ctx: JigCtx, f: Leave, mode: "command" | "auto"): Promise<Blocker[]> {
  const out: Blocker[] = [];
  const status = await git(ctx, ctx.root, ["status", "--porcelain"]);
  if (status.code !== 0 || text(status.stdout) !== "") out.push({ code: "uncommitted-changes", text: "this checkout has uncommitted changes" });
  if (verifyHere(ctx)) out.push({ code: "verify-running", text: "`jig verify` is running in this checkout" });
  const elsewhere = await worktreeOf(ctx, f.base);
  if (elsewhere !== "") out.push({ code: "base-elsewhere", text: `${f.base} is checked out in another worktree (${elsewhere})` });
  else if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${f.base}`])).code !== 0) {
    out.push({ code: "base-missing", text: `there is no local branch ${f.base} to go back to` });
  }
  if (mode === "command") {
    for (const o of await checkoutOccupants(ctx, f.task ?? "", new Set())) {
      out.push({ code: "checkout-in-use", text: `task ${o.name} ran \`jig ${o.command}\` ${checkoutAgo(o.age)} ago in this checkout` });
    }
    return out;
  }
  for (const r of await liveRecords(ctx, f.branch, f.task)) {
    out.push({ code: "checkout-in-use", text: `${r.name} ran \`jig ${r.command}\` ${checkoutAgo(r.age)} ago in this checkout` });
  }
  if (!(await landed(ctx, f))) {
    out.push({ code: "unpushed-commits", text: `${f.branch} has commits that are in neither ${f.base}, origin nor a merged pull request` });
  }
  return out;
}

/** The tip is held by the base, origin's base or branch, or the head of a merged pull request, or the base holds its work. */
async function landed(ctx: JigCtx, f: Leave): Promise<boolean> {
  if (f.tip === "") return true;
  const refs = [`refs/heads/${f.base}`, `refs/remotes/origin/${f.base}`, `refs/remotes/origin/${f.branch}`];
  for (const r of refs) {
    if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", r])).code === 0 && (await isAncestor(ctx, f.tip, r))) return true;
  }
  const bases = [f.base, ...(f.task !== undefined ? [taskBase(ctx, f.task)] : [])];
  for (const c of await mergedHeads(ctx, f.branch, bases)) if (await isAncestor(ctx, f.tip, c)) return true;
  const ref = await baseRef(ctx, f.base);
  return ref !== "" && (await branchInBase(ctx, f.tip, ref));
}

/** The words of `checkout-moved`, which the task actions table says too when the task's branch is not the checkout's. */
export function movedWords(leave: Leave, from: string): string {
  return `this checkout is on ${leave.branch === "" ? "no branch" : leave.branch}, not ${from}`;
}

/**
 * What `jig checkout base` refuses, from the checkout it runs in: the branch is not finished, it is not the one named by
 * `from` (the person acted on a stale card), or a hard blocker or an occupant stands in the way. undefined when it goes.
 */
export async function leaveRefusal(ctx: JigCtx, from?: string): Promise<{ refusal: Refusal | undefined; leave: Leave }> {
  const leave = await finishedBranch(ctx);
  const word = (code: Refusal["code"], message: string): { refusal: Refusal; leave: Leave } => ({ refusal: { code, message: `checkout base: ${message}` }, leave });
  if (from !== undefined && leave.branch !== from) {
    return word("checkout-moved", movedWords(leave, from));
  }
  if (leave.finished === undefined) return word("not-finished", leave.why);
  const first = (await leaveBlockers(ctx, leave, "command"))[0];
  if (first !== undefined) return word(first.code as Refusal["code"], first.text);
  return { refusal: undefined, leave };
}

/** What a switch to the base did. */
export type Switch = { ok: true; moved: boolean; ffFailed: boolean } | { ok: false; error: string; headMoved?: boolean };

/**
 * Put this checkout on `base`, then bring it up to the origin's copy the last fetch brought, never over changes and
 * without autostash. `between` runs after the switch and before the fast-forward (a ship fetches there). A fast-forward
 * that cannot be made is `ffFailed`, not a failure: the checkout is on the base all the same.
 */
export async function switchToBase(ctx: JigCtx, base: string, between?: () => Promise<void>, from?: string): Promise<Switch> {
  // HEAD read again right before git is asked: another session may have moved it since the guards looked.
  if (from !== undefined) {
    const head = await gitLine(ctx, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (head !== from) return { ok: false, error: `this checkout is on ${head === "" ? "no branch" : head}, not ${from}, any more`, headMoved: true };
  }
  const sw = await git(ctx, ctx.root, ["switch", "--quiet", base]);
  if (sw.code !== 0) return { ok: false, error: text(sw.stderr).trim() };
  if (between !== undefined) await between();
  const before = await gitLine(ctx, ["rev-parse", "--verify", "--quiet", `refs/heads/${base}`]);
  let ffFailed = false;
  const remote = `refs/remotes/origin/${base}`;
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", remote])).code === 0) {
    ffFailed = (await git(ctx, ctx.root, ["-c", "merge.autoStash=false", "merge", "--ff-only", "-q", remote])).code !== 0;
  }
  const after = await gitLine(ctx, ["rev-parse", "--verify", "--quiet", `refs/heads/${base}`]);
  return { ok: true, moved: before !== after, ffFailed };
}

/** Leave the finished branch for the base, and raise the clone's revision. The caller has asked `leaveRefusal`. */
export async function leaveForBase(ctx: JigCtx, f: Leave): Promise<Switch & { head?: string }> {
  const r = await switchToBase(ctx, f.base, undefined, f.branch);
  if (!r.ok) return r;
  recordChanged(ctx, () => undefined);
  return { ...r, head: await gitLine(ctx, ["rev-parse", "--verify", "--quiet", "HEAD"]) };
}
