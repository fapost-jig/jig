// The staging drift report (adr-20261112-the-staging-drift-report-is-read-from-git-by-branch-name): what waits on the
// staging branch and should not. Ported from scripts/lib/common.sh (`jig_staging_drift`, `_jig_staging_drift_refs`,
// `jig_staging_drift_lines`) and config.sh (`jig_staging_stale_after`), as `jig status` reads it; `jig staging ack` reads
// the same listing of the task branches. Read from git by branch name and from the forge cache, written nowhere.
//
// The tasks are every branch `git.branch_template` names, here or on origin, and this checkout's own; a branch no
// workspace knows is judged against git.base_branch. Only what the staging branch has and the base does not is counted.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { baseRef } from "../git/refs.ts";
import { textLines } from "../os/lines.ts";
import { cfg } from "../storage/config.ts";
import { epicsCarried, openEpics } from "./epics.ts";
import { ownCommits } from "./own.ts";
import type { Own } from "./own.ts";
import { stagingWalk } from "./parked.ts";

/** One live task of this checkout as the report reads it: `<id> <branch> <base> <promote_url>`. */
export interface DriftRow {
  readonly id: string;
  readonly branch: string;
  /** "" reads as git.base_branch. */
  readonly base: string;
  readonly promote: string;
}

/** A task whose work waits on the staging branch with no promotion, for <days> whole days. */
export interface Unpromoted {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  readonly days: number;
  /** A task of this checkout, rather than one known only by its branch. */
  readonly here: boolean;
}

/** A promotion this checkout opened that the forge cache has open and conflicting with its base. */
export interface Conflicting {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  readonly at: string;
  readonly url: string;
}

/** `jig_staging_drift`'s records, in its order: `invalid`, the `unpromoted`, the `conflicting`, then `unowned`. */
export interface Drift {
  /** git.staging_stale_after as written, when it is not a duration; then no task is named unpromoted. */
  readonly invalid: string | undefined;
  readonly unpromoted: readonly Unpromoted[];
  readonly conflicting: readonly Conflicting[];
  /** The person's own commits no live task branch holds, newest first; undefined when there are none. */
  readonly unowned: { readonly count: number; readonly command: string; readonly commits: readonly Own[] } | undefined;
}

/** The template's prefix and suffix around `{id}`; both "" for a template without one. */
export function templateParts(template: string): { pre: string; suf: string } {
  const at = template.indexOf("{id}");
  return at < 0 ? { pre: "", suf: "" } : { pre: template.slice(0, at), suf: template.slice(at + 4) };
}

/** A task branch the report knows: this checkout's (`here`, with its promote_url) or one the template names. */
interface TaskRef {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  readonly here: boolean;
  readonly promote: string;
}

/**
 * `_jig_staging_drift_refs <rows> <prefix> <suffix> <staging> <base>`: from one listing of the refs, this checkout's tasks
 * first, then a task for each branch the template names that no row has; and the refs of this checkout's branches the
 * template does not name, each excluded by its ref (the caller excludes the template's by glob).
 */
export async function driftRefs(
  ctx: JigCtx,
  rows: readonly DriftRow[],
  pre: string,
  suf: string,
  staging: string,
  base: string,
): Promise<{ tasks: TaskRef[]; excluded: string[] }> {
  const r = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  const listing = r.code === 0 ? textLines(text(r.stdout)) : [];
  const tasks: TaskRef[] = [];
  const own = new Set<string>();
  const seen = new Set<string>();
  for (const q of rows) {
    if (q.id === "" || q.branch === "") continue;
    own.add(q.branch);
    seen.add(q.id);
    tasks.push({ id: q.id, branch: q.branch, base: q.base === "" ? base : q.base, here: true, promote: q.promote });
  }
  const excluded: string[] = [];
  for (const ref of listing) {
    let name: string;
    if (ref.startsWith("refs/heads/")) name = ref.slice(11);
    else if (ref.startsWith("refs/remotes/origin/")) name = ref.slice(20);
    else continue;
    if (name === staging || name === base || name === "HEAD") continue;
    let id = "";
    let tmpl = false;
    if (pre !== "" && name.startsWith(pre) && name.length > pre.length + suf.length && (suf === "" || name.endsWith(suf))) {
      tmpl = true;
      id = name.slice(pre.length, name.length - suf.length);
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(id)) id = "";
    }
    if (!tmpl && own.has(name)) excluded.push(ref);
    if (id !== "" && !seen.has(id)) {
      seen.add(id);
      tasks.push({ id, branch: name, base, here: false, promote: "" });
    }
  }
  return { tasks, excluded };
}

/**
 * A task branch no workspace here knows is judged against the base branch; one cut from an epic has the epic for its base, as
 * its own checkout records it.
 */
async function epicBases(ctx: JigCtx, tasks: readonly TaskRef[], bsha: string): Promise<TaskRef[]> {
  if (tasks.every((t) => t.here)) return [...tasks];
  const epics = await openEpics(ctx, bsha);
  if (epics.length === 0) return [...tasks];
  const res: TaskRef[] = [];
  for (const t of tasks) {
    const ref = t.here ? "" : await baseRef(ctx, t.branch);
    const epic = ref === "" ? undefined : (await epicsCarried(ctx, [ref], bsha, undefined, epics)).find((e) => e.how === "open");
    res.push(epic === undefined ? t : { ...t, base: epic.name });
  }
  return res;
}

/**
 * The person's own commits on the staging branch the base does not have, that no live task branch holds and that are not a
 * task's work by content: what the report counts as `unowned` and `jig staging ack` records. Which of them stand for a live
 * task's work is asked of every task, also one found by ancestry, and only when there is something to judge.
 */
export async function unownedOf(ctx: JigCtx, stip: string, bsha: string, refs: { tasks: readonly TaskRef[]; excluded: readonly string[] }, pre: string, suf: string): Promise<Own[]> {
  const excl: string[] = [];
  if (pre !== "") excl.push(`--branches=${pre}*${suf}`, `--remotes=origin/${pre}*${suf}`);
  excl.push(...refs.excluded);
  const held = async (): Promise<ReadonlySet<string>> =>
    (await stagingWalk(ctx, stip, refs.tasks.map((t) => ({ id: t.id, branch: t.branch, base: t.base })), true)).held;
  return ownCommits(ctx, stip, bsha, excl, held);
}

/** `jig_staging_stale_after`: git.staging_stale_after when it is a duration (digits and one of d, h, m, s), else undefined. */
export function staleAfter(ctx: JigCtx): string | undefined {
  const value = cfg(ctx, ctx.keys, "git.staging_stale_after", "14d");
  const n = /[dhms]$/.test(value) ? value.slice(0, -1) : value;
  if (n === "" || !/^[0-9]+$/.test(n) || n.length > 8) return undefined;
  return value;
}

/** `jig_duration_seconds` of a value staleAfter accepted: decimal, a leading zero included. */
function durationSeconds(d: string): number {
  const unit = /[dhms]$/.test(d) ? d.slice(-1) : "";
  const n = Number.parseInt(unit === "" ? d : d.slice(0, -1), 10);
  if (unit === "h") return n * 3600;
  if (unit === "m") return n * 60;
  if (unit === "s") return n;
  return n * 86400;
}

async function revParse(ctx: JigCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/**
 * `jig_staging_drift <staging> <stale-after> <rows> <cache> [<cap>]`: the drift report's records, or undefined when origin
 * has no staging branch or the base cannot be read. <cap> bounds the listed `unowned` commits (20 by default).
 */
export async function stagingDrift(
  ctx: JigCtx,
  staging: string,
  rows: readonly DriftRow[],
  cache: readonly string[],
  cap: number | "all" = 20,
): Promise<Drift | undefined> {
  const stip = await revParse(ctx, `refs/remotes/origin/${staging}`);
  if (stip === "") return undefined;
  const dbase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const bref = await baseRef(ctx, dbase);
  if (bref === "") return undefined;
  const bsha = await revParse(ctx, bref);
  if (bsha === "") return undefined;
  const stale = staleAfter(ctx);
  const invalid = stale === undefined ? cfg(ctx, ctx.keys, "git.staging_stale_after", "14d") : undefined;
  const staleS = stale === undefined ? -1 : durationSeconds(stale);
  const { pre, suf } = templateParts(cfg(ctx, ctx.keys, "git.branch_template", "task/{id}"));
  const found = await driftRefs(ctx, rows, pre, suf, staging, dbase);
  const refs = { ...found, tasks: await epicBases(ctx, found.tasks, bsha) };
  const now = ctx.clock.epoch();
  const walk = await stagingWalk(
    ctx,
    stip,
    refs.tasks.map((t) => ({ id: t.id, branch: t.branch, base: t.base })),
  );

  // Staging's commits the base lacks, with their parents and times; its first-parent line lands each commit, oldest first,
  // with whatever of staging its other parents bring in that nothing earlier on the line did.
  const ts = new Map<string, number>();
  const parents = new Map<string, string[]>();
  const lr = await git(ctx, ctx.root, ["rev-list", "--parents", "--timestamp", stip, `^${bsha}`]);
  if (lr.code === 0) {
    for (const line of textLines(text(lr.stdout))) {
      const f = line.split(" ").filter((w) => w !== "");
      if (f.length < 2) continue;
      ts.set(f[1] as string, Number(f[0]));
      parents.set(f[1] as string, f.slice(2));
    }
  }
  const fp: string[] = [];
  let c = stip;
  while (ts.has(c)) {
    fp.push(c);
    const ps = parents.get(c) ?? [];
    if (ps.length < 1) break;
    c = ps[0] as string;
  }
  const land = new Map<string, number>();
  for (let k = fp.length - 1; k >= 0; k--) {
    const f0 = fp[k] as string;
    const t0 = ts.get(f0) as number;
    land.set(f0, t0);
    const stack = (parents.get(f0) ?? []).slice(1);
    while (stack.length > 0) {
      const x = stack.pop() as string;
      if (!ts.has(x) || land.has(x)) continue;
      land.set(x, t0);
      stack.push(...(parents.get(x) ?? []));
    }
  }

  // The cache's newest line from each branch into each base: its state, fetched_at and mergeable.
  const first = new Map<string, { state: string; at: string; mergeable: string }>();
  for (const line of cache) {
    const f = line.split("\t");
    if (f.length < 3 || f[0] === "") continue;
    const key = `${f[0]}\u0000${f[1] ?? ""}`;
    if (!first.has(key)) first.set(key, { state: f[2] ?? "", at: f[4] ?? "", mergeable: f[7] ?? "" });
  }

  const unpromoted: Unpromoted[] = [];
  const conflicting: Conflicting[] = [];
  for (const t of refs.tasks) {
    // A task of an epic is never promoted: it reaches the base with the epic's finishing task.
    if (t.base !== dbase) continue;
    const e = first.get(`${t.branch}\u0000${t.base}`);
    // A merged promotion waits for none: by a squash, its commits stay on staging outside the base until the task is closed.
    const prom = e !== undefined ? e.state === "open" || e.state === "merged" : t.promote !== "";
    if (staleS >= 0 && walk.states.has(t.id)) {
      let last = 0;
      for (const r of walk.reach.get(t.id) ?? []) {
        const l = land.get(r);
        if (l !== undefined && l > last) last = l;
      }
      if (last > 0 && now - last >= staleS && !prom) {
        unpromoted.push({ id: t.id, branch: t.branch, base: t.base, days: Math.trunc((now - last) / 86400), here: t.here });
      }
    }
  }
  for (const t of refs.tasks) {
    const e = first.get(`${t.branch}\u0000${t.base}`);
    if (t.promote !== "" && e !== undefined && e.state === "open" && e.mergeable === "conflicting") {
      conflicting.push({ id: t.id, branch: t.branch, base: t.base, at: e.at, url: t.promote });
    }
  }

  const shown = await unownedOf(ctx, stip, bsha, refs, pre, suf);
  const unowned =
    shown.length === 0 ? undefined : { count: shown.length, command: "jig staging ack", commits: cap === "all" ? shown : shown.slice(0, cap) };
  return { invalid, unpromoted, conflicting, unowned };
}

/** `jig_staging_drift_lines`: the records in words, one `staging: ` line each, as `jig status` prints them. */
export function driftLines(staging: string, d: Drift): string[] {
  const out: string[] = [];
  if (d.invalid !== undefined) {
    out.push(`staging: git.staging_stale_after: '${d.invalid}' is not a duration (e.g. 14d); tasks waiting on ${staging} are not named`);
  }
  for (const u of d.unpromoted) {
    out.push(
      u.here
        ? `staging: ${u.id} has waited on ${staging} ${u.days} day(s) with no promotion (jig task promote ${u.id})`
        : `staging: ${u.id} has waited on ${staging} ${u.days} day(s) with no promotion (jig task promote ${u.id}, from any checkout, or ask its owner)`,
    );
  }
  for (const c of d.conflicting) {
    out.push(`staging: the promotion of ${c.id} conflicts with ${c.base} as of ${c.at} (run jig task promote ${c.id} again)`);
  }
  if (d.unowned !== undefined) {
    const cmd = d.unowned.command;
    out.push(
      `staging: ${d.unowned.count} commit(s) of yours on ${staging} that the base does not have and no live task branch holds (list them: ${cmd} --dry-run; mark them as known: ${cmd})`,
    );
  }
  return out;
}
