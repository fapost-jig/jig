// `jig task ship <id> --message-file <file> [--title <t>] [--body-file <file>] [--reviewer <login|name>]... [--draft]
// [--partial]` (task_ship in scripts/lib/task.sh): commit the task's change, push it, open its pull request and, at
// `merge`, merge it on green CI — as far as the git level allows (_task_ship_git_v), and only once its completion gates
// and the project's `hooks.ship` pass (adr-20260925-a-ship-refuses-before-it-sends). On the staging flow (git.flow
// staging, a task cut from the base branch) the pull request goes into the staging branch, the branch is held to the
// clean-branch rule before the commit, and at `merge` the ship lands as `jig task land` lands (core/task/land.ts); under
// `git.staging_land: external` no pull request is opened and CI lands what is pushed.
//
// The ship is cut into phases, as the landing is (core/task/land.ts): `shipArgs` reads the command line; `Shipment` runs `level`,
// `gates`, `message`, `commit`, `send` and `merge`, each taking the facts the one before settled, so a test of one phase starts
// from those facts (convention-test-layers). What the ship writes into the message and decides about a release's merge are
// pure functions of data: `shipMessage` and `releaseHold`.

import { deferOpenMinor } from "./ledger.ts";
import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import { gitFlowProblems } from "../doctor/doctor.ts";
import { baseRef, mergeBase, sha as gitSha, showPath } from "../git/refs.ts";
import { keepChange } from "../metrics/capture.ts";
import { markEnd } from "../metrics/marks.ts";
import { recordShip } from "../metrics/ships.ts";
import type { ShipOutcome } from "../metrics/ships.ts";
import { removeQuiet } from "../storage/taskfiles.ts";
import { makeTempFile } from "../storage/verify-files.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { beginStep } from "../runsteps.ts";
import type { RunStep } from "../runsteps.ts";
import { ForgeUnasked, Reviewers } from "../pr/reviewers.ts";
import { blockingFindings } from "../status/world.ts";
import { unmergedTasks } from "../spec/unmerged.ts";
import { FLOW_FIRST } from "../spec/finish.ts";
import { autoMerge, isAdopted, roundPr } from "./adopted.ts";
import { epicsCarried, fetchEpics, specOfEpic } from "../staging/epics.ts";
import { stagingInUse } from "../staging/parked.ts";
import { cacheEntryUrl, forgeCacheNote, readForgeCache } from "../staging/forgecache.ts";
import type { CacheEntry } from "../staging/forgecache.ts";
import { nowUtc, today } from "../clock.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { configValue } from "../storage/flat.ts";
import { isFile, putFile, readBytes, readText } from "../storage/taskwrite.ts";
import { shipBranchRefusal, shipGates, shipLevelRefusal } from "./actions.ts";
import { taskBase } from "./current.ts";
import { epicFinishRefusal } from "./epic-audit.ts";
import { runUnattended } from "./gate.ts";
import { gateHooks } from "./hooks.ts";
import { gitLevel, stateGet } from "./read.ts";
import { askedBefore, askReviewers } from "./prdo.ts";
import { receiptGateMessage } from "./receipt.ts";
import { notesRefusal, notesThrough, releaseRaise } from "./release.ts";
import type { Raise } from "./release.ts";
import { shipGit } from "./route.ts";
import { nobodyAnswers } from "./set.ts";
import { cleanBranchRefusal, Landing } from "./land.ts";
import { isBase, isOrWasBase, namedBase, promotionWords } from "./basebranch.ts";
import { differsCheck, differsNamed, differsTail, removedDiffering } from "../spec/differs.ts";
import type { CarriedEpic } from "../staging/epics.ts";
import {
  checkStaged,
  issueRef,
  issueSubject,
  deferredLines,
  deferredTail,
  leftOut,
  resumedDone,
  shipCommit,
  shippingBegin,
  shippingEnd,
  shipLeave,
  shortSha,
  stageTracked,
  stillOn,
  unstage,
  unverifiedNotice,
} from "./shipsteps.ts";
import type { Out } from "./shipsteps.ts";
import { routeEvidenceGate, routeEvidenceMissing } from "./signoff.ts";
import { taskUsage } from "./usage.ts";
import { guard, landState, rewriteState, stateSet, warn } from "./write.ts";
import type { Say } from "./write.ts";

const WHO = "task ship";

/** What the ship was asked for. */
export interface ShipArgs {
  readonly id: string;
  readonly messageFile: string;
  readonly title: string;
  readonly bodyFile: string;
  readonly reviewers: readonly string[];
  readonly draft: boolean;
  readonly partial: boolean;
}

/**
 * The arguments of `jig task ship <id> --message-file <file> ...` (`parse` of bash's `task_ship`): refused when the id is
 * missing, an option has no value or is unknown, the message file is not given or is not a file, or the body file is not one.
 */
export function shipArgs(args: readonly string[], cwd: string): ShipArgs {
  if (args.length < 1) throw die((taskUsage("ship") as string).replace(/\n+$/, ""));
  const id = args[0] as string;
  let messageFile = "";
  let hasMessage = false;
  let title = "";
  let bodyFile = "";
  let draft = false;
  let partial = false;
  const reviewers: string[] = [];
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw die(`task ship: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    switch (a) {
      case "--reviewer":
        reviewers.push(value());
        break;
      case "--draft":
        draft = true;
        i++;
        break;
      case "--partial":
        partial = true;
        i++;
        break;
      case "--message-file":
        hasMessage = true;
        messageFile = value();
        break;
      case "--title":
        title = value();
        break;
      case "--body-file":
        bodyFile = value();
        break;
      default:
        throw die(`task ship: unknown argument: ${a}`);
    }
  }
  if (!hasMessage) throw die("task ship: --message-file is required");
  const here = (f: string): string => (f === "" || paths.isAbsolute(f) ? f : paths.join(cwd, f));
  if (!isFile(here(messageFile))) throw die(`task ship: --message-file: no such file: ${messageFile}`);
  if (bodyFile !== "" && !isFile(here(bodyFile))) throw die(`task ship: --body-file: no such file: ${bodyFile}`);
  return { id, messageFile, title, bodyFile, reviewers, draft, partial };
}

/** A temporary file the ship writes (a copy of the message or the body), removed when the ship ends. */
export class Temps {
  private readonly made: string[] = [];
  private readonly dir: string;
  constructor(env: Readonly<Record<string, string | undefined>>) {
    this.dir = bashTempDir(env).replace(/\/+$/, "") || "/";
  }
  file(prefix: string, data: Buffer): string {
    const f = makeTempFile(this.dir, prefix);
    if (f === undefined) throw die("task ship: cannot make a temporary file");
    this.made.push(f);
    putFile(f, data, `${f}.tmp`);
    return f;
  }
  clean(): void {
    for (const f of this.made) removeQuiet(f);
  }
}

/** The bytes of a file the ship reads, by its name as given (relative to where the command runs). */
export function bytesOf(cwd: string, f: string): Buffer {
  return readBytes(paths.isAbsolute(f) ? f : paths.join(cwd, f)) ?? Buffer.alloc(0);
}

/** `head -n 1`: the first line, without its newline. */
export function firstLine(b: Buffer): string {
  const s = b.toString("latin1");
  const i = s.indexOf("\n");
  return i < 0 ? s : s.slice(0, i);
}

/** `tail -n +2`: everything after the first line. */
export function afterFirst(b: Buffer): Buffer {
  const i = b.indexOf(0x0a);
  return i < 0 ? Buffer.alloc(0) : b.subarray(i + 1);
}

/** `grep -q '^<prefix>'` on the file's lines. */
function hasLine(b: Buffer, re: RegExp): boolean {
  return b.toString("latin1").split("\n").some((l) => re.test(l));
}

/** `IFS=$'\t' read -r a b c d`: tabs are IFS whitespace, so runs of them are one separator; the last field takes the rest. */
function readTabs(line: string, n: number): string[] {
  let rest = line.replace(/^\t+/, "");
  const out: string[] = [];
  for (let k = 0; k < n - 1; k++) {
    const i = rest.indexOf("\t");
    if (i < 0) {
      out.push(rest);
      rest = "";
      continue;
    }
    out.push(rest.slice(0, i));
    rest = rest.slice(i).replace(/^\t+/, "");
  }
  out.push(rest.replace(/\t+$/, ""));
  return out;
}

/** `_task_ship_flow_at <ref>`: the flow and staging branch the config committed at <ref> names; undefined when it has none. */
async function flowAt(ctx: JigCtx, ref: string): Promise<{ flow: string; staging: string } | undefined> {
  const t = await showPath(ctx, ref, ".ai/config.yaml");
  if (t === undefined) return undefined;
  const flow = configValue(t, "git.flow") || "direct";
  const staging = flow === "staging" ? (configValue(t, "git.staging_branch") ?? "") : "";
  return { flow, staging };
}

/** Why the forge does not answer, when that is known before it is asked (" (gh is not signed in: ...)"); "" when it is not. */
async function notAsked(forge: Forge): Promise<string> {
  try {
    return (await forge.forgeKind()) === "none" ? ` (${await forge.noneWhy()})` : "";
  } catch {
    return "";
  }
}

/**
 * `_task_ship_flow_agrees <base> <flow> <staging> <who> [own]`: refuse when the base names another flow than this
 * checkout, unless with `own` the task made the difference itself; true when it did.
 */
export async function flowAgrees(ctx: JigCtx, base: string, flow: string, staging0: string, who = WHO, own = true): Promise<boolean> {
  const ref = await baseRef(ctx, base);
  if (ref === "") return false;
  const at = await flowAt(ctx, ref);
  if (at === undefined) return false;
  const staging = flow === "staging" ? staging0 : "";
  if (at.flow === flow && at.staging === staging) return false;
  const mb = own ? await mergeBase(ctx, "HEAD", ref) : "";
  if (mb !== "") {
    const own = (await flowAt(ctx, mb)) ?? { flow: "direct", staging: "" };
    if (own.flow === at.flow && own.staging === at.staging) return true;
  }
  throw die(
    `${who}: the git flow here is not the one ${base} has:\n  here: git.flow: ${flow}${staging !== "" ? `, git.staging_branch: ${staging}` : ""}\n  ${base}: git.flow: ${at.flow}${at.staging !== "" ? `, git.staging_branch: ${at.staging}` : ""}\nNothing was committed. Merge ${base} into the task branch first (git merge ${ref.replace(/^refs\/remotes\//, "")}), then run again.`,
  );
}

/**
 * What binds every ship, a round's too, before it is sent anywhere: a git flow with a fault refuses, and so does one that is not
 * the flow <base> has now. True when the task itself made the difference.
 */
async function flowChecked(ctx: JigCtx, forge: Forge, level: string, base: string): Promise<boolean> {
  const problems = await gitFlowProblems(ctx);
  if (problems.length > 0) {
    throw die(`task ship: the project's git flow cannot be shipped through:\n${problems.join("\n")}\nNothing was committed. Fix it in .ai/config.yaml (jig doctor names the same) and run again.`);
  }
  if (level === "pr" || level === "merge") await forge.fetchBranches(WHO, [base]);
  return flowAgrees(ctx, base, cfg(ctx, ctx.keys, "git.flow", "direct"), cfg(ctx, ctx.keys, "git.staging_branch", ""));
}

/** Where a round's pull request goes, when that keeps a ship from merging it: the staging branch, or the base branch past it. */
type RoundInto = "staging" | "promotion" | "";

/**
 * Where a round's pull request into <base> goes. The staging branch is the one this checkout names or the one the base branch
 * has now, whichever the round's own branch says of the flow or of the base branch's name; a promotion is one into the base
 * branch on the staging flow, unless it is the one that changes the flow. The flow is checked as any task's is, against the
 * base branch in both cases.
 */
async function roundInto(ctx: JigCtx, forge: Forge, level: string, branch: string, base: string, fork: string): Promise<RoundInto> {
  const mine = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const def = await namedBase(ctx, base);
  // The base branch's name as <base> has it and as this checkout has it: the same one but for a rename.
  const past = await isOrWasBase(ctx, base, fork);
  const names = [...new Set([def, mine, ...(past ? [base] : [])])];
  if (level !== "commit") await forge.fetchBranches(WHO, names);
  const here = await stagingInUse(ctx);
  let named = false;
  for (const name of names) {
    const ref = await baseRef(ctx, name);
    if (ref !== "" && (await flowAt(ctx, ref))?.staging === base) named = true;
  }
  const staging = base !== def && (base === here || named);
  const changesFlow = await flowChecked(ctx, forge, level, staging ? def : base);
  // On the staging flow a push alone brings the fixes into the base branch, unseen by staging, while a pull request of this
  // branch into it has the forge's auto-merge on, whichever pull request the round itself is on.
  if (level !== "commit" && (staging || (here !== undefined && !changesFlow))) {
    await autoMergeOff(forge, branch, names, "fixes", "Switch auto-merge off there, or take the fixes through a task that lands on staging.");
  }
  if (staging) return "staging";
  return !changesFlow && here !== undefined && past ? "promotion" : "";
}

/**
 * Refuse while auto-merge is on, or not known to be off, for the pull request of <branch> into one of <mains>: a push alone
 * would let the forge merge <what> past staging. <off> is what to do when it is on.
 */
async function autoMergeOff(forge: Forge, branch: string, mains: readonly string[], what: string, off: string): Promise<void> {
  for (const main of mains) {
    const auto = await autoMerge(forge, branch, main);
    if (auto === "off") continue;
    const why = auto === "on" ? `auto-merge is on for the pull request of ${branch} into ${main}` : `the forge did not say whether auto-merge is on for a pull request of ${branch} into ${main}${await notAsked(forge)}`;
    throw die(`task ship: ${why}, and a push would let the forge merge ${what} staging has not seen.\nNothing was committed. ${auto === "on" ? off : "Run again when it answers."}`);
  }
}

/**
 * Refuse a task that goes into the base branch, past staging, while it carries an epic: <why> is what of the task sends it
 * there, <alone> what to do about the epic it is given.
 */
async function epicPast(ctx: JigCtx, forge: Forge, id: string, level: string, base: string, why: string, alone: (epic: string) => string): Promise<void> {
  const failed = level !== "commit" && (await forge.hasOrigin()) ? await fetchEpics(forge) : "";
  if (failed !== "") throw die(`task ship: could not fetch the epic branches from origin, so whether ${id} carries one cannot be told.\nNothing was committed. Run again.\n${failed}`);
  const merging = await gitSha(ctx, "MERGE_HEAD");
  const epic = (await epicsCarried(ctx, ["HEAD", ...(merging === "" ? [] : [merging])], await baseRef(ctx, base)))[0];
  if (epic !== undefined) throw die(`task ship: ${id} carries ${epic.name} and ${why}, which would take the epic past staging.\nNothing was committed. ${alone(epic.name)}`);
}

/**
 * `_task_ship_flow_v <id> <level> <base>`: where the project's git flow sends the pull request — the staging branch and
 * `git.staging_land`, or both "" when it goes into its base as it always did: the direct flow, a task that changes the
 * flow itself and a task cut from another branch than the base branch. On the staging flow a task that changes the base
 * branch's name, or was started before it was changed, goes into its base too, as a promotion whose merge is the human's
 * (`into`); with an epic along it is refused.
 */
async function shipFlow(ctx: JigCtx, forge: Forge, id: string, level: string, base: string, out: Out): Promise<{ staging: string; land: string; into?: RoundInto }> {
  const none = { staging: "", land: "" };
  const changesFlow = await flowChecked(ctx, forge, level, base);
  const fork = stateGet(ctx, id, "base_commit");
  const mine = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
  const branch = cfg(ctx, ctx.keys, "git.staging_branch", "");
  if (changesFlow) {
    // Straight into the base, as only the change of the flow itself may go: never with an epic along.
    if (await isOrWasBase(ctx, base, fork)) await epicPast(ctx, forge, id, level, base, "changes the git flow", () => FLOW_FIRST);
    out(`task ship: ${id} changes the git flow; its pull request goes into ${base}, as on the direct flow\n`);
    return none;
  }
  if (flow !== "staging") return none;
  if (!(await isOrWasBase(ctx, base, fork))) {
    out(`task ship: ${id} is cut from ${base}, not the base branch; the staging flow does not apply to it, so it ships into ${base}\n`);
    return none;
  }
  // This checkout calls another branch the base branch than <base> does: the task renames it, or it was renamed since.
  if (base !== mine) {
    const renames = await isBase(ctx, base);
    const alone = (epic: string): string =>
      `${renames ? "Change git.base_branch in a task of its own, cut from the base branch. " : ""}The epic reaches the new base branch with its finishing task, through staging, not with ${id}: once the new base branch is on origin and merged into ${epic}, check it out and run jig task new <new-id>, write \`Spec: .ai/specs/${specOfEpic(epic)}/\` in its task.md, run jig task start <new-id> --finish-epic, and on its branch jig spec epic ${specOfEpic(epic)} --finish, then ship it. Commits of ${id}'s own go into another task of the new base branch.`;
    await epicPast(ctx, forge, id, level, base, renames ? "changes git.base_branch" : `was started when ${base} was the base branch`, alone);
    // A push alone would reach <base> through a pull request that is already open, with the forge to merge it.
    if (level !== "commit") await autoMergeOff(forge, stateGet(ctx, id, "branch"), [...new Set([base, mine])], "changes", "Switch auto-merge off there and run again.");
    const what = renames ? "changes git.base_branch" : `was started when ${base} was the base branch, which is ${mine} now`;
    out(`task ship: ${id} ${what}; its pull request goes into ${base}, and merging it there is the human's\n`);
    return { ...none, into: "promotion" };
  }
  const land = cfg(ctx, ctx.keys, "git.staging_land", "pr");
  if (level === "pr" || level === "merge") {
    if (land === "pr") await forge.fetchBranches(WHO, [branch]);
    if (land === "pr" && (await baseRef(ctx, branch)) === "") {
      throw die(
        `task ship: the staging branch ${branch} is neither here nor on origin, so there is nothing to open the pull request into.\nNothing was committed. Fetch it, or create it on origin, and run again.`,
      );
    }
  }
  return { staging: branch, land };
}

/**
 * `_task_ship_foreign_pr <branch> <staging>`: refuse when <branch> already has an open pull request into another branch
 * than <staging>. With no forge, or one that cannot answer, the ship goes on.
 */
async function foreignPr(forge: Forge, branch: string, staging: string): Promise<void> {
  // The forge is asked here, and once more for the rows (`_task_branch_pr_rows`), as bash asks it.
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    return;
  }
  if (kind === "github" && !(await forge.ghResolve())) return;
  const rows = await forge.branchPrRows(branch, "open");
  if (rows === undefined) return;
  let found = "";
  for (const row of rows) {
    const [target = "", url = ""] = readTabs(row, 3);
    if (target === "" || target === staging) continue;
    found += `\n  ${url} (into ${target})`;
  }
  if (found !== "") {
    throw die(
      `task ship: ${branch} already has an open pull request into another branch than ${staging}:${found}\nIn the staging flow its pull request goes into ${staging}. Close that pull request, or retarget it to ${staging}, and run again.`,
    );
  }
}

/** `_task_ship_reviewers <level>`: the reviewers named, resolved to logins; "" and said where no pull request is opened. */
async function shipReviewers(ctx: JigCtx, forge: Forge, named: readonly string[], staging: string, land: string, level: string, out: Out, err: Say): Promise<string> {
  const unused = (why: string): string => {
    out(`task ship: --reviewer: nobody was asked for a review: ${why}\n`);
    return "";
  };
  if (staging !== "" && land === "external") return unused("git.staging_land is external, so no pull request is opened");
  if (level !== "pr" && level !== "merge") return unused("this ship opens no pull request at this level");
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    kind = "";
  }
  if (kind !== "github" && kind !== "gitlab") return unused("no forge available, so the pull request is the human's");
  const rv = new Reviewers(ctx, ctx.root, err, forge);
  let self: string;
  try {
    self = await rv.self();
  } catch (e) {
    if (!(e instanceof ForgeUnasked)) throw e;
    throw die(`task ship: --reviewer: the forge could not say which account opens the pull request: ${e.message}\nNothing was sent; the commit is on this machine, and running this again goes on from it.`);
  }
  const seen: string[] = [];
  for (const arg of named) {
    const login = await rv.resolve(WHO, arg, self);
    if (login === self) {
      out(`task ship: --reviewer ${arg}: ${login} opens the pull request, and its author is not asked to review it\n`);
      continue;
    }
    if (seen.includes(login)) continue;
    seen.push(login);
    if (arg !== login && arg !== `@${login}`) out(`task ship: --reviewer ${arg}: ${login}\n`);
  }
  return seen.join(",");
}

/** `jig task ship` in its text form; the exit status (3: the human takes the next git step). */
export async function taskShip(ctx: JigCtx, args: readonly string[], cwd: string, out: Out, err: Say): Promise<number> {
  const a = shipArgs(args, cwd);
  const temps = new Temps(ctx.env);
  try {
    return await new Shipment(ctx, a, cwd, temps, out, err).run();
  } finally {
    temps.clean();
  }
}

/** A ship defers each P2 or P3 still open and names them. */
async function deferMinor(ctx: JigCtx, id: string, out: Out, err: Say): Promise<void> {
  const ids = await deferOpenMinor(ctx, id, err);
  if (ids.length > 0) out(`task ship: deferred ${ids.join(" ")}\n`);
}

/** The git level a ship works at: `agent.git` (or `agent.git_staging`), and the key it was read from. */
export interface ShipLevel {
  readonly level: string;
  readonly key: string;
}

/** What the gates settle and the phases after them go on: where the ship sends, and what it ships. */
export interface ShipFacts {
  readonly id: string;
  readonly level: string;
  readonly key: string;
  readonly branch: string;
  readonly base: string;
  /** The staging branch the pull request goes into on the staging flow; "" on the direct flow. */
  readonly staging: string;
  /** `git.staging_land` on the staging flow; "" on the direct flow. */
  readonly land: string;
  /** For a round, or a task that renames the base branch, where its pull request goes when a ship never merges it there. */
  readonly into?: RoundInto;
  /** The epics this branch finishes on the staging flow, as git tells them. */
  readonly epics?: readonly CarriedEpic[];
}

/** The message, the pull request's title and body as the ship commits and sends them: the files are the ship's own copies when it changed them. */
export interface ShipMessage {
  readonly messageFile: string;
  readonly bodyFile: string;
  readonly title: string;
  /** `notes_through` of the task: the commit a release's notes describe; "" when none. */
  readonly through: string;
  /** Whether decisions that differ from the request were added to the text. */
  readonly differs?: boolean;
}

/** What the send phase left for the merge: the pull request, where it goes, and a release's hold. */
export interface ShipSent {
  readonly url: string;
  readonly prBase: string;
  readonly raise: Raise | undefined;
  readonly hold: string;
  /** Reviewers named for a pull request already open whom the forge was not seen to ask. */
  readonly unasked?: readonly string[];
}

/** A phase that ended the ship with this exit status. */
export interface ShipStop {
  readonly rc: number;
}

/** What `shipMessage` takes: the bytes of the message and the body as the person wrote them, and the facts that name more in them. */
export interface MessageIn {
  readonly message: Buffer;
  /** The body file's bytes; undefined when none was given (the body is then the message's rest). */
  readonly body: Buffer | undefined;
  readonly title: string;
  /** The task's tracker issue; "" when none. */
  readonly issue: string;
  /** The issue references of the tasks this one absorbed. */
  readonly absorbed: readonly string[];
  /** The hooks a person waived for this task. */
  readonly waivers: readonly { readonly gate: string; readonly path: string; readonly reason: string }[];
  /** The `Deferred findings:` lines. */
  readonly deferred: readonly string[];
  /** The decisions of the finished epic's spec that differ from the request; [] when no epic is finished. */
  readonly differing: readonly string[];
  /** `notes_through`; "" when none. */
  readonly through: string;
}

/** What `shipMessage` makes: the new bytes, the lines the ship says, and whether the notes trailer was added (its line names a short sha, said by the caller). */
export interface MessageOut {
  readonly message: Buffer;
  readonly body: Buffer | undefined;
  readonly title: string;
  readonly says: readonly string[];
  readonly notes: boolean;
  /** Whether decisions that differ from the request were added. */
  readonly differs?: boolean;
}

/**
 * The message and the body of the ship, with what the commit and the pull request name in them, each appended once: the
 * tracker issue in the first line and in the title, the issues of the absorbed tasks, the hooks waived, the findings left
 * for later and the commit a release's notes describe. A line a person already wrote (`Absorbs:`, `Hook waivers:`,
 * `Deferred findings:`, the trailer) is not written a second time. Bytes in, bytes out (`_task_ship_*` of task.sh).
 */
export function shipMessage(i: MessageIn): MessageOut {
  let message = i.message;
  let body = i.body;
  let title = i.title;
  const says: string[] = [];

  // The tracker issue into the commit's first line and the pull request's title.
  if (i.issue !== "") {
    const subject = firstLine(message);
    const named = issueSubject(subject, i.issue);
    if (named !== subject) {
      message = Buffer.concat([Buffer.from(`${named}\n`, "latin1"), afterFirst(message)]);
      says.push(`task ship: issue ${i.issue} added to the message's first line\n`);
    }
    if (title !== "") title = issueSubject(title, i.issue);
  }

  // The issues of the tasks this one absorbed, named once at the end of the commit and of the body.
  if (i.absorbed.length > 0 && !hasLine(message, /^Absorbs: /)) {
    const tail = Buffer.from(`\nAbsorbs: ${i.absorbed.join(", ")}\n`, "utf8");
    message = Buffer.concat([message, tail]);
    if (body !== undefined && !hasLine(body, /^Absorbs: /)) body = Buffer.concat([body, tail]);
    says.push(`task ship: absorbed issues named: ${i.absorbed.join(", ")}\n`);
  }

  // The hooks a person waived for this task, named in the commit and in the body.
  if (i.waivers.length > 0) {
    const block = i.waivers.map((w) => `- hooks.${w.gate} ${w.path}: ${w.reason}\n`).join("");
    const tail = Buffer.from(`\nHook waivers:\n${block}`, "utf8");
    if (!hasLine(message, /^Hook waivers:/)) message = Buffer.concat([message, tail]);
    if (body !== undefined && !hasLine(body, /^Hook waivers:/)) body = Buffer.concat([body, tail]);
    says.push(`task ship: hook waivers named: ${i.waivers.length}\n`);
  }

  // Only a P0 or P1 blocks (adr-20261217-only-p0-and-p1-block-a-ship): the findings left for later are named in the commit and in the body.
  if (i.deferred.length > 0) {
    if (!hasLine(message, /^Deferred findings:/)) message = Buffer.concat([message, deferredTail(i.deferred, message)]);
    if (body !== undefined && !hasLine(body, /^Deferred findings:/)) body = Buffer.concat([body, deferredTail(i.deferred, body)]);
    says.push(`task ship: deferred findings named: ${i.deferred.length}\n`);
  }

  // The decisions of a finished epic's spec that differ from the request, each line the text does not hold yet.
  let differs = false;
  if (i.differing.length > 0) {
    let count = 0;
    const added = (of: Buffer): Buffer => {
      const tail = differsTail(i.differing, of.toString("utf8"));
      count = Math.max(count, differsNamed(tail));
      return tail === "" ? of : Buffer.concat([of, Buffer.from(tail, "utf8")]);
    };
    message = added(message);
    if (body !== undefined) body = added(body);
    differs = count > 0;
    if (differs) says.push(`task ship: decisions that differ from the request named: ${count}\n`);
  }

  // The commit a release's notes were checked up to, as a trailer.
  let notes = false;
  if (i.through !== "" && !hasLine(message, new RegExp(`^Release-Notes-Through: ${i.through}$`))) {
    message = Buffer.concat([message, Buffer.from(`\nRelease-Notes-Through: ${i.through}\n`, "latin1")]);
    notes = true;
  }
  return { message, body, title, says, notes, differs };
}

/** What a release does at the merge: why it is held (the words after `not merged:`), whether its pull request is a draft, and the line a human's body starts with. */
export interface ReleaseHold {
  readonly hold: string;
  readonly prDraft: boolean;
  /** The text put before the pull request's body for a human to see first; "" for none. */
  readonly humanBody: string;
}

/**
 * Whether a release's merge is held for a person (adr-20261026-a-task-that-raises-the-version-is-a-release): outside an
 * unattended run it is the human's, so it is under `release.merge` human, and a major release is a draft that asks for a
 * human. Only a ship at `merge` that is not a draft and raises the version holds anything.
 */
export function releaseHold(o: { raise: Raise | undefined; level: string; draft: boolean; nobodyAnswers: boolean; releaseMerge: string }): ReleaseHold {
  const none: ReleaseHold = { hold: "", prDraft: o.draft, humanBody: "" };
  if (o.raise === undefined || o.level !== "merge" || o.draft) return none;
  if (!o.nobodyAnswers) return { ...none, hold: "this change raises the version; outside an unattended run a release's merge is the human's" };
  if (o.releaseMerge !== "agent") return { ...none, hold: "release.merge is human in this clone; the release's merge is the person's" };
  if (o.raise.level === "major") return { hold: "a major release needs a human; the pull request is a draft", prDraft: true, humanBody: "Needs a human: major release?\n\n" };
  return none;
}

/**
 * What a ship tells the metrics store about itself (core/metrics/ships.ts). The phases set it as the ship goes: `committed` and
 * `level` once the commit is past, `head` once the commits are checked, `url` and `outcome` (with its `code`) right before each
 * return after the commit. A ship cut short by an exception after its commit keeps `failed`, unless it already merged or landed.
 */
export interface ShipTrail {
  committed: boolean;
  level: string;
  head: string;
  url: string;
  outcome: ShipOutcome;
  code: string;
}

/**
 * One `jig task ship`, in the phases it goes through one after the other; what each decides is its own method's
 * (convention-test-layers). A phase takes the facts the one before settled, and either ends the ship with an exit status
 * (`ShipStop`) or hands on its own. The order of the refusals and of the writes is the order of the phases.
 */
export class Shipment {
  private readonly ctx: JigCtx;
  private readonly a: ShipArgs;
  private readonly cwd: string;
  private readonly temps: Temps;
  private readonly out: Out;
  private readonly err: Say;
  /** The forge the ship asks, as the clone's account; a test hands in its own. */
  readonly forge: Forge;
  /** What the ship has told the metrics store about itself so far; written once, when the ship ends after its commit. */
  readonly trail: ShipTrail = { committed: false, level: "", head: "", url: "", outcome: "failed", code: "" };
  /** Where the ship is, for who watches the clone; a phase that a test calls by itself tells nothing. */
  private step: RunStep | undefined;

  constructor(ctx: JigCtx, a: ShipArgs, cwd: string, temps: Temps, out: Out, err: Say, forge: Forge = new Forge(ctx, { at: undefined }, err)) {
    this.ctx = ctx;
    this.a = a;
    this.cwd = cwd;
    this.temps = temps;
    this.out = out;
    this.err = err;
    this.forge = forge;
  }

  /** The phases of one ship, and the line it leaves in the metrics store once it got past its commit; the exit status. */
  async run(): Promise<number> {
    const from = nowUtc(this.ctx.clock);
    const trail = this.trail;
    try {
      return await this.phases();
    } catch (e) {
      // Cut short after the commit: what a merge or a landing already did stands, whatever came after it.
      if (trail.outcome !== "merged" && trail.outcome !== "landed") {
        trail.outcome = "failed";
        trail.code = "";
      }
      throw e;
    } finally {
      this.step?.end();
      // The line is never the ship's failure: recordShip swallows its own.
      if (trail.committed) {
        await recordShip(this.ctx, this.a.id, { from, level: trail.level, draft: this.a.draft, pr_url: trail.url === "" ? null : trail.url, head: trail.head === "" ? null : trail.head, outcome: trail.outcome, code: trail.code === "" ? null : trail.code });
      }
    }
  }

  private async phases(): Promise<number> {
    const lv = await this.level();
    if ("rc" in lv) return lv.rc;
    this.step = beginStep(this.ctx, "jig task ship", this.a.id);
    this.step.step("checks that the task may ship");
    const f = await this.gates(lv);
    if ("rc" in f) return f.rc;
    const m = await this.message(f);
    this.step.step("commits");
    await this.commit(f, m);
    const s = await this.send(f, m);
    if ("rc" in s) return s.rc;
    return this.merge(f, s);
  }

  private get inputs(): string[] {
    return [this.a.messageFile, this.a.bodyFile].map((f) => (f === "" || paths.isAbsolute(f) ? f : paths.join(this.cwd, f)));
  }

  /**
   * The level first, before anything else changes: the task, the epic it finishes, the git level the clone allows
   * (`_task_ship_git_v`, `_task_ship_level_refusal`; the head of `task_ship` of scripts/lib/task.sh). At `none` the ship is
   * done as far as parking goes once the completion gates pass: the refusal goes to stderr and the exit status is 3.
   */
  async level(): Promise<ShipLevel | ShipStop> {
    const ctx = this.ctx;
    const id = this.a.id;
    const draft = this.a.draft;
    if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
    await guard(ctx, id, WHO);
    // On the direct flow the epic is shipped by `jig spec ship` from the finishing task's branch, which checks this task's gates.
    const finishes = stateGet(ctx, id, "finishes_epic");
    if (finishes !== "" && cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") {
      throw die(`task ship: ${id} finishes ${finishes}; on the direct flow an epic ships with \`jig spec ship ${finishes.replace(/^epic\//, "")}\` from this branch; it checks this task's gates.\nNothing was committed.`);
    }
    let g = await shipGit(ctx, id);
    // Where a round's pull request goes decides its git level, so it is asked before the level is taken.
    if (g.ok && isAdopted(ctx, id) && (g.level === "push" || g.level === "pr" || g.level === "merge") && (await this.roundBase(g.level))) g = await shipGit(ctx, id);
    const refusal = await shipLevelRefusal(ctx, id);
    if (!g.ok) throw die(refusal);
    if (g.level === "none") {
      const gates = await shipGates(ctx, id, draft);
      if (gates === "") {
        if (!draft) await gateHooks(ctx, id, "ship", WHO, this.err);
        if (!draft) await deferMinor(ctx, id, this.out, this.err);
        await resumedDone(ctx, id, draft, "", this.err);
      } else this.stillResumed(id, gates);
      this.err(`${refusal}\n`);
      return { rc: 3 };
    }
    return { level: g.level, key: g.key };
  }

  /**
   * The open pull request a round is on, before anything is committed: a base it records wrongly is corrected, in both keys and
   * one write (true when it was). With no open one there is nothing to ship into, and a ship of a round creates none.
   */
  private async roundBase(level: string): Promise<boolean> {
    const ctx = this.ctx;
    const id = this.a.id;
    const branch = stateGet(ctx, id, "branch");
    const into = stateGet(ctx, id, "pr_into");
    const base = stateGet(ctx, id, "base_branch");
    const pr = await roundPr(this.forge, branch, into || taskBase(ctx, id));
    if (pr.kind === "merged") {
      throw die(`task ship: ${branch} has no open pull request and a merged one: its pull request is merged, so there is no round to ship, and nothing was committed.\nClose the task with \`jig task set ${id} status consolidated\`.`);
    }
    if (pr.kind === "none") throw die(`task ship: ${branch} has no open pull request, and a round goes into a pull request that is open; nothing was committed.\nOpen or reopen it, then run again.`);
    if (pr.kind === "unasked" && level !== "push") throw die(`task ship: the forge could not say which pull request ${branch} is on${await notAsked(this.forge)}, so nothing was committed. Run again when it answers.`);
    if (pr.kind !== "open" || (pr.base === taskBase(ctx, id) && (into === "" || into === pr.base))) return false;
    const day = today(ctx.clock);
    landState(ctx, id, (t) => stateSet(stateSet(t, "base_branch", pr.base, day), "pr_into", pr.base, day), this.err, WHO);
    this.out(`task ship: the pull request of ${branch} goes into ${pr.base}, not ${into || base || "the base branch"}; recorded\n`);
    return true;
  }

  /**
   * Why a ship at `merge` leaves a round's pull request open, or "": it goes into the staging branch, which is landed past
   * `git.staging_review`; on the staging flow it goes into the base branch, as a promotion does, with work staging has not seen;
   * or it is the final pull request of an epic, which a human merges with a merge commit.
   */
  private async roundHold(f: ShipFacts): Promise<string> {
    const ctx = this.ctx;
    if (f.into === "staging") return `the pull request goes into the staging branch ${f.base}; landing it there is the human's`;
    const final = "this is an epic's final pull request; a human merges it, with a merge commit";
    if (f.branch.startsWith("finish/")) return final;
    // A finishing task's own branch: it carries the epic whose spec the base still has.
    if ((await this.forge.hasOrigin()) && (await fetchEpics(this.forge)) !== "") return `the epic branches could not be fetched from origin, so whether ${f.branch} carries one cannot be told`;
    const bref = await baseRef(ctx, f.base);
    if (bref !== "" && (await epicsCarried(ctx, ["HEAD"], bref)).length > 0) return final;
    if (f.into === "promotion") return promotionWords(f.base);
    return "";
  }

  /** A ship at `none` whose gates did not pass says so of a task taken back for a fix: it is not parked again until they do. */
  private stillResumed(id: string, gates: string): void {
    if (stateGet(this.ctx, id, "park_resumed_at") === "") return;
    this.err(`${gates}\ntask ship: ${id} stays taken back for a fix until this passes\n`);
  }

  /**
   * What is refused before anything is committed: the completion gates, the route's evidence, the branch, the hooks of
   * `hooks.ship`, the project's git flow (and, on the staging flow, a pull request already open into another branch and
   * the clean-branch rule): the middle of `task_ship` with `_task_ship_flow_v`, `_task_ship_foreign_pr` and
   * `land_clean_branch_refusal`. Hands on where the ship sends.
   */
  async gates(lv: ShipLevel): Promise<ShipFacts | ShipStop> {
    const ctx = this.ctx;
    const id = this.a.id;
    const draft = this.a.draft;
    const forge = this.forge;
    const out = this.out;
    const err = this.err;
    let { level, key } = lv;

    const gates = await shipGates(ctx, id, draft);
    if (gates !== "") throw die(gates);
    if (!draft) await routeEvidenceGate(ctx, id, "consolidate", WHO, err);

    const branchRefusal = shipBranchRefusal(ctx, id);
    if (branchRefusal !== "") throw die(branchRefusal);
    const branch = stateGet(ctx, id, "branch");
    const adopted = isAdopted(ctx, id);
    // A round on an existing branch sends to the pull request that branch already has: its recorded base, never the staging branch.
    const base = adopted ? stateGet(ctx, id, "pr_into") || taskBase(ctx, id) : taskBase(ctx, id);
    const cr = await git(ctx, ctx.root, ["symbolic-ref", "--short", "HEAD"]);
    const cur = cr.code === 0 ? text(cr.stdout).replace(/\n+$/, "") : "detached";
    if (cur !== branch) throw die(`task ship: current branch is ${cur}, but ${id} is on ${branch}; switch branches first`);
    if (!draft) await gateHooks(ctx, id, "ship", WHO, err);

    let into: RoundInto = "";
    if (adopted) {
      // Against the base as origin has it now, not as this clone last saw it.
      await forge.fetchBranches(WHO, [base]);
      const bref = await baseRef(ctx, base);
      if (bref !== "" && (await git(ctx, ctx.root, ["merge-base", "--is-ancestor", "HEAD", bref])).code === 0) {
        throw die(`task ship: ${branch} is already in ${base}: its pull request is merged, so there is no round to ship.\nNothing was committed. Close the task with \`jig task set ${id} status consolidated\`.`);
      }
      into = await roundInto(ctx, forge, level, branch, base, stateGet(ctx, id, "base_commit"));
      out(`task ship: ${id} is a round on ${branch}; it ships into ${base}, where the pull request of that branch is\n`);
    }
    let flow: { staging: string; land: string; into?: RoundInto } = adopted ? { staging: "", land: "", into } : await shipFlow(ctx, forge, id, level, base, out);
    if (!adopted && flow.staging === "" && key === "agent.git_staging") {
      // The level was read as the staging branch's before the flow was known; a task that changes the flow goes into its
      // base, which answers to agent.git.
      level = cfg(ctx, ctx.keys, "agent.git", "none");
      key = "agent.git";
      if (!gitLevel(level)) throw die(`task ship: invalid agent.git: ${level} (expected none|commit|push|pr|merge)`);
      if (level === "none") {
        const again = await shipGates(ctx, id, draft);
        if (again === "") await resumedDone(ctx, id, draft, "", err);
        else this.stillResumed(id, again);
        err("task ship: agent.git is none in this clone; the human commits\n");
        return { rc: 3 };
      }
      flow = await shipFlow(ctx, forge, id, level, base, out);
      if (flow.staging !== "") throw die(`task ship: the git flow ${base} has on origin changed between two reads; nothing was committed. Run again.`);
    }
    const { staging, land } = flow;
    into = flow.into ?? "";
    // An open pull request into another branch is refused here, before the commit: the push would add this commit to it.
    if (staging !== "" && land === "pr" && (level === "pr" || level === "merge")) await foreignPr(forge, branch, staging);
    // The clean-branch rule, at every level and before the commit, on the staging branch as origin has it now.
    let epics: CarriedEpic[] = [];
    if (staging !== "") {
      await forge.originAccount(WHO, "read");
      const failed = await forge.fetchFresh([staging]);
      if (failed !== "") {
        throw die(`task ship: could not fetch ${failed} from origin; whether ${branch} carries ${staging} cannot be told without it.\nNothing was committed. Fetch it (or create it on origin) and run again.`);
      }
      const noEpics = await fetchEpics(forge);
      if (noEpics !== "") throw die(`task ship: could not fetch the epic branches from origin, so whether ${branch} carries one cannot be told.\nNothing was committed. Run again.\n${noEpics}`);
      epics = await cleanBranchRefusal(ctx, WHO, id, "HEAD", base, staging);
      for (const e of epics) {
        out(`task ship: ${id} finishes ${e.name}; it reaches ${base} through ${staging}, as one task\n`);
        const left = await unmergedTasks(ctx, e.name);
        if (left.length > 0) out(`task ship: warning: by git's history, task(s) cut from ${e.name} are not in it: ${left.join(" ")}. A squash reads so too; make sure none is left behind\n`);
        // The epic reaches staging over work a route reviewed, or over this task's review of all of it.
        const bref = await baseRef(ctx, base);
        if (bref === "" && !draft) throw die(`task ship: ${base} exists neither here nor on origin, so the epic's work cannot be told from it.\nNothing was committed.`);
        if (!draft) {
          const gap = await epicFinishRefusal(ctx, { spec: e.name.replace(/^epic\//, ""), epic: e.name, head: "HEAD", baseRef: bref, here: branch, step: "finish", finishing: id });
          if (gap !== "") throw die(`task ship: ${gap}\nNothing was committed.`);
        }
      }
    }
    return { id, level, key, branch, base, staging, land, into, epics };
  }

  /**
   * The commit's message and the pull request's title and body, with what they name (`shipMessage`; `_task_issue_subject`,
   * `_task_issue_ref` and the blocks of `task_ship` that append `Absorbs:`, `Hook waivers:`, `Deferred findings:` and the
   * trailer): the ship's own copies of the files, written when the bytes changed, and the lines it says of it.
   */
  async message(f: ShipFacts): Promise<ShipMessage> {
    const ctx = this.ctx;
    const id = f.id;
    const cwd = this.cwd;
    let messageFile = this.a.messageFile;
    let bodyFile = this.a.bodyFile;

    const absorbed: string[] = [];
    for (const one of `${stateGet(ctx, id, "absorbs")},${stateGet(ctx, id, "absorbs_partly")}`.split(/[,\s]+/).filter((w) => w !== "")) {
      let oneIssue = "";
      try {
        oneIssue = stateGet(ctx, one, "issue");
      } catch {
        oneIssue = "";
      }
      if (oneIssue !== "") absorbed.push(issueRef(oneIssue));
    }
    const waivers: { gate: string; path: string; reason: string }[] = [];
    for (const line of (readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "waivers")) ?? "").split("\n")) {
      const [gate = "", wPath = "", , reason = ""] = readTabs(line, 4);
      if (gate !== "") waivers.push({ gate, path: wPath, reason });
    }
    const differing: string[] = [];
    for (const e of f.epics ?? []) {
      const spec = specOfEpic(e.name);
      const marked = await removedDiffering(ctx, spec, "HEAD");
      if (marked === undefined) warn(this.err, `${WHO}: cannot find the removed .ai/specs/${spec}/ in git history, so the decisions that differ from the request are not named; add them to the pull request by hand`);
      else differing.push(...marked);
    }
    const through = stateGet(ctx, id, "notes_through");
    const message = bytesOf(cwd, messageFile);
    const body = bodyFile === "" ? undefined : bytesOf(cwd, bodyFile);
    const made = shipMessage({
      message,
      body,
      title: this.a.title,
      issue: stateGet(ctx, id, "issue"),
      absorbed,
      waivers,
      // every `deferred` line of the ledger and, but for a draft, every P2 or P3 still open, which the ship defers right before its commit
      deferred: deferredLines(readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "findings")), !this.a.draft),
      differing,
      through,
    });
    if (!made.message.equals(message)) messageFile = this.temps.file("jig-ship-msg", made.message);
    if (made.body !== undefined && body !== undefined && !made.body.equals(body)) bodyFile = this.temps.file("jig-ship-body", made.body);
    for (const line of made.says) this.out(line);
    if (made.notes) {
      const s = await shortSha(ctx, through);
      this.out(`task ship: release notes describe the base through ${s !== "" ? s : through}\n`);
    }
    return { messageFile, bodyFile, title: made.title, through, differs: made.differs ?? false };
  }

  /**
   * The commit: what is staged and what the index leaves out (`stageTracked`, `checkStaged`, the refusal of a merge that
   * would leave a change behind), then the commit itself, the empty one that carries newer release notes, and the head
   * the ship leaves for the audit of an epic (`jig_ship_stage_tracked`, `jig_ship_check_staged`, `jig_ship_left_out`,
   * `jig_ship_commit`, `jig_ship_require_commits`). Right before the commit the ship defers the P2 and P3 findings still open.
   */
  async commit(f: ShipFacts, m: ShipMessage): Promise<void> {
    const ctx = this.ctx;
    const id = f.id;
    const draft = this.a.draft;
    const inputs = this.inputs;
    unverifiedNotice(ctx, this.out);
    this.out(`task ship: git level ${f.level} (${f.key})\n`);

    const stagedHere = await stageTracked(ctx, WHO, inputs, this.out, this.err);
    await checkStaged(ctx, WHO);
    if (f.level === "merge" && !draft && !this.a.partial) {
      const left = await leftOut(ctx, [m.messageFile, ...inputs]);
      if (left.length > 0) {
        throw die(
          `task ship: this commit would merge without these changes:\n${left.join("\n")}\nNothing was committed. Stage what belongs to the task (git add -u, git add <path>) and run again; if the rest is not this task's, run again with --partial.`,
        );
      }
    }
    // After the last refusal, so a refused ship leaves the ledger and the receipt as they were. The deferral refuses too (a
    // finding recorded since the gates, a busy task): then the index goes back, or the next run would commit it without the fix.
    if (!draft) {
      try {
        await deferMinor(ctx, id, this.out, this.err);
      } catch (e) {
        const left = stagedHere ? await unstage(ctx, this.err) : "";
        if (left !== "" && e instanceof JigError) throw new JigError(e.code, `${e.message}${left}`);
        throw e;
      }
    }
    await shipCommit(ctx, WHO, m.messageFile, inputs, this.out, this.err);
    this.trail.committed = true;
    this.trail.level = f.level;
    if (m.through !== "") {
      const from = (await gitSha(ctx, `refs/remotes/origin/${f.base}`)) !== "" ? `refs/remotes/origin/${f.base}` : f.base;
      if ((await notesThrough(ctx, from)) !== m.through) {
        const r = await git(ctx, ctx.root, ["commit", "--allow-empty", "-F", m.messageFile]);
        const e = text(r.stderr);
        if (e !== "") this.err(e);
        if (r.code !== 0) throw die("task ship: git commit failed");
        this.out(`committed ${await shortSha(ctx, "HEAD")}: no change but the release notes reaching ${await shortSha(ctx, m.through)}\n`);
      }
    }

    // What the ship left at the head of the branch: the audit of an epic tells an item's own work by it.
    if (!draft) await rewriteState(ctx, id, WHO, "shipped_head", await gitSha(ctx, "HEAD"), this.err);
    // The commit is the end of the task's own work: the last stretch of its stage marks (core/metrics/marks.ts) is closed.
    if (!draft) await markEnd(ctx, id, this.err);

    await this.forge.shipRequireCommits(WHO, f.branch, f.base, (name) => baseRef(ctx, name));
    this.trail.head = await gitSha(ctx, "HEAD");
  }

  /**
   * What leaves the machine: the stops at `commit`, at `push` and under an external staging land, a release's notes
   * checked against the base, the account, the reviewers, the push, and the pull request with its url recorded
   * (`jig_release_notes_refusal`, `jig_ship_account`, `_task_ship_reviewers`, `jig_ship_push`, `jig_ship_pr`).
   */
  async send(f: ShipFacts, m: ShipMessage): Promise<ShipSent | ShipStop> {
    const ctx = this.ctx;
    const id = f.id;
    const { level, branch, base, staging, land } = f;
    const draft = this.a.draft;
    const forge = this.forge;
    const out = this.out;
    const err = this.err;

    const trail = this.trail;
    if (level === "commit") {
      trail.outcome = "committed";
      await resumedDone(ctx, id, draft, staging, err);
      if (this.a.reviewers.length > 0) out("task ship: --reviewer: nobody was asked for a review: this ship opens no pull request at this level\n");
      out("stopped at commit: push is the human's\n");
      return { rc: 0 };
    }

    // Under `external` CI lands whatever reaches origin, so a pushed draft would be merged: a draft is kept here.
    if (draft && staging !== "" && land === "external") {
      trail.outcome = "committed";
      out(`stopped at commit: a draft is not pushed, since git.staging_land is external and CI lands whatever is pushed to ${branch}; push it once it is finished\n`);
      return { rc: 0 };
    }

    // A change that raises the version into the default branch is a release; the staging branch is not the default branch.
    let raise: Raise | undefined;
    if (staging === "" && (await isOrWasBase(ctx, base, stateGet(ctx, id, "base_commit")))) raise = await releaseRaise(ctx, base);
    if (raise !== undefined && level !== "push") {
      const gap = (await notesRefusal(ctx, forge, WHO, base)).replace(/\n+$/, "");
      if (gap !== "") throw die(`task ship: not sent: this change raises the version, and ${gap}\nThe commit stays on ${branch} here; nothing was pushed.`);
    }

    this.step?.step("pushes the branch");
    // The account is the pull request's: under `external` none is opened, and the forge is asked nothing.
    if (staging === "" || land !== "external") await forge.shipAccount(WHO, level);
    let reviewers = "";
    if (this.a.reviewers.length > 0) reviewers = await shipReviewers(ctx, forge, this.a.reviewers, staging, land, level, out, err);
    await forge.shipPush(WHO, branch, out);
    await resumedDone(ctx, id, draft, staging, err);

    if (staging !== "" && land === "external") {
      trail.outcome = "pushed";
      out(`stopped at push: git.staging_land is external, so CI lands ${branch} on ${staging}; no pull request opened\n`);
      return { rc: 0 };
    }

    if (level === "push") {
      trail.outcome = "pushed";
      out("stopped at push: the pull request is the human's\n");
      return { rc: 0 };
    }

    let hold = "";
    let prDraft = draft;
    let bodyFile = m.bodyFile;
    if (raise !== undefined) {
      out(`task ship: this change raises the version in ${raise.file}: ${raise.old} -> ${raise.now}\n`);
      const h = releaseHold({
        raise,
        level,
        draft,
        nobodyAnswers: level === "merge" && !draft && nobodyAnswers(ctx, id),
        releaseMerge: cfg(ctx, ctx.keys, "release.merge", "agent"),
      });
      hold = h.hold;
      prDraft = h.prDraft;
      if (h.humanBody !== "") {
        const body = bodyFile !== "" ? bytesOf(this.cwd, bodyFile) : afterFirst(bytesOf(this.cwd, m.messageFile));
        bodyFile = this.temps.file("jig-task-body", Buffer.concat([Buffer.from(h.humanBody), body]));
      }
    }

    // A round merges neither into the staging branch nor an epic's final pull request, and neither a round nor a task that
    // renames the base branch merges a promotion; a release's hold, set above, stays.
    if ((isAdopted(ctx, id) || f.into === "promotion") && level === "merge") hold ||= await this.roundHold(f);

    // The pull request: the title defaults to the message's first line, the body to the rest of it.
    const msg = bytesOf(this.cwd, m.messageFile);
    let title = m.title;
    if (title === "") title = Buffer.from(firstLine(msg), "latin1").toString("utf8");
    if (bodyFile === "") bodyFile = this.temps.file("jig-ship-body", afterFirst(msg));
    let prBase = base;
    if (staging !== "") {
      prBase = staging;
      out(`task ship: git flow staging: the pull request goes into ${staging}, not ${base}\n`);
    }
    let wasOpen = false;
    let replaced = false;
    this.step?.step("opens the pull request");
    const url = await forge.shipPr(WHO, branch, prBase, title, paths.isAbsolute(bodyFile) ? bodyFile : paths.join(this.cwd, bodyFile), out, {
      draft: prDraft,
      reviewers,
      syncDraft: true,
      // A round goes into the pull request it was found on, and no other from the same branch.
      match: isAdopted(ctx, id),
      onOpen: () => {
        wasOpen = true;
      },
      onReplaced: () => {
        replaced = true;
      },
    });
    if (m.differs === true && wasOpen && !replaced) out(differsCheck(WHO));
    trail.url = url;
    trail.outcome = url === "" ? "pushed" : "opened";
    const was = cacheEntryUrl(await readForgeCache(ctx), url);
    if (url.startsWith("https://")) {
      await rewriteState(ctx, id, WHO, "pr_url", url, err);
      await rewriteState(ctx, id, WHO, "pr_into", prBase, err);
      // The board hears of the pull request at once, from what is already known; nothing asks the forge.
      await forgeCacheNote(ctx, { state: "open", head: branch, base: prBase, url, commit: await gitSha(ctx, "HEAD") });
    }
    const unasked = wasOpen && reviewers !== "" ? await this.requestReview(f, { url, into: prBase, logins: reviewers.split(","), was }) : [];
    return { url, prBase, raise, hold, unasked };
  }

  /** The landing on the staging branch reads the review (`git.staging_review` is not `none`). */
  private reviewed(f: ShipFacts): boolean {
    return f.staging !== "" && cfg(this.ctx, this.ctx.keys, "git.staging_review", "ask") !== "none";
  }

  /**
   * The reviewers named for a pull request that was already open, asked as `jig task request-review` asks them, before the
   * landing reads the review: from then on it waits for them, whatever they answered before, and the ship says so. The push
   * stands: a refusal of the forge is said with the way to ask again. Returns whom it was not seen to ask.
   */
  private async requestReview(f: ShipFacts, o: { url: string; into: string; logins: readonly string[]; was: CacheEntry }): Promise<readonly string[]> {
    const { id } = f;
    const names = o.logins.join(", ");
    try {
      const { asked, already } = await askReviewers(this.ctx, WHO, this.forge, { ...o, head: f.branch });
      if (asked.length > 0) {
        this.out(`${WHO}: review requested from ${asked.join(", ")} on the pull request already open\n`);
        // Below `merge` a plain landing is refused: `merge` below names the command that works at the level.
        const then = f.level === "merge" ? `; then: jig task land ${id}` : "";
        if (this.reviewed(f) && !this.a.draft) this.out(`${WHO}: landing on ${f.staging} now waits for an answer from ${asked.join(", ")}, even if the pull request was approved before${then}\n`);
      }
      this.out(askedBefore(WHO, o.url, already));
      return already;
    } catch (e) {
      if (!(e instanceof JigError)) throw e;
      // `request-review` is refused while the task's run is on; the ship itself is not.
      const again =
        stateGet(this.ctx, id, "autopilot") === "on" ? "run this ship again with the same --reviewer" : `jig task request-review ${id} ${o.logins.map((l) => `--reviewer ${l}`).join(" ")}`;
      this.out(`${WHO}: no review requested from ${names}: ${e.message.replace(`${WHO}: `, "")}\nThe push stands. To ask again: ${again}\n`);
      return o.logins;
    }
  }

  /**
   * The merge, as far as the level and the holds allow: on the staging flow the pull request just opened lands as
   * `jig task land` lands it (its exit code is the ship's: 3 a person decides, 5 a conflict waits for the agent); on the
   * direct flow the task's own gates once more, then the merge on green CI with the shipping record kept while it waits
   * (`jig_ship_merge`, `jig_shipping_begin`, `jig_shipping_end`, `jig_ship_leave`; `land` of core/task/land.ts).
   */
  async merge(f: ShipFacts, s: ShipSent): Promise<number> {
    const ctx = this.ctx;
    const id = f.id;
    const { level, branch, base, staging } = f;
    const { url, prBase, raise, hold } = s;
    const draft = this.a.draft;
    const forge = this.forge;
    const out = this.out;
    const err = this.err;

    // Landing on the staging branch: at `merge` the pull request just opened lands as `jig task land` lands it.
    if (staging !== "") {
      if (level === "merge" && draft) out("not merged: a draft pull request is never merged\n");
      else if (level === "merge" && s.unasked !== undefined && s.unasked.length > 0 && this.reviewed(f)) {
        // An approval given before must not land what the person asked to be reviewed again.
        out(`not landed: the review asked of ${s.unasked.join(", ")} is not known to have reached them; when they have answered, or to land on the review there is: jig task land ${id}\n`);
        this.trail.outcome = "not-landed";
        this.trail.code = "review";
      } else if (level === "merge" && url !== "") {
        const recorded = shippingBegin(ctx, id, err);
        this.step?.step("merges");
        const landing = new Landing(ctx, forge, out, err, { onStep: (step) => this.step?.step(step) });
        try {
          await landing.land(WHO, id, false, false, "");
        } finally {
          if (recorded) shippingEnd(ctx, id, err);
        }
        // A person to decide (3) and a conflict (5) are named by their exit code; any other refusal by the landing's own code.
        const landed = landing.rc === 0 && (landing.outcome === "landed" || landing.outcome === "already-landed");
        this.trail.outcome = landed ? "landed" : "not-landed";
        this.trail.code = landed ? "" : landing.rc === 5 ? "conflict" : landing.rc === 3 ? "review" : landing.code !== "" ? landing.code : String(landing.rc);
        if (landing.rc !== 0) return landing.rc;
      } else if (level === "merge") out(`${branch} is not on ${staging} yet: with no pull request to land, landing is the human's\n`);
      else if (level === "pr" && !draft && url !== "" && !runUnattended(ctx, id)) out(`${branch} is not on ${staging} yet: the pull request waits for the person; when they ask you to land it: jig task land ${id} --asked "<their words>"\n`);
      else out(`${branch} is not on ${staging} yet: landing the pull request is the human's\n`);
      return 0;
    }

    if (level !== "merge") return 0;
    if (draft) {
      out("not merged: a draft pull request is never merged\n");
      stillOn(ctx, id, "a draft pull request is never merged", out);
      return 0;
    }
    if (hold !== "") {
      out(`not merged: ${hold}\n`);
      stillOn(ctx, id, hold, out);
      return 0;
    }
    // The task's own gates once more, right before the merge.
    const blocking = blockingFindings(ctx, id);
    if (blocking.length > 0) {
      out(`not merged: ${blocking.length} blocking finding(s) in the ledger\n`);
      stillOn(ctx, id, "blocking finding(s) in the ledger", out);
      return 0;
    }
    const receipt = await receiptGateMessage(ctx, id);
    if (receipt !== "") {
      out(`not merged: ${receipt}\n`);
      stillOn(ctx, id, receipt, out);
      return 0;
    }
    if (stateGet(ctx, id, "route_evidence") === "required") {
      const missing = (await routeEvidenceMissing(ctx, id, "consolidate")).join("; ");
      if (missing !== "") {
        out(`not merged: the route of ${id} is missing: ${missing}\n`);
        stillOn(ctx, id, `the route is missing: ${missing}`, out);
        return 0;
      }
    }
    const head = await gitSha(ctx, "HEAD");
    const recorded = shippingBegin(ctx, id, err);
    let merged = false;
    try {
      this.step?.step("waits for CI");
      // The forge calls it once CI is green, right before it merges.
      const lastCheck = async (): Promise<string> => {
        this.step?.step("merges");
        return raise === undefined ? "" : notesRefusal(ctx, forge, WHO, base);
      };
      const answer = await forge.shipMerge(WHO, url, head, "any", out, lastCheck);
      merged = answer.merged;
      this.trail.outcome = merged ? "merged" : "not-merged";
      this.trail.code = answer.code;
    } finally {
      if (recorded) shippingEnd(ctx, id, err);
    }
    if (!merged) stillOn(ctx, id, "", out);
    if (merged) await forgeCacheNote(ctx, { state: "merged", head: branch, base: prBase, url });
    // The size of the change is kept while the branch still exists: the run's `end` comes after it is gone.
    if (merged) await keepChange(ctx, id, true);
    if (merged) await shipLeave(ctx, forge, WHO, branch, base, head, out);
    return 0;
  }
}
