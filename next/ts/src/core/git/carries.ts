// Whether a task branch carries what it may not on the staging flow (`jig_branch_carries_staging`, `_jig_bcs_judge` and
// `_jig_bcs_what` in scripts/lib/common.sh; adr-20261111-a-task-lands-on-staging-through-its-pull-request): anything but
// the base and clean task branches merged into it. A branch is judged by its first-parent line, from its tip down to the
// first commit the base has; dependencies (task branches merged in) are judged four deep, each at the commit that was
// merged. Read-only: every question goes through `ctx.exec`. Which branches are task branches the caller says
// (`TaskBranch`); bash knows only those under `task/`, whatever git.branch_template names.

import { git, text } from "../exec.ts";
import type { GitCtx } from "./refs.ts";

/** Whether a branch, named without `refs/heads/` or `refs/remotes/origin/`, is a task's. */
export type TaskBranch = (name: string) => boolean;

/** Today's rule and bash's: a task branch is one under `task/` (the default git.branch_template, `task/{id}`). */
export const underTask: TaskBranch = (name) => name.startsWith("task/");

/** What one judgement reads once and its helpers share. */
interface Walk {
  readonly staging: string;
  readonly base: string;
  readonly top: string;
  /** Staging's own first-parent line, down to the base. */
  readonly sfp: ReadonlySet<string>;
  /** The tips of origin's branches that are neither task branches nor the base: commit to ref, the last one standing. */
  readonly tips: ReadonlyMap<string, string>;
  readonly isTask: TaskBranch;
  /** The tips of the epics the branch finishes: what they have is its own work. */
  readonly epics: readonly string[];
  /**
   * The answers this judgement already has, by question: refs do not move while it runs, and a branch that merged many
   * task branches would otherwise ask the same question once per merged parent and per task ref that holds it.
   */
  readonly asked: Map<string, Promise<unknown>>;
}

/** <ask>'s answer, asked of git once per judgement. */
function once<T>(w: Walk, key: string, ask: () => Promise<T>): Promise<T> {
  let p = w.asked.get(key) as Promise<T> | undefined;
  if (p === undefined) {
    p = ask();
    w.asked.set(key, p);
  }
  return p;
}

function lines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

async function out(ctx: GitCtx, args: readonly string[]): Promise<{ ok: boolean; text: string }> {
  const r = await git(ctx, ctx.root, args);
  return { ok: r.code === 0, text: r.code === 0 ? text(r.stdout) : "" };
}

async function commit(ctx: GitCtx, ref: string): Promise<string> {
  const r = await out(ctx, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok ? r.text.replace(/\n+$/, "") : "";
}

async function ancestor(ctx: GitCtx, a: string, b: string): Promise<boolean> {
  return (await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b])).code === 0;
}

/** `git rev-list --first-parent <c> ^<base>`, as a set. */
async function firstParents(ctx: GitCtx, c: string, base: string): Promise<Set<string>> {
  return new Set(lines((await out(ctx, ["rev-list", "--first-parent", c, `^${base}`])).text));
}

function strip(ref: string): string {
  return ref.replace(/^refs\/remotes\/origin\//, "").replace(/^refs\/heads\//, "");
}

/**
 * The commits of staging's own line that the branch at <tips> has, each with the merge that brought it (`-` when the branch
 * holds it some other way). In a finishing branch everything of the epic is its own work, so this is asked of every commit it has,
 * however deep: staging merged into the epic, or into one of its tasks, would take others' untested work to the base.
 */
export async function stagingWithin(ctx: GitCtx, tips: readonly string[], base: string, staging: ReadonlySet<string>): Promise<{ commit: string; merge: string }[]> {
  const r = await git(ctx, ctx.root, ["rev-list", "--parents", ...tips, `^${base}`]);
  const found = new Map<string, string>();
  for (const l of r.code === 0 ? lines(text(r.stdout)) : []) {
    const [c = "", ...ps] = l.split(" ");
    if (staging.has(c) && !found.has(c)) found.set(c, "-");
    if (staging.has(c)) continue;
    for (const p of ps) if (staging.has(p)) found.set(p, c);
  }
  return [...found].map(([commit, merge]) => ({ commit, merge }));
}

/**
 * `jig_branch_carries_staging <tip> <base-ref> <staging-ref> [<merge-head>...]`: one `<commit>\t<merge>\t<what>` per
 * commit the branch carries that it may not (`-` for the merge when the branch itself is cut from another), "" when
 * clean; undefined when <tip>, <base-ref> or <staging-ref> names no commit here. <isTask> tells a task branch, by its
 * short name; `task/` alone by default. What an epic of <epics> (the tips of those the branch finishes) has is clean,
 * but for staging's own commits, looked for in all of it.
 */
export async function branchCarriesStaging(
  ctx: GitCtx,
  tipRef: string,
  baseRef: string,
  stagingRef: string,
  heads: readonly string[] = [],
  isTask: TaskBranch = underTask,
  epics: readonly string[] = [],
): Promise<string[] | undefined> {
  const tip = await commit(ctx, tipRef);
  if (tip === "") return undefined;
  const base = await commit(ctx, baseRef);
  if (base === "") return undefined;
  const stage = await commit(ctx, stagingRef);
  if (stage === "") return undefined;
  const staging = strip(stagingRef);
  const baseName = strip(baseRef);
  const sfp = new Set(lines((await out(ctx, ["rev-list", "--first-parent", stage, `^${base}`])).text));
  if (epics.length > 0) {
    const within = await stagingWithin(ctx, [tip, ...heads], base, sfp);
    if (within.length > 0) return within.map((w) => `${w.commit}\t${w.merge}\t${w.merge === "-" ? "cut from " : ""}${staging}`);
  }
  const tips = new Map<string, string>();
  for (const l of lines((await out(ctx, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes/origin"])).text)) {
    const [obj = "", ref = ""] = l.split(" ");
    if (ref === `refs/remotes/origin/${baseName}` || ref === "refs/remotes/origin/HEAD" || isTask(strip(ref))) continue;
    if (obj !== "") tips.set(obj, ref);
  }
  return judge(ctx, { staging, base: baseName, top: tip, sfp, tips, isTask, epics, asked: new Map() }, tip, base, stage, 0, heads);
}

/** `_jig_bcs_judge <commit> <base> <stage> <depth> [<merge-head>...]`: the lines for the branch at <commit>. */
async function judge(ctx: GitCtx, w: Walk, c: string, base: string, stage: string, depth: number, heads: readonly string[]): Promise<string[]> {
  let line = lines((await out(ctx, ["rev-list", "--first-parent", "--parents", c, `^${base}`])).text);
  // Cut from the staging branch: its line meets staging's own.
  const cut = line.map((l) => l.split(" ")[0] as string).filter((s) => w.sfp.has(s));
  if (cut.length > 0) return cut.map((s) => `${s}\t-\tcut from ${w.staging}`);
  // A dependency cut from another branch of origin's.
  if (depth > 0 && w.tips.size > 0) {
    for (const l of line) {
      const s = l.split(" ")[0] as string;
      const ref = w.tips.get(s);
      if (ref !== undefined) return [`${s}\t-\tcut from ${ref.replace(/^refs\/remotes\/origin\//, "")}`];
    }
  }
  if (heads.length > 0) line = [`MERGE ${c} ${heads.join(" ")}`, ...line];
  const found: string[] = [];
  for (const l of line) {
    const [m = "", first = "", ...rest] = l.split(/\s+/).filter((x) => x !== "");
    if (m === "" || rest.length === 0) continue;
    for (const p of rest) {
      if (await isAncestor(ctx, w, p, base)) continue;
      if (depth === 0 && (await inSome(ctx, w, p, w.epics))) continue;
      const what = await once(w, `what ${p} ${depth}`, () => whatIs(ctx, w, p, base, stage, depth));
      if (what === undefined) continue;
      const label = m === "MERGE" ? "the merge in progress" : m;
      for (const x of lines((await out(ctx, ["rev-list", p, `^${base}`, `^${first}`])).text)) found.push(`${x}\t${label}\t${what}`);
    }
  }
  return found;
}

/** Whether one of <tips> has the commit. */
async function inSome(ctx: GitCtx, w: Walk, c: string, tips: readonly string[]): Promise<boolean> {
  for (const t of tips) if (await isAncestor(ctx, w, c, t)) return true;
  return false;
}

/** `ancestor`, asked once per judgement. */
function isAncestor(ctx: GitCtx, w: Walk, a: string, b: string): Promise<boolean> {
  return once(w, `ancestor ${a} ${b}`, () => ancestor(ctx, a, b));
}

/** `firstParents` over <base>, asked once per judgement. */
function firstParentsOnce(ctx: GitCtx, w: Walk, c: string, base: string): Promise<Set<string>> {
  return once(w, `first-parents ${c} ${base}`, () => firstParents(ctx, c, base));
}

/** The refs under refs/heads and origin that hold <p>, asked once per judgement. */
function holding(ctx: GitCtx, w: Walk, p: string): Promise<string[]> {
  return once(w, `contains ${p}`, async () => lines((await out(ctx, ["for-each-ref", "--format=%(refname)", "--contains", p, "refs/heads", "refs/remotes/origin"])).text));
}

/** `_jig_bcs_what <parent> <base> <stage> <depth>`: what the merged parent is; undefined for a clean task branch. */
async function whatIs(ctx: GitCtx, w: Walk, p: string, base: string, stage: string, depth: number): Promise<string | undefined> {
  if (w.sfp.has(p)) return w.staging;
  let dep = "";
  const holders = (await holding(ctx, w, p)).filter((r) => r !== "refs/remotes/origin/HEAD" && w.isTask(strip(r)));
  for (const ref of holders) {
    const s = await once(w, `commit ${ref}`, () => commit(ctx, ref));
    if (s === "") continue;
    if (await isAncestor(ctx, w, w.top, s)) continue;
    if ((await firstParentsOnce(ctx, w, w.top, base)).has(s)) continue;
    // That task's own work only: the merged commit on its first-parent line.
    if (!(await firstParentsOnce(ctx, w, s, base)).has(p)) continue;
    const name = strip(ref);
    if (dep === "" || s === p) dep = name;
  }
  if (dep !== "") {
    if (depth >= 4) return `${dep}, which itself is nested too deep to judge`;
    const sub = await judge(ctx, w, p, base, stage, depth + 1, []);
    if (sub.length === 0) return undefined;
    const why = (sub[0] as string).split("\t")[2] ?? "";
    if (why.startsWith("cut from ")) return `${dep}, which itself is ${why}`;
    if (why.endsWith(", which itself is nested too deep to judge")) return `${dep}, which itself is nested too deep to judge`;
    return `${dep}, which itself carries ${why}`;
  }
  if (await isAncestor(ctx, w, p, stage)) return w.staging;
  // Named by a branch at it, else one that holds it and is no task's, else by the commit.
  const notTask = (r: string): boolean => !w.isTask(strip(r));
  let name = lines((await out(ctx, ["for-each-ref", "--format=%(refname)", "--points-at", p, "refs/heads", "refs/remotes/origin"])).text).filter(notTask)[0] ?? "";
  if (name === "") {
    const skip = new Set([
      "refs/remotes/origin/HEAD",
      `refs/heads/${w.base}`,
      `refs/remotes/origin/${w.base}`,
      `refs/heads/${w.staging}`,
      `refs/remotes/origin/${w.staging}`,
    ]);
    name = (await holding(ctx, w, p)).filter((r) => notTask(r) && !skip.has(r))[0] ?? "";
  }
  name = strip(name);
  if (name !== "") return name;
  const short = await out(ctx, ["rev-parse", "--short", p]);
  return `commit ${short.text.replace(/\n+$/, "")}`;
}
