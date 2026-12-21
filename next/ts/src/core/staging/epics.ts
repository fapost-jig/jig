// Which epic a task branch carries on the staging flow, and whether it finishes it
// (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task). An epic reaches the base branch
// whole, with one finishing task; a branch that carries an epic and does not finish it is a task of that epic. Told from
// git alone, as origin has it, so a CI runner, which has no workspace, gets the same answer; never from content.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import type { Forge } from "../forge/forge.ts";
import { isAncestor } from "../git/refs.ts";

/** The refspec that brings every epic branch of origin, with `--prune` also the ones deleted there. */
const EPICS = "+refs/heads/epic/*:refs/remotes/origin/epic/*";

/** An epic branch of origin whose work the base does not have yet. */
export interface OpenEpic {
  /** The epic's branch, `epic/<spec>`. */
  readonly name: string;
  readonly tip: string;
  /** Its own first-parent line above the base. */
  readonly line: readonly string[];
  /**
   * The epic is open: the base has its spec, as from its cutting by `jig spec epic` until it is there; or the epic has a spec
   * the base never had, written on the epic itself (an epic cut by hand). An `epic/*` branch with neither is in the base
   * already (by a squash, or with commits made after), or was never an epic of Jig's: no task finishes it.
   */
  readonly spec: boolean;
}

export interface CarriedEpic {
  /** The epic's branch, `epic/<spec>`. */
  readonly name: string;
  readonly tip: string;
  /**
   * `finishes`: the branch has all of the epic and removes its spec, which the base still has. `moved`: it removes the spec,
   * and the epic has commits it lacks. `open`: the spec is still there, as on every task of the epic.
   */
  readonly how: "finishes" | "moved" | "open";
}

function lines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

async function out(ctx: JigCtx, args: readonly string[]): Promise<string[]> {
  const r = await git(ctx, ctx.root, args);
  return r.code === 0 ? lines(text(r.stdout)) : [];
}

/** The spec an epic branch is built for: `jig spec epic` names the branch after it. */
export function specOfEpic(epic: string): string {
  return epic.slice("epic/".length);
}

/** Whether the commit has the spec. */
export async function hasSpec(ctx: JigCtx, commit: string, spec: string): Promise<boolean> {
  return (await git(ctx, ctx.root, ["cat-file", "-e", `${commit}:.ai/specs/${spec}/roadmap.md`])).code === 0;
}

/**
 * Whether the epic at <tip> is open over <base>: the base has its spec, or the epic has one the base's history never touched.
 * A spec the base once had and has removed is an epic finished, whatever its branch still holds.
 */
export async function epicOpen(ctx: JigCtx, tip: string, base: string, spec: string): Promise<boolean> {
  if (await hasSpec(ctx, base, spec)) return true;
  if (!(await hasSpec(ctx, tip, spec))) return false;
  const r = await git(ctx, ctx.root, ["log", "-1", "--format=%H", base, "--", `.ai/specs/${spec}/`]);
  return r.code === 0 && text(r.stdout).trim() === "";
}

/** The epic branches as origin has them now; what git said when they could not be fetched, else "". */
export async function fetchEpics(forge: Forge): Promise<string> {
  const r = await forge.gitOrigin(["fetch", "--quiet", "--prune", "origin", EPICS], { LC_ALL: "C" });
  return r.code === 0 ? "" : `${r.stdout}${r.stderr}`.trim() || "git gave no reason";
}

/** The epic branches of origin whose work <base> does not have yet, as last fetched. */
export async function openEpics(ctx: JigCtx, base: string): Promise<OpenEpic[]> {
  const res: OpenEpic[] = [];
  for (const l of await out(ctx, ["for-each-ref", "--format=%(objectname) %(refname:strip=3)", "refs/remotes/origin/epic/"])) {
    const at = l.indexOf(" ");
    const tip = l.slice(0, at);
    const name = l.slice(at + 1);
    if (!(await isAncestor(ctx, tip, base))) res.push({ name, tip, line: await out(ctx, ["rev-list", "--first-parent", tip, `^${base}`]), spec: await epicOpen(ctx, tip, base, specOfEpic(name)) });
  }
  return res;
}

/**
 * The epics the branch at <tips> carries: it has a commit of the epic's own first-parent line above <base>, because it is cut
 * from the epic or merged it, or merged a task that is. A task merged into an epic by a merge commit does not carry it; one
 * the epic took in by a fast-forward is on that line, and reads as the epic's. <tips> is the branch's
 * commit, then the heads of a merge in progress. <specGone> says whether the branch has removed a spec: by default as its
 * commit has it. <known> is `openEpics`' answer, for a caller that asks of many branches.
 */
export async function epicsCarried(ctx: JigCtx, tips: readonly string[], base: string, specGone?: (spec: string) => boolean, known?: readonly OpenEpic[]): Promise<CarriedEpic[]> {
  const epics = (known ?? (await openEpics(ctx, base))).filter((e) => e.spec);
  if (epics.length === 0) return [];
  const tip = tips[0] as string;
  const own = new Set(await out(ctx, ["rev-list", ...tips, `^${base}`]));
  const res: CarriedEpic[] = [];
  for (const e of epics) {
    if (!e.line.some((c) => own.has(c))) continue;
    const spec = specOfEpic(e.name);
    const gone = specGone !== undefined ? specGone(spec) : !(await hasSpec(ctx, tip, spec));
    let whole = false;
    for (const t of tips) whole = whole || (await isAncestor(ctx, e.tip, t));
    res.push({ name: e.name, tip: e.tip, how: !gone ? "open" : whole ? "finishes" : "moved" });
  }
  return res;
}

/** Why a branch that carries <epic> without finishing it may not go on, in words. */
export function unfinishedText(branch: string, epic: CarriedEpic, base: string, staging: string): string {
  const spec = specOfEpic(epic.name);
  if (epic.how === "moved") {
    return `${branch} finishes ${epic.name}, which has commits it does not have. Merge origin/${epic.name} into it, ship it to ${staging} and have that tested`;
  }
  return (
    `${branch} carries work of ${epic.name} and does not finish it. A task of an epic goes into the epic, and the epic reaches ${base} whole, through ${staging}, with its finishing task: ` +
    `jig task start <id> --finish-epic; on that task's branch run jig spec epic ${spec} --finish first. An ordinary task the epic took in by a fast-forward goes with it too; to send it alone, cherry-pick its commits onto a new task`
  );
}

/**
 * Whether the forge has a pull request from <branch> into an epic, open or merged: the epic's name, "" for none, undefined
 * when the forge did not answer. It tells a task of an epic where git cannot: one cut while the epic was still at the base.
 */
export async function epicByPullRequest(forge: Forge, branch: string): Promise<string | undefined> {
  for (const state of ["merged", "open"] as const) {
    const rows = await forge.branchPrRows(branch, state);
    if (rows === undefined) return undefined;
    const into = rows.map((r) => r.split("\t")[0] ?? "").find((b) => b.startsWith("epic/"));
    if (into !== undefined) return into;
  }
  return "";
}
