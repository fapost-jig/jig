// The close of a task, `jig task set <id> status consolidated [--revision <n>]`: what refuses it and the one state it
// writes. Ported from scripts/lib/task.sh: `_task_close_adopt_v`, `_task_close_adopt_say`, `_task_close_refusal` and
// `_task_close_staging_refusal`, in the command's mode (the forge asked now) and in the actions table's (the forge cache's
// word and what the listing read, never the forge), and `_task_close_build`.
//
// A merge alone never closes a task (AGENTS.md), and closing a task never stands in for a merge: once a pull request was
// opened, only `merged`, asked of the forge now, lets the close through. A closed unmerged `pr_url` is first replaced by a
// pull request from the same branch merged into the base (or the staging branch) after it was opened. On the staging flow
// the close waits for the task's work to be in the base.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { collect } from "../context/findings.ts";
import type { Forge } from "../forge/forge.ts";
import { baseRef } from "../git/read.ts";
import { branchInBase } from "../housekeeping/remote.ts";
import { briefOf, isSweep, listedFindings } from "../housekeeping/sweep.ts";
import { cfg } from "../storage/config.ts";
import { cacheEntryUrl, readForgeCache } from "../staging/forgecache.ts";
import { stagingInUse, stagingStates } from "../staging/parked.ts";
import { taskBase } from "./current.ts";
import { stateGet } from "./read.ts";
import { readTabFields } from "./show.ts";
import type { Listing } from "./listing.ts";
import { isBareTriage } from "./signoff.ts";
import { queuePruneAfter, stateSet, stateText, stateWithout } from "./write.ts";
import type { Say } from "./write.ts";

/** The pull request a close records in place of the closed one it found recorded. */
export interface Adoption {
  readonly url: string;
  readonly into: string;
  readonly from: string;
}

/**
 * `_task_close_adopt_v`: decide, writing nothing, whether another pull request stands in for `pr_url` — it is `closed`
 * unmerged, and another from the task's branch was merged into the base (or the staging branch) after it was opened.
 * Anything else — not closed, unknown, a forge that does not answer, no such pull request, a time missing — adopts nothing.
 */
export async function closeAdopt(ctx: JigCtx, forge: Forge, id: string): Promise<Adoption | undefined> {
  const pr = stateGet(ctx, id, "pr_url");
  const branch = stateGet(ctx, id, "branch");
  if (pr === "" || branch === "") return undefined;
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    return undefined;
  }
  if (kind !== "github" && kind !== "gitlab") return undefined;
  if ((await forge.prStateWhy(pr)).state !== "closed") return undefined;
  if (kind === "github" && !(await forge.ghResolve())) return undefined;
  const rows = await forge.branchPrRows(branch, "merged");
  if (rows === undefined) return undefined;
  const created = await forge.prCreated(pr);
  if (created === "") return undefined;
  const base = taskBase(ctx, id);
  let staging = "";
  if (cfg(ctx, ctx.keys, "git.flow", "direct") === "staging") staging = (await stagingInUse(ctx)) ?? "";
  for (const row of rows) {
    const [target = "", url = "", mergedAt = ""] = readTabFields(row, 3);
    if (target === "" || url === "" || mergedAt === "") continue;
    if (target !== base && (staging === "" || target !== staging)) continue;
    // Merged after the recorded one was opened: one merged before it is an earlier shipment of the branch.
    if (!(mergedAt.slice(0, 19) > created.slice(0, 19))) continue;
    if (url === pr) return undefined;
    return { url, into: target, from: pr };
  }
  return undefined;
}

/** `_task_close_adopt_say`: the line that says what the close recorded in place of the closed pull request. */
export function adoptSay(id: string, a: Adoption): string {
  return `task set: ${id}: ${a.from} was closed unmerged; ${a.url} from the same branch, merged into ${a.into}, is recorded in its place\n`;
}

/** `_task_close_refusal <id> forge`: why the close refuses this task, or "". */
export async function closeRefusal(ctx: JigCtx, forge: Forge, id: string, adopt: Adoption | undefined): Promise<string> {
  // A bare triage task's close records its knowledge decision too.
  if (stateGet(ctx, id, "knowledge_consolidated") !== "true" && !isBareTriage(ctx, id)) {
    return `task set: status consolidated requires knowledge_consolidated true; record the knowledge decision first: jig task set ${id} knowledge_consolidated true`;
  }
  const pr = adopt !== undefined ? adopt.url : stateGet(ctx, id, "pr_url");
  if (pr !== "") {
    const { state: st, why } = await forge.prStateWhy(pr);
    const state = st === "" ? "unknown" : st;
    if (state === "unknown" && why !== "") {
      return `task set: status consolidated requires its pull request to be merged: ${pr} is unknown, the forge could not be asked (${why}); it may already be merged: run this same command again once the forge answers, and merge it first if it is not`;
    }
    if (state !== "merged") return `task set: status consolidated requires its pull request to be merged: ${pr} is ${state}; merge it, then run this again`;
  }
  // A task already closed closes again, even one an older Jig closed before its work reached the base.
  if (stateGet(ctx, id, "status") === "consolidated") return "";
  return stagingRefusal(ctx, forge, id, adopt);
}

/** The state column of the forge cache's first line from <head> into <base> (`forgecache_entry`). */
function cacheState(cache: readonly string[], head: string, base: string): string {
  if (head === "" || base === "") return "";
  for (const line of cache) {
    if (line.startsWith(`${head}\t${base}\t`)) return readTabFields(line, 4)[2] ?? "";
  }
  return "";
}

/**
 * `_task_close_staging_refusal <id> forge`: on the staging flow, nothing when the task's work is in the base, else why its
 * close waits. It applies to a task of the project's base, with a branch, that has a pull request, whose own work reached
 * the staging branch, or whose branch on origin holds work the base lacks.
 */
async function stagingRefusal(ctx: JigCtx, forge: Forge, id: string, adopt: Adoption | undefined): Promise<string> {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "") return "";
  const base = taskBase(ctx, id);
  if (base !== cfg(ctx, ctx.keys, "git.base_branch", "main")) return "";
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return "";
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return "";
  const pr = stateGet(ctx, id, "pr_url");
  // A pull request `task ship` recorded as going into the base itself is the landing, found merged already.
  const into = adopt !== undefined && adopt.into !== "" ? adopt.into : stateGet(ctx, id, "pr_into");
  if (pr !== "" && into !== "" && into !== staging) return "";
  const st = (await stagingStates(ctx, staging, [{ id, branch, base }])).get(id) ?? "";
  // Or pushed with work of its own the base lacks, waiting for its landing.
  let pushed = false;
  let ref = "";
  if (pr === "" && st === "") {
    ref = await baseRef(ctx, base);
    if (ref === "") return "";
    const r = await git(ctx, ctx.root, ["rev-list", "-n", "1", `${ref}..refs/remotes/origin/${branch}`, "--"]);
    if (text(r.stdout).replace(/\n+$/, "") === "") return "";
    pushed = true;
  }
  if (cacheState(await readForgeCache(ctx), branch, base) === "merged") return "";
  const promote = stateGet(ctx, id, "promote_url");
  let pstate = "";
  let pwhy = "";
  if (promote !== "") {
    ({ state: pstate, why: pwhy } = await forge.prStateWhy(promote));
    if (pstate === "merged") return "";
  }
  // Git last, every way housekeeping's ancestry tier asks: a merge, a squash, a rebase.
  let tip = `refs/heads/${branch}`;
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${tip}^{commit}`])).code !== 0) tip = `refs/remotes/origin/${branch}`;
  if (ref === "") ref = await baseRef(ctx, base);
  if (ref !== "" && (await branchInBase(ctx, tip, ref))) return "";
  let msg = "prepare for prod, then close it once the promotion merged";
  if (promote !== "") {
    if (pstate === "open" || pstate === "closed") msg = `its promotion ${promote} is ${pstate}; close it once the promotion merged`;
    else if (pstate === "unknown" && pwhy !== "") {
      msg = `whether its promotion ${promote} merged is unknown, the forge could not be asked (${pwhy}); run this same command again once the forge answers`;
    }
  }
  if (pushed && promote === "") return `task set: ${id} is pushed and not in ${base} yet: once it lands on ${staging}, prepare for prod, then close it once the promotion merged`;
  return `task set: ${id} is on ${staging} and not in ${base} yet: ${msg}`;
}

/**
 * `_task_close_refusal <id> <pr-state> <base-state>`, the actions table's mode: <prState> and <baseState> are what the
 * forge cache says of the pull request `pr_url` names and of one from the task's branch into its base (its promotion),
 * `merged` too when housekeeping found the work in the base. A cache behind the forge only withholds; it never offers more.
 */
export function closeRefusalCached(ctx: JigCtx, id: string, prState: string, baseState: string, listing: Listing): string {
  if (stateGet(ctx, id, "knowledge_consolidated") !== "true" && !isBareTriage(ctx, id)) {
    return `task set: status consolidated requires knowledge_consolidated true; record the knowledge decision first: jig task set ${id} knowledge_consolidated true`;
  }
  const pr = stateGet(ctx, id, "pr_url");
  if (pr !== "") {
    const state = prState === "" ? "unknown" : prState;
    if (state !== "merged") return `task set: status consolidated requires its pull request to be merged: ${pr} is ${state}; merge it, then run this again`;
  }
  if (stateGet(ctx, id, "status") === "consolidated") return "";
  return stagingRefusalCached(ctx, id, baseState, listing);
}

/**
 * `_task_close_staging_refusal <id> cache <base-state>` inside a listing: each answer a lookup in what the listing read.
 * Of git it asks only whether the tip is in the base, and only for a task with no own work on the staging branch. A task
 * just filed (no staging read) has no branch, so nothing applies to it.
 */
function stagingRefusalCached(ctx: JigCtx, id: string, baseState: string, listing: Listing): string {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "") return "";
  const base = taskBase(ctx, id);
  if (base !== cfg(ctx, ctx.keys, "git.base_branch", "main")) return "";
  const s = listing.staging;
  if (s === undefined || s.branch === "") return "";
  const staging = s.branch;
  const pr = stateGet(ctx, id, "pr_url");
  const into = stateGet(ctx, id, "pr_into");
  if (pr !== "" && into !== "" && into !== staging) return "";
  const st = s.states.get(id) ?? "";
  let pushed = false;
  if (pr === "" && st === "") {
    if (s.baseRef === "") return "";
    // `rev-list base..origin/<branch>` is not empty exactly when the ref exists and is not an ancestor of the base.
    if (!s.unmerged.has(`refs/remotes/origin/${branch}`)) return "";
    pushed = true;
  }
  if (baseState === "merged") return "";
  const promote = stateGet(ctx, id, "promote_url");
  let pstate = "";
  if (promote !== "") {
    // A promotion the cache has not heard of is not merged as far as the table knows: the reason names it as open.
    pstate = cacheEntryUrl(listing.cache, promote).state;
    if (pstate === "") pstate = "open";
    if (pstate === "merged") return "";
  }
  if (st === "") {
    let tip = `refs/heads/${branch}`;
    if (!s.merged.has(tip) && !s.unmerged.has(tip)) tip = `refs/remotes/origin/${branch}`;
    if (s.baseRef !== "" && s.merged.has(tip)) return "";
  }
  let msg = "prepare for prod, then close it once the promotion merged";
  if (promote !== "" && (pstate === "open" || pstate === "closed")) msg = `its promotion ${promote} is ${pstate}; close it once the promotion merged`;
  if (pushed && promote === "") return `task set: ${id} is pushed and not in ${base} yet: once it lands on ${staging}, prepare for prod, then close it once the promotion merged`;
  return `task set: ${id} is on ${staging} and not in ${base} yet: ${msg}`;
}

/**
 * `_task_close_build`: the state of the closed task built whole — the knowledge decision of a bare triage task, the pull
 * request a close adopted with where it went, and `status: consolidated`; a task that was abandoned loses its
 * abandoned_at, abandoned_reason and moved_to in the same file.
 */
export function closeBuild(ctx: JigCtx, id: string, adopt: Adoption | undefined): string {
  const day = today(ctx.clock);
  let s = stateText(ctx, id);
  if (isBareTriage(ctx, id) && stateGet(ctx, id, "knowledge_consolidated") !== "true") s = stateSet(s, "knowledge_consolidated", "true", day);
  if (adopt !== undefined) {
    s = stateSet(s, "pr_url", adopt.url, day);
    s = stateSet(s, "pr_into", adopt.into, day);
  }
  const wasAbandoned = stateGet(ctx, id, "status") === "abandoned";
  s = stateSet(s, "status", "consolidated", day);
  if (wasAbandoned) s = stateWithout(s, ["abandoned_at", "abandoned_reason", "moved_to"], day);
  return s;
}

/** What every close does once its state is written: the task leaves the queue, and a sweep names what was not recorded. */
export async function closeDone(ctx: JigCtx, id: string, verb: string, err: Say): Promise<void> {
  await queuePruneAfter(ctx, id, verb, err);
  sweepReminder(ctx, id, err);
}

/** The findings a closed sweep lists that are still `deferred`, with the commands that record them. Only says. */
function sweepReminder(ctx: JigCtx, id: string, err: Say): void {
  try {
    const brief = briefOf(ctx, id);
    if (!isSweep(brief)) return;
    const status = new Map(collect(ctx).map((f) => [`${f.task} ${f.id}`, f.status]));
    const left = listedFindings(brief).filter((f) => status.get(`${f.task} ${f.finding}`) === "deferred");
    if (left.length === 0) return;
    const lines = left.map((f) => {
      const set = `jig task finding set ${f.task} ${f.finding}`;
      return `  ${set} closed    or: ${set} dismissed --reason "<why>"\n`;
    });
    err(`findings of this sweep still deferred: ${left.length}\n${lines.join("")}`);
  } catch {
    // A reminder: the close stands without it.
  }
}
