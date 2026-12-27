// Which tasks wait at the staging branch (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status),
// as the current-task lookup (a parked `ready` task is no candidate) and `jig task list` (the reason and the landing hint)
// need it. Ported from scripts/lib/task.sh
// (`_task_parked_read`), common.sh (`jig_parked_states`, `jig_staging_states`, `_jig_staging_walk`) and config.sh
// (`jig_staging_in_use`, `jig_git_flow_problems`). Derived on every call from git and the forge cache, written nowhere.
// Not ported, because no ported reader asks: the
// walk's `own` and `carry` lines.

import type { JigCtx } from "../context.ts";
import { git, runFact, text } from "../exec.ts";
import { outputLines } from "../os/lines.ts";
import { cfg } from "../storage/config.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskBase } from "../task/current.ts";
import { commitsOf, coverage, History, lineOf } from "./content.ts";
import type { Commit, Line } from "./content.ts";
import { cacheEntry, cacheEntryUrl, readForgeCache } from "./forgecache.ts";

/** `jig_staging_in_use`: the staging branch's name when the flow is `staging` and nothing in its settings is wrong; else undefined. */
export async function stagingInUse(ctx: JigCtx): Promise<string | undefined> {
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return undefined;
  // jig_git_flow_problems: any fault means the staging flow is not in use
  const branch = cfg(ctx, ctx.keys, "git.staging_branch", "");
  if (branch === "") return undefined;
  if ((await git(ctx, ctx.root, ["check-ref-format", "--branch", branch])).code !== 0) return undefined;
  if (branch.startsWith("refs/") || branch.startsWith("origin/")) return undefined;
  if (branch === cfg(ctx, ctx.keys, "git.base_branch", "main")) return undefined;
  if (!["pr", "external"].includes(cfg(ctx, ctx.keys, "git.staging_land", "pr"))) return undefined;
  if (!["ask", "require", "none"].includes(cfg(ctx, ctx.keys, "git.staging_review", "ask"))) return undefined;
  if (!["human", "auto"].includes(cfg(ctx, ctx.keys, "git.promote_merge", "human"))) return undefined;
  return branch;
}

export interface Row {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  /** The tip to judge instead of the branch's (the walk's fourth field), when given. */
  readonly tip?: string;
}

async function refSha(ctx: JigCtx, args: readonly string[]): Promise<string[]> {
  const r = await git(ctx, ctx.root, args);
  return r.code === 0 ? outputLines(r.stdout).filter((l) => l !== "") : [];
}

/**
 * `jig_staging_states`, with `_jig_staging_walk`'s `state` lines: the ids of the rows whose own work reached origin's
 * staging branch, with `on` (every own commit not on staging is a merge of the base) or `behind`.
 * A task's own commits are those its branch reaches and its base does not; a merge whose every parent but the first is in
 * the base or on staging brings those in and is not the task's own work.
 */
export async function stagingStates(ctx: JigCtx, staging: string, rows: readonly Row[]): Promise<Map<string, "on" | "behind">> {
  if (rows.length === 0) return new Map();
  const stipLines = await refSha(ctx, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${staging}^{commit}`]);
  const stip = stipLines[0];
  if (stip === undefined || stip === "") return new Map();
  return (await stagingWalk(ctx, stip, rows)).states;
}

/**
 * What `_jig_staging_walk` answers: the `state` lines, the `reach` lines (the commits of staging each task's walk stopped
 * at) and the `own` lines (each task's own commits the staging commit does not have, in the walk's order).
 */
export interface Walk {
  readonly states: Map<string, "on" | "behind">;
  readonly reach: Map<string, string[]>;
  readonly own: Map<string, string[]>;
  /** Each task's own commits whose work staging has by content (a squash or a rebase), counted as on staging. */
  readonly covered: Map<string, Set<string>>;
  /** The commits of staging that stand for some task's work by content, of every task. */
  readonly held: Set<string>;
  /** The tasks some of whose own commits staging has by ancestry. */
  readonly merged: Set<string>;
}

/** How many of the base commits staging took in a squash is looked for from, the latest ones. */
const FROMS = 8;

/**
 * `_jig_staging_walk <staging-sha> <rows>`: `jig_staging_states`' walk, judged against the commit <stip>, with the
 * commits of it where each task's own work was found (what `jig_staging_drift` dates) and the task's own commits it lacks
 * (what `jig task promote` lists). The `carry` lines are not ported: no ported reader asks.
 * A task found by ancestry has no commits looked for by content, unless <allHeld>: then `held` is whole, at that cost. With <strict> a
 * conflict resolved in a merge of the base is work that `covered` has to find too.
 */
export async function stagingWalk(ctx: JigCtx, stip: string, rows: readonly Row[], allHeld = false, strict = false): Promise<Walk> {
  // The same walk is asked for several times in one `status` (the parked tasks, the view, the drift); it reads refs and commits
  // only, so the run works it out once while nothing moved, and each caller gets a copy of its own to change. Of a row the walk
  // reads its id, branch, base and tip, and nothing else a caller's row carries is part of the question.
  const asked = rows.map((r) => [r.id, r.branch, r.base, r.tip ?? ""]);
  const key = JSON.stringify(["stagingWalk", ctx.root, stip, asked, allHeld, strict]);
  return structuredClone(await runFact(ctx.exec, key, () => walkStaging(ctx, stip, rows, allHeld, strict)));
}

async function walkStaging(ctx: JigCtx, stip: string, rows: readonly Row[], allHeld: boolean, strict: boolean): Promise<Walk> {
  const out = new Map<string, "on" | "behind">();
  const reachOf = new Map<string, string[]>();
  const ownOf = new Map<string, string[]>();
  const coveredOf = new Map<string, Set<string>>();
  const held = new Set<string>();
  const merged = new Set<string>();
  const walk = (): Walk => ({ states: out, reach: reachOf, own: ownOf, covered: coveredOf, held, merged });
  if (stip === "" || rows.length === 0) return walk();

  // each row's tip and base from one listing of the refs
  const refs = new Map<string, string>();
  for (const l of await refSha(ctx, ["for-each-ref", "--format=%(refname)\t%(objectname)", "refs/heads", "refs/remotes/origin"])) {
    const [name, sha] = l.split("\t");
    if (name !== undefined && sha !== undefined) refs.set(name, sha);
  }
  const tipOf = (n: string): string => refs.get(`refs/heads/${n}`) ?? refs.get(`refs/remotes/origin/${n}`) ?? "";
  const baseOf = (n: string): string => refs.get(`refs/remotes/origin/${n}`) ?? refs.get(`refs/heads/${n}`) ?? "";
  const tasks: { id: string; tip: string; base: string; baseSha: string }[] = [];
  for (const r of rows) {
    if (r.id === "" || r.branch === "" || r.base === "") continue;
    const tip = r.tip !== undefined && r.tip !== "" ? r.tip : tipOf(r.branch);
    const baseSha = baseOf(r.base);
    if (tip !== "" && baseSha !== "") tasks.push({ id: r.id, tip, base: r.base, baseSha });
  }
  const bases = [...new Map(tasks.map((t) => [`${t.base}:${t.baseSha}`, t] as const)).values()];

  // per base: the commits the tips reach and the base does not (with parents), and staging's commits the base lacks
  const own = new Set<string>();
  const parents = new Map<string, string[]>();
  const on = new Set<string>();
  const graphs = new Map<string, Map<string, string[]>>();
  const history = new Map<string, Commit[]>();
  const stagingLines = new Map<string, Line>();
  const times = new Map<string, number>();
  for (const b of bases) {
    const tips = tasks.filter((t) => t.base === b.base).map((t) => t.tip);
    const graph = new Map<string, string[]>();
    graphs.set(b.base, graph);
    for (const l of await commitsOf(ctx, tips, b.baseSha)) {
      const [time, c, ...ps] = l.split(" ");
      times.set(c as string, Number(time));
      own.add(`${b.base}\u0000${c as string}`);
      parents.set(`${b.base}\u0000${c as string}`, ps);
      graph.set(c as string, ps);
    }
    const commits: Commit[] = [];
    const stagingGraph = new Map<string, string[]>();
    for (const l of await commitsOf(ctx, [stip], b.baseSha)) {
      const [time, c, ...ps] = l.split(" ");
      times.set(c as string, Number(time));
      stagingGraph.set(c as string, ps);
      on.add(`${b.base}\u0000${c as string}`);
      commits.push({ sha: c as string, parent: ps[0] ?? "" });
    }
    history.set(b.base, commits);
    stagingLines.set(b.base, lineOf(stagingGraph, stip));
  }

  /** One task's walk; a commit is on staging when it is a commit of it or `covered` says its work is there. */
  const walkTask = (t: { id: string; tip: string; base: string }, covered: ReadonlySet<string>, matched: readonly string[]): void => {
    const b = t.base;
    const isOn = (c: string): boolean => on.has(`${b}\u0000${c}`) || covered.has(c);
    const seen = new Set<string>();
    const stack = [t.tip];
    let reached = false;
    let behind = false;
    reachOf.delete(t.id);
    ownOf.delete(t.id);
    while (stack.length > 0) {
      const c = stack.pop() as string;
      if (seen.has(c)) continue;
      seen.add(c);
      const key = `${b}\u0000${c}`;
      if (isOn(c)) {
        reached = true;
        const r = reachOf.get(t.id) ?? [];
        // Where the work was found by content, the commits of staging that stand for it are what staging dates.
        for (const m of on.has(key) ? [c] : matched) if (!r.includes(m)) r.push(m);
        reachOf.set(t.id, r);
        continue;
      }
      const ps = parents.get(key) ?? [];
      // Own work unless it is a merge that only brings the base or the staging branch in.
      let mine = ps.length <= 1;
      for (let j = 1; j < ps.length; j++) {
        const p = ps[j] as string;
        if (own.has(`${b}\u0000${p}`) && !isOn(p)) mine = true;
      }
      if (mine) {
        behind = true;
        const o = ownOf.get(t.id) ?? [];
        o.push(c);
        ownOf.set(t.id, o);
      }
      for (let j = 0; j < ps.length; j++) {
        const p = ps[j] as string;
        const pk = `${b}\u0000${p}`;
        if (!own.has(pk) || seen.has(p)) continue;
        if (j > 0 && isOn(p)) continue;
        stack.push(p);
      }
    }
    if (reached) out.set(t.id, behind ? "behind" : "on");
    else out.delete(t.id);
  };

  const none = new Set<string>();
  const pending: typeof tasks = [];
  for (const t of tasks) {
    if (!own.has(`${t.base}\u0000${t.tip}`)) continue; // a tip the base already has: no work of its own
    walkTask(t, none, []);
    if (out.has(t.id)) merged.add(t.id);
    if (allHeld || out.get(t.id) !== "on") pending.push(t);
  }

  // What ancestry did not settle is looked for by content: a squash or a rebase merge into staging made new commits.
  for (const b of bases) {
    const mine = pending.filter((t) => t.base === b.base);
    const commits = history.get(b.base) as Commit[];
    if (mine.length === 0 || commits.length === 0) continue;
    const graph = graphs.get(b.base) as Map<string, string[]>;
    const at = (c: string): number => times.get(c) ?? 0;
    const sline = stagingLines.get(b.base) as Line;
    const lines = mine.map((t) => {
      const line = lineOf(graph, t.tip);
      // What staging had of the base when it could take the task: a squash brings the task's base from there on.
      const froms = sline.points.filter((_, i) => i + 1 === sline.xs.length || at(sline.xs[i + 1] as string) >= at(line.xs[0] as string));
      return { line, start: allHeld ? 0 : line.xs.filter((x) => on.has(`${b.base}\u0000${x}`)).length, froms: [...new Set([sline.first, ...froms])].slice(-FROMS) };
    });
    // A commit of staging older than the work cannot hold it: the same change made again after a revert is untested.
    const covers = await coverage(new History(ctx, commits, (sha, to) => at(sha) >= at(to)), lines, graph, strict);
    mine.forEach((t, i) => {
      const c = covers[i] as { matched: Set<string>; covered: Set<string> };
      for (const m of c.matched) held.add(m);
      if (c.covered.size === 0 || out.get(t.id) === "on") return;
      coveredOf.set(t.id, c.covered);
      walkTask(t, c.covered, [...c.matched]);
    });
  }
  return walk();
}

interface ParkedRow extends Row {
  readonly pr: string;
  readonly promote: string;
  readonly resumed: string;
}

/**
 * `jig_parked_states`: the ids that wait at the staging branch. A pull request from the branch into its base that is open
 * or merged ends parking; its own work on the staging branch is parked; so is an open pull request into the staging branch
 * (the one `pr_url` names when it goes there and, when the project lands by pull request, is not in the cache yet; else the
 * newest the cache has). A task a person took back for a fix (`park_resumed_at`) is never parked.
 */
async function parkedStates(
  ctx: JigCtx,
  staging: string,
  land: string,
  rows: readonly ParkedRow[],
  cache: readonly string[],
): Promise<Map<string, "signal" | "review">> {
  const states = await stagingStates(ctx, staging, rows);
  // cache lines: <head> <base> <state> <ci> <fetched_at> <commit> <url> ..., newest first
  const first = new Map<string, string>();
  const byUrl = new Map<string, string>();
  const urlBase = new Map<string, string>();
  for (const line of cache) {
    const f = line.split("\t");
    const key = `${f[0] ?? ""}\u0000${f[1] ?? ""}`;
    if (!first.has(key)) first.set(key, f[2] ?? "");
    const url = f[6] ?? "";
    if (url !== "" && url !== "-" && !byUrl.has(url)) {
      byUrl.set(url, f[2] ?? "");
      urlBase.set(url, f[1] ?? "");
    }
  }
  const parked = new Map<string, "signal" | "review">();
  for (const r of rows) {
    if (r.resumed !== "" && r.resumed !== "-") continue;
    let s = first.get(`${r.branch}\u0000${r.base}`) ?? "";
    if (s === "open" || s === "merged") continue;
    const p = r.promote;
    if (p !== "" && p !== "-") {
      const st = byUrl.get(p);
      if (st === undefined) continue;
      if (st === "open" || st === "merged") continue;
    }
    if (states.get(r.id) === "on") {
      parked.set(r.id, "signal");
      continue;
    }
    const u = r.pr;
    s = "";
    if (u !== "" && u !== "-" && (!byUrl.has(u) || urlBase.get(u) === staging)) {
      if (byUrl.has(u)) s = byUrl.get(u) as string;
      else if (land === "pr") s = "open";
    } else {
      s = first.get(`${r.branch}\u0000${staging}`) ?? "";
    }
    if (s === "open") parked.set(r.id, "review");
  }
  return parked;
}

/**
 * `_task_parked_read`'s rows: of the `ready` tasks `ids`, those parked at the staging branch, with the reason
 * `jig_parked_states` gives. Nothing off a sound staging flow. A task of an epic (its base is not the default base)
 * ships into its epic, never into staging. With <fixDone> a task taken back for a fix is judged as if the fix were over.
 */
async function parkedReasons(ctx: JigCtx, ids: readonly string[], fixDone = false): Promise<{ staging: string; land: string; cache: string[]; reasons: Map<string, "signal" | "review"> } | undefined> {
  if (ids.length === 0 || cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return undefined;
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return undefined;
  const defaultBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const rows: ParkedRow[] = [];
  for (const id of ids) {
    if (readStateValue(ctx, id, "status") !== "ready") continue;
    const branch = readStateValue(ctx, id, "branch") ?? "";
    if (branch === "") continue;
    const base = taskBase(ctx, id);
    if (base !== defaultBase) continue;
    const dash = (k: string): string => {
      const v = readStateValue(ctx, id, k) ?? "";
      return v === "" ? "-" : v;
    };
    rows.push({ id, branch, base, pr: dash("pr_url"), promote: dash("promote_url"), resumed: fixDone ? "-" : dash("park_resumed_at") });
  }
  if (rows.length === 0) return undefined;
  const land = cfg(ctx, ctx.keys, "git.staging_land", "pr");
  const cache = await readForgeCache(ctx);
  return { staging, land, cache, reasons: await parkedStates(ctx, staging, land, rows, cache) };
}

/** `_task_parked_read` as the current-task lookup asks it: of the `ready` candidates `ids`, those parked. */
export async function parkedIds(ctx: JigCtx, ids: readonly string[]): Promise<Set<string>> {
  const r = await parkedReasons(ctx, ids);
  return new Set(r === undefined ? [] : r.reasons.keys());
}

/** Why a `ready` task taken back for a fix would be parked if the fix were over, or undefined: what `jig task park` asks. */
export async function parkedOnceDone(ctx: JigCtx, id: string): Promise<"signal" | "review" | undefined> {
  return (await parkedReasons(ctx, [id], true))?.reasons.get(id);
}

export interface Parked {
  readonly reason: "signal" | "review";
  /** `landing` when the person may land it now, else `-`. */
  readonly hint: "landing" | "-";
  /** The review of a `review` task's own pull request as the forge cache holds it, `-` when it does not say (`_TASK_PARKED_REVIEW`). */
  readonly review: string;
  /** The reviewers that review still waits for, comma-separated, `-` for none or unknown. */
  readonly waiting: string;
}

/**
 * `_task_parked_read` with what it lays over `jig_parked_states`: the tasks of `ids` parked at the staging branch, with
 * their reason and whether the person may land them now (`landing`): the reason is `review`, the flow lands by pull
 * request, this person's staging git level is below `merge`, and the review is over (approved in the forge cache, or the
 * project asks for none).
 */
export async function parkedRead(ctx: JigCtx, ids: readonly string[]): Promise<Map<string, Parked>> {
  const out = new Map<string, Parked>();
  const r = await parkedReasons(ctx, ids);
  if (r === undefined) return out;
  const own = cfg(ctx, ctx.keys, "agent.git_staging", "");
  const level = own !== "" ? own : cfg(ctx, ctx.keys, "agent.git", "none");
  const sreview = cfg(ctx, ctx.keys, "git.staging_review", "ask");
  for (const id of ids) {
    const reason = r.reasons.get(id);
    if (reason === undefined) continue;
    let review = "-";
    let waiting = "-";
    if (reason === "review") {
      // The review of this task's own pull request, from the cache alone: the one `pr_url` names when it goes into the
      // staging branch, else the newest from its branch into the staging branch.
      let e = cacheEntryUrl(r.cache, readStateValue(ctx, id, "pr_url") ?? "");
      if (e.base !== r.staging || e.head === "") e = cacheEntry(r.cache, readStateValue(ctx, id, "branch") ?? "", r.staging);
      review = e.review === "" ? "-" : e.review;
      waiting = e.waiting === "" ? "-" : e.waiting;
    }
    const landing = reason === "review" && r.land === "pr" && level !== "merge" && (review === "approved" || sreview === "none");
    out.set(id, { reason, hint: landing ? "landing" : "-", review, waiting });
  }
  return out;
}
