// A task that took an existing branch (`jig task start <id> --on-branch <branch>`): the round of fixes a review asked of an
// open pull request, on the branch that pull request already has. Such a task records `branch_adopted`; its fork point is
// the branch's tip when it was taken, so its own change is the round's, not the whole branch's.

import type { JigCtx } from "../context.ts";
import { git, runFact, text } from "../exec.ts";
import type { Forge } from "../forge/forge.ts";
import { baseRef } from "../git/read.ts";
import { epicsCarried, fetchEpics } from "../staging/epics.ts";
import { sortBytes } from "../storage/bytes.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { taskBase } from "./current.ts";

/** Whether the task took an existing branch instead of cutting its own. */
export function isAdopted(ctx: JigCtx, id: string): boolean {
  return (readStateValue(ctx, id, "branch_adopted") ?? "") !== "";
}

/** The live (`active` or `ready`; pause is a field, not a status) tasks that took `branch`, sorted. */
export function liveAdoptedOn(ctx: JigCtx, branch: string): string[] {
  const found: string[] = [];
  for (const id of taskIdsWithState(ctx)) {
    if (readStateValue(ctx, id, "branch") !== branch || !isAdopted(ctx, id)) continue;
    if (readStateValue(ctx, id, "status") === "active" || readStateValue(ctx, id, "status") === "ready") found.push(id);
  }
  return sortBytes(found);
}

/** A live task other than `except`, adopted or not, that leads `branch` (a paused task still does). */
export function liveTaskOn(ctx: JigCtx, branch: string, except: string): string | undefined {
  for (const id of sortBytes(taskIdsWithState(ctx))) {
    if (id === except || readStateValue(ctx, id, "branch") !== branch) continue;
    const st = readStateValue(ctx, id, "status");
    if (st === "active" || st === "ready") return id;
  }
  return undefined;
}

/** Why an epic's final pull request is not merged for the person, in `ship`'s and `merge-pr`'s words. */
export const EPIC_FINAL_WORDS = "this is an epic's final pull request; a human merges it, with a merge commit";

/** Why a branch is held when the epic branches cannot be had. */
export const epicsUnfetched = (branch: string): string => `the epic branches could not be fetched from origin, so whether ${branch} carries one cannot be told`;

/**
 * Whether the pull request of <branch> into <base>, its head <tip>, is the final one of an epic: a `finish/` branch, or one
 * that carries the epic whose spec the base still has. `unfetched` when the epic branches could not be had from origin.
 */
export async function epicFinal(ctx: JigCtx, forge: Forge, branch: string, base: string, tip: string): Promise<"" | "final" | "unfetched"> {
  if (branch.startsWith("finish/")) return "final";
  if ((await forge.hasOrigin()) && (await fetchEpics(forge)) !== "") return "unfetched";
  const ref = await baseRef(ctx, base);
  return ref !== "" && (await epicsCarried(ctx, [tip], ref)).length > 0 ? "final" : "";
}

/**
 * Which pull request a round is on, as the forge says it now: the open one from the branch (the one into <recorded>, else the
 * first), else whether one was merged. `noforge` is a project with none to ask; `unasked` a forge that did not answer,
 * one nobody is signed in to included.
 */
export type RoundPr = { readonly kind: "open"; readonly base: string } | { readonly kind: "merged" | "none" | "noforge" | "unasked" };

export async function roundPr(forge: Forge, branch: string, recorded: string): Promise<RoundPr> {
  try {
    if ((await forge.configuredKind()) === "none") return { kind: "noforge" };
    if ((await forge.forgeKind()) === "none") return { kind: "unasked" };
  } catch {
    return { kind: "unasked" };
  }
  const open = await forge.branchPrRows(branch, "open");
  if (open === undefined) return { kind: "unasked" };
  const bases = open.map((row) => row.split("\t")[0] ?? "").filter((b) => b !== "");
  const base = bases.includes(recorded) ? recorded : bases[0];
  if (base !== undefined) return { kind: "open", base };
  const merged = await forge.branchPrRows(branch, "merged");
  if (merged === undefined) return { kind: "unasked" };
  return { kind: merged.length > 0 ? "merged" : "none" };
}

/**
 * Whether the forge's auto-merge is on for an open pull request from <branch> into <base>: off when there is none, or no forge;
 * unknown when the forge does not say.
 */
export async function autoMerge(forge: Forge, branch: string, base: string): Promise<"on" | "off" | "unknown"> {
  try {
    if ((await forge.configuredKind()) === "none") return "off";
    if ((await forge.forgeKind()) === "none") return "unknown";
  } catch {
    return "unknown";
  }
  const open = await forge.branchPrRows(branch, "open");
  if (open === undefined) return "unknown";
  for (const row of open) {
    const [into = "", url = ""] = row.split("\t");
    if (into !== base) continue;
    const said = await forge.autoMergeOn(url);
    if (said !== false) return said === true ? "on" : "unknown";
  }
  return "off";
}

/** A commit of the floor is the same commit for the same two parents, wherever and whenever it is made: no one's name, no clock. */
const FLOOR_IDENTITY = {
  GIT_AUTHOR_NAME: "jig",
  GIT_AUTHOR_EMAIL: "jig@invalid",
  GIT_AUTHOR_DATE: "946684800 +0000",
  GIT_COMMITTER_NAME: "jig",
  GIT_COMMITTER_EMAIL: "jig@invalid",
  GIT_COMMITTER_DATE: "946684800 +0000",
};

/**
 * The branch as it was taken with the base <mb> merged into it: a commit with no ref, so that what the base brought is on both
 * sides of the round's diff. A conflict leaves its markers in the tree, so its resolution is the round's change. "" when git
 * cannot make it (`merge-tree --write-tree` is git 2.38).
 */
async function mergedFloor(ctx: JigCtx, dir: string, bc: string, mb: string): Promise<string> {
  const m = await git(ctx, dir, ["merge-tree", "--write-tree", bc, mb]);
  const tree = text(m.stdout).split("\n")[0] ?? "";
  if ((m.code !== 0 && m.code !== 1) || !/^[0-9a-f]{40,}$/.test(tree)) return "";
  const c = await git(ctx, dir, ["-c", "i18n.commitEncoding=utf-8", "commit-tree", tree, "-p", bc, "-p", mb, "-m", "jig: the floor of a round"], { env: FLOOR_IDENTITY });
  return c.code === 0 ? text(c.stdout).replace(/\n+$/, "") : "";
}

/**
 * Where the round's own change starts, seen from `dir` (a checkout of the branch): the `base_commit` recorded when the branch
 * was taken, while it is an ancestor of HEAD, with what was merged of the base since then added to it (`mergedFloor`). After a
 * force-push it is not an ancestor, and the merge base with the task's base is the floor, wider and so stricter, with a
 * warning. undefined when neither can be read.
 */
export async function adoptedFloor(ctx: JigCtx, id: string, dir: string): Promise<{ commit: string; warning?: string } | undefined> {
  const bc = readStateValue(ctx, id, "base_commit") ?? "";
  const ref = await baseRef(ctx, taskBase(ctx, id));
  const r = ref === "" ? undefined : await git(ctx, dir, ["merge-base", ref, "HEAD"]);
  const mb = r !== undefined && r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
  const ancestor = async (a: string, b: string): Promise<boolean> => (await git(ctx, dir, ["merge-base", "--is-ancestor", a, b])).code === 0;
  if (bc !== "" && (await git(ctx, dir, ["rev-parse", "--verify", "--quiet", `${bc}^{commit}`])).code === 0 && (await ancestor(bc, "HEAD"))) {
    if (mb === "" || (await ancestor(mb, bc))) return { commit: bc };
    const merged = await runFact(ctx.exec, `round-floor\t${dir}\t${bc}\t${mb}`, () => mergedFloor(ctx, dir, bc, mb));
    if (merged !== "") return { commit: merged };
    return { commit: bc, warning: `task ${id}: git cannot work out the merge of ${taskBase(ctx, id)} into the branch as it was taken (git 2.38 or later does), so what ${taskBase(ctx, id)} brought is read as the round's change` };
  }
  if (mb === "") return undefined;
  return { commit: mb, warning: `task ${id}: its fork point ${bc.slice(0, 12)} is not in HEAD's history (the branch was rewritten); the round is measured from the merge base with ${taskBase(ctx, id)}, so more is read than the round changed` };
}

/**
 * The floor `jig context` measures an adopted task's files from, in this checkout; undefined for any other task. What the
 * floor has to say goes to <say>.
 */
export async function roundFloor(ctx: JigCtx, id: string, say: (text: string) => void): Promise<string | undefined> {
  if (id === "" || !isAdopted(ctx, id)) return undefined;
  const floor = await adoptedFloor(ctx, id, ctx.root);
  if (floor?.warning !== undefined) say(`jig: warning: ${floor.warning}\n`);
  return floor?.commit;
}
