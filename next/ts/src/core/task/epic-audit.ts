// Whose review an epic's work has had (adr-20261216-an-epic-is-finished-only-over-reviewed-work): each commit an epic
// carries came by an item that `jig task ship` shipped after its route, or the one task that finishes the epic reviews the
// whole of it. The audit reads git and this clone's workspace, never the network: a commit of the epic that no item's own
// shipped work holds is a gap, and a gap closes only by the finishing task's review. It lives here, beside the gates of a
// task's ship it runs, not in core/spec: core/spec takes helpers from core/task but not a task's route, so `jig spec epic
// --finish` and `jig spec ship` get the audit as an argument from cli/spec.ts (core/spec/finish.ts, `EpicFinishCheck`).

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { baseRef as refOf } from "../git/refs.ts";
import { paths } from "../os/paths.ts";
import { finishingTask, taskFinishing } from "../spec/finish.ts";
import type { EpicFinishAsk, FinishingDeferral } from "../spec/finish.ts";
import { cfg } from "../storage/config.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { shipGates } from "./actions.ts";
import { gateHooks } from "./hooks.ts";
import { deferOpenMinor } from "./ledger.ts";
import { receiptGet } from "./receipt.ts";
import { deferredLines } from "./shipsteps.ts";
import { readText } from "../storage/taskfiles.ts";
import { workspaceRoot } from "./workspace.ts";
import { VERSION_FILES, versionIn } from "./release.ts";
import { routeDepth, stateGet, validClass } from "./read.ts";
import { routeStages } from "./route.ts";
import { routeEvidenceMissing } from "./signoff.ts";

/** What the refusal says, word for word: a person's "no human reviewers on each item" is not Jig's review turned down. */
export const REVIEW_STAYS =
  "Turning down human reviewers for each item does not turn down Jig's review: an item reaches the epic by `jig task ship` after its route's review, or the whole epic is reviewed once by the task that finishes it.";

/** The paths whose commits are not work to review: the roadmap's marks and consolidation (the receipt leaves them out too). */
const NOT_WORK = [".ai/specs/", ".ai/knowledge/"];

/** One commit of the epic no item's route covers. */
export interface EpicGap {
  readonly sha: string;
  readonly subject: string;
}

/** What the audit found: the commits nobody's route covers, and the items that merged without what would have covered them. */
export interface EpicGaps {
  readonly commits: readonly EpicGap[];
  readonly items: readonly string[];
}

/** `git rev-list` of a task's own commits, as a set; empty when git cannot answer. */
async function ownCommits(ctx: JigCtx, tip: string, base: string): Promise<string[]> {
  if (tip === "" || base === "") return [];
  const r = await git(ctx, ctx.root, ["rev-list", "--first-parent", "--no-merges", tip, `^${base}`]);
  return r.code === 0 ? text(r.stdout).split("\n").filter((l) => l !== "") : [];
}

/**
 * The task's branch as a stand-in for `shipped_head`, or "": while it exists, and when its tree, knowledge and specs left
 * out, is the one its review receipt pinned. A route with no review has no receipt to hold it to.
 */
async function reviewedBranch(ctx: JigCtx, id: string): Promise<string> {
  const ref = await refOf(ctx, readStateValue(ctx, id, "branch") ?? "");
  if (ref === "") return "";
  const tree = receiptGet(ctx, id, "tree");
  if (tree === "") return hasReview(ctx, id) ? "" : ref;
  const same = await git(ctx, ctx.root, ["diff", "--quiet", tree, ref, "--", ".", ":(exclude).ai/knowledge", ":(exclude).ai/specs"]);
  return same.code === 0 ? ref : "";
}

/** A task's branch as this clone has it: the local branch first, since the ship may not have pushed it; else origin's; else "". */
async function branchTip(ctx: JigCtx, branch: string): Promise<string> {
  if (branch === "") return "";
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0) return `refs/heads/${branch}`;
  return refOf(ctx, branch);
}

/** The first-parent line of <tip> above <baseRef>: commits made on that branch itself, never an item's own. */
async function firstParentLine(ctx: JigCtx, tip: string, baseRef: string): Promise<string[]> {
  if (tip === "") return [];
  const r = await git(ctx, ctx.root, ["rev-list", "--first-parent", tip, `^${baseRef}`]);
  return r.code === 0 ? text(r.stdout).split("\n").filter((l) => l !== "") : [];
}

/**
 * The epic's own first-parent line over <baseRef>, as this clone and origin have it together: a hand commit on the local
 * epic not pushed yet is on it as much as one origin already holds.
 */
async function epicFirstParents(ctx: JigCtx, epic: string, baseRef: string): Promise<string[]> {
  const line = new Set<string>();
  for (const ref of [`refs/heads/${epic}`, `refs/remotes/origin/${epic}`]) {
    if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", ref])).code !== 0) continue;
    for (const sha of await firstParentLine(ctx, ref, baseRef)) line.add(sha);
  }
  return [...line];
}

/**
 * The commits <head> has that <baseRef> has not, merges left out, each with its subject and the paths it touches. Renames
 * are read as a deletion and an addition, as the receipt reads them, so a move into knowledge still counts its source.
 * Git failing here refuses the finish: an audit that read nothing must not pass.
 */
async function epicWork(ctx: JigCtx, head: string, baseRef: string): Promise<Array<{ sha: string; subject: string; names: string[] }>> {
  const r = await git(ctx, ctx.root, ["-c", "core.quotepath=false", "log", "--no-merges", "--no-renames", "--format=%x01%H%x09%s", "--name-only", head, `^${baseRef}`]);
  if (r.code !== 0) throw die(`cannot read the history of ${head} over ${baseRef}, so whether the epic's work was reviewed cannot be told: ${text(r.stderr).trim() || "git gave no reason"}`);
  const out: Array<{ sha: string; subject: string; names: string[] }> = [];
  for (const chunk of text(r.stdout).split("\x01")) {
    if (chunk === "") continue;
    const lines = chunk.split("\n");
    const header = lines.shift() ?? "";
    const tab = header.indexOf("\t");
    if (tab < 0) continue;
    out.push({ sha: header.slice(0, tab), subject: header.slice(tab + 1), names: lines.filter((l) => l !== "") });
  }
  return out;
}

/**
 * The commits of <epic> (as <head> carries them, over <baseRef>) that no item's route covers, and the items that merged
 * without it. An item covers its own commits — the first-parent walk from `shipped_head` (or, where no ship recorded one,
 * at `agent.git: none`, its branch while it exists) down to its `base_commit`, so that an epic merged into the item for
 * freshness covers nobody else's work — once its route record is full. A commit on the first-parent line of the epic (the
 * local branch's and origin's together) or of <head> is nobody's own: an item merged by a merge commit never puts its
 * commits there, and an item that took the epic in by a fast-forward would otherwise claim a hand commit made on the epic.
 * The finishing task's own commits are held by its own gates. A commit that touches only specs and knowledge is no work to
 * review.
 */
export async function epicReviewGaps(ctx: JigCtx, epic: string, head: string, baseRef: string, finishing = ""): Promise<EpicGaps> {
  const covered = new Set<string>();
  const items: string[] = [];
  const epicLine = await epicFirstParents(ctx, epic, baseRef);
  const onLine = new Set([...(await firstParentLine(ctx, head, baseRef)), ...epicLine]);
  for (const id of taskIdsWithState(ctx)) {
    if (readStateValue(ctx, id, "base_branch") !== epic) continue;
    const status = readStateValue(ctx, id, "status");
    if (status === "abandoned" || status === "archived") continue;
    const missing = await routeEvidenceMissing(ctx, id, "consolidate");
    let shipped = readStateValue(ctx, id, "shipped_head") ?? "";
    // At agent.git: none the person commits, so no ship recorded a head: the task's branch, while it exists, stands in —
    // and only when it holds what its review read, since no ship's gates checked that.
    if (shipped === "") shipped = await reviewedBranch(ctx, id);
    const base = readStateValue(ctx, id, "base_commit") ?? "";
    const done = status === "ready" || status === "consolidated";
    if (missing.length > 0) {
      if (done) items.push(`${id}: its route is incomplete: ${missing.join("; ")}`);
      continue;
    }
    if (shipped === "" || base === "") {
      if (done) items.push(`${id}: no shipped_head on record and no branch left to read (shipped before Jig recorded it, or by hand)`);
      continue;
    }
    for (const sha of await ownCommits(ctx, shipped, base)) if (!onLine.has(sha)) covered.add(sha);
  }
  if (finishing !== "") {
    // Its own line is <head>'s, so only the epic's line is left out: a hand commit it took in by a fast-forward stays a gap.
    const onEpic = new Set(epicLine);
    // Walked from its own branch, the one the finish starts on, so its own commits are those it made there.
    const tip = await branchTip(ctx, readStateValue(ctx, finishing, "branch") ?? "");
    for (const sha of await ownCommits(ctx, tip, readStateValue(ctx, finishing, "base_commit") ?? "")) if (!onEpic.has(sha)) covered.add(sha);
  }
  const commits: EpicGap[] = [];
  for (const c of await epicWork(ctx, head, baseRef)) {
    if (c.names.every((n) => NOT_WORK.some((p) => n.startsWith(p)))) continue;
    if (!covered.has(c.sha)) commits.push({ sha: c.sha, subject: c.subject });
  }
  return { commits, items };
}

/**
 * Whether the task has the code review the whole-epic review is (jig-review §1): `review` or `independent review` in its
 * route (T2, T4), or a receipt for the `review` stage. An architecture review alone (T3) reads boundaries, not the epic's
 * behaviour. A hotfix's route has no review (adr-20261217-an-urgent-fix-runs-the-hotfix-route): only a receipt counts.
 */
function hasReview(ctx: JigCtx, id: string): boolean {
  const cls = stateGet(ctx, id, "class");
  if (validClass(cls)) {
    const stages = routeStages(cls, routeDepth(ctx, id).depth === "hotfix" ? "hotfix" : "full").split(",").map((t) => t.trim());
    if (stages.includes("review") || stages.includes("independent review")) return true;
  }
  const named = receiptGet(ctx, id, "stages") || receiptGet(ctx, id, "stage");
  return `,${named},`.includes(",review,");
}

/** The finishing task, when <ask> names none: the active or ready task on <ask.here> that goes into the base branch. */
function finishingOf(ctx: JigCtx, ask: EpicFinishAsk): string {
  return ask.finishing ?? finishingTask(ctx, ask.here);
}

/**
 * The gates of the finishing task's ship that `jig spec ship` stands in for on the direct flow, or "": the completion gates
 * and `hooks.ship`, all `jig task ship` would ask. Run on the task's own branch only.
 */
async function finishingGates(ctx: JigCtx, id: string, ask: EpicFinishAsk): Promise<string> {
  const not = await shipGates(ctx, id);
  if (not !== "") return not.replace(/^task ship: /, "");
  try {
    await gateHooks(ctx, id, "ship", "spec ship", ask.say ?? (() => {}));
  } catch (e) {
    if (e instanceof JigError) return e.message.replace(/^spec ship: /, "");
    throw e;
  }
  return "";
}

/** `FinishingDeferral`: defer the finishing task's open P2/P3 and return its `Deferred findings:` lines. */
export const finishingDeferral: FinishingDeferral = async (ctx, here, say, epic) => {
  const again = here.startsWith("finish/");
  const id = again ? taskFinishing(ctx, epic) : finishingTask(ctx, here);
  if (id === "") return [];
  if (!again && stateGet(ctx, id, "finishes_epic") !== epic) {
    say(`jig: warning: spec ship: ${id} has no \`finishes_epic: ${epic}\`, so a run again on finish/<id> does not check its findings\n`);
  }
  const ids = await deferOpenMinor(ctx, id, say, "spec ship");
  if (ids.length > 0) say(`spec ship: deferred ${ids.join(" ")} of ${id}\n`);
  return deferredLines(readText(paths.join(await workspaceRoot(ctx, id, "spec ship"), "findings")));
};

const SHOWN = 8;

/** The refusal's text up to the way out: the count, the first commits, the items that merged without their record. */
function gapsText(epic: string, gaps: EpicGaps): string {
  const n = gaps.commits.length;
  const lines = [`${epic} carries ${n} commit${n === 1 ? "" : "s"} that no task's reviewed route covers:`];
  for (const c of gaps.commits.slice(0, SHOWN)) lines.push(`  ${c.sha.slice(0, 7)} ${c.subject}`);
  if (n > SHOWN) lines.push(`  ... and ${n - SHOWN} more`);
  if (gaps.items.length > 0) {
    lines.push("Tasks of the epic that are done but not on record as shipped by their route:");
    for (const i of gaps.items) lines.push(`  ${i}`);
  }
  return lines.join("\n");
}

/** The way out, in the commands that carry it, by the flow the epic ships through. */
function wayOut(ctx: JigCtx, spec: string): string {
  const last =
    cfg(ctx, ctx.keys, "git.flow", "direct") === "staging"
      ? "then `jig task ship <id>`"
      : `then \`jig spec ship ${spec}\` from that branch`;
  return (
    `File a task whose task.md has the line \`Spec: .ai/specs/${spec}/\`, class T2 or higher; start it with \`jig task start <id> --finish-epic\`; ` +
    `on its branch run \`jig spec epic ${spec} --finish\`; review the whole epic there as jig-review says; ${last}.`
  );
}

/** A file as `git show <spec>` gives it (`<rev>:<path>`, or `:<path>` for the index), or undefined when there is none. */
async function blobText(ctx: JigCtx, spec: string): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["show", spec]);
  return r.code === 0 ? r.stdout.toString("latin1") : undefined;
}

/**
 * Whether version file <file> is staged over HEAD by its version line alone: as many lines on both sides, and the one line
 * that differs is the old version written as the new one; or, new in the index, a file whose one line is its version (a
 * first `VERSION`). A file taken away is more than its version.
 */
async function versionLineOnly(ctx: JigCtx, file: string): Promise<boolean> {
  const a = await blobText(ctx, `HEAD:${file}`);
  const b = await blobText(ctx, `:${file}`);
  if (b === undefined) return false;
  const now = versionIn(file, b);
  if (a === undefined) {
    const filled = b.split("\n").filter((l) => l.trim() !== "");
    return now !== "" && filled.length === 1 && (filled[0] as string).includes(now);
  }
  const was = versionIn(file, a);
  if (was === "" || now === "") return false;
  const la = a.split("\n");
  const lb = b.split("\n");
  if (la.length !== lb.length) return false;
  let differ = 0;
  for (let i = 0; i < la.length; i++) {
    const x = la[i] as string;
    if (x === lb[i]) continue;
    differ += 1;
    if (differ > 1 || !x.includes(was) || x.replace(was, now) !== lb[i]) return false;
  }
  return true;
}

/**
 * Of <names> staged over HEAD, those a finish's own commit does not carry: anything but the spec's own directory,
 * knowledge, and a version file whose version line alone changed.
 */
async function beyondFinish(ctx: JigCtx, spec: string, names: readonly string[]): Promise<string[]> {
  const own = [`.ai/specs/${spec}/`, ".ai/knowledge/"];
  const other: string[] = [];
  for (const n of names) {
    if (n === "" || own.some((p) => n.startsWith(p))) continue;
    if (VERSION_FILES.includes(n) && (await versionLineOnly(ctx, n))) continue;
    other.push(n);
  }
  return other;
}

/**
 * With no finishing task's gates asked here, what is staged beyond the finish's own commit, or "": `jig spec ship` commits
 * the index over the audited HEAD, so only the spec's removal, knowledge and the version line may wait there.
 */
async function stagedRefusal(ctx: JigCtx, spec: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["-c", "core.quotepath=false", "diff", "--cached", "--name-only", "--no-renames"]);
  if (r.code !== 0) return "cannot read what is staged, so whether it was reviewed cannot be told";
  const other = await beyondFinish(ctx, spec, text(r.stdout).split("\n"));
  if (other.length === 0) return "";
  return (
    `staged beyond the spec's removal, knowledge and the version line: ${other.slice(0, 5).join(" ")}${other.length > 5 ? " ..." : ""}; ` +
    `no task's review covers it. ${REVIEW_STAYS} Ship a fix as a task of the epic, or finish the epic by a task that reviews it: ${wayOut(ctx, spec)}`
  );
}

/**
 * What stands in the way of finishing the epic of <ask.spec> from <ask.here>, or "". With gaps, the epic is finished only
 * by a task on <ask.here> whose class has a review; at the `ship` step a finishing task's own gates stand in front of the
 * epic's even with no gap, since its receipt is what says the whole epic was read, and with no finishing task's gates
 * asked only the finish's own paths may be staged. It runs on the first pass, before `finish/<spec>` is cut.
 */
export async function epicFinishRefusal(ctx: JigCtx, ask: EpicFinishAsk): Promise<string> {
  const finishing = finishingOf(ctx, ask);
  const gaps = await epicReviewGaps(ctx, ask.epic, ask.head, ask.baseRef, finishing);
  const gated = finishing !== "" && ask.step === "ship" && ask.finishing === undefined;
  if (gated) {
    const not = await finishingGates(ctx, finishing, ask);
    if (not !== "") return `${finishing} finishes ${ask.epic}, and its own gates come first: ${not}`;
  } else if (ask.step === "ship" && ask.finishing === undefined) {
    // No receipt holds the index here, and the ship commits it: only the finish's own paths may be staged.
    const not = await stagedRefusal(ctx, ask.spec);
    if (not !== "") return not;
  }
  return verdict(ctx, ask, finishing, gaps);
}

/** The epic's verdict over its gaps: "" when there is none or the finishing task's review covers them. */
function verdict(ctx: JigCtx, ask: EpicFinishAsk, finishing: string, gaps: EpicGaps): string {
  if (gaps.commits.length === 0) return "";
  if (finishing === "") return `${gapsText(ask.epic, gaps)}\n${REVIEW_STAYS}\n${wayOut(ctx, ask.spec)}`;
  if (hasReview(ctx, finishing)) return "";
  const cls = stateGet(ctx, finishing, "class");
  return (
    `${gapsText(ask.epic, gaps)}\n${REVIEW_STAYS}\n${finishing} finishes ${ask.epic}, but ${cls === "" ? "it has no class, so no code review in its route" : `its class ${cls} has no code review in its route`}, ` +
    `and the whole epic needs one: \`jig task set ${finishing} class T2\` (at T3, review it with jig-review, which records a review receipt), review the epic as jig-review says, and run this again.`
  );
}
