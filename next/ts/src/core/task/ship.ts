// `jig task ship <id> --message-file <file> [--title <t>] [--body-file <file>] [--reviewer <login|name>]... [--draft]
// [--partial]` (task_ship in scripts/lib/task.sh): commit the task's change, push it, open its pull request and, at
// `merge`, merge it on green CI — as far as the git level allows (_task_ship_git_v), and only once its completion gates
// and the project's `hooks.ship` pass (adr-20260925-a-ship-refuses-before-it-sends). On the staging flow (git.flow
// staging, a task cut from the base branch) the pull request goes into the staging branch, the branch is held to the
// clean-branch rule before the commit, and at `merge` the ship lands as `jig task land` lands (core/task/land.ts); under
// `git.staging_land: external` no pull request is opened and CI lands what is pushed.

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
import { ForgeUnasked, Reviewers } from "../pr/reviewers.ts";
import { blockingFindings } from "../status/world.ts";
import { unmergedTasks } from "../spec/unmerged.ts";
import { FLOW_FIRST } from "../spec/finish.ts";
import { epicsCarried, fetchEpics } from "../staging/epics.ts";
import { forgeCacheNote } from "../staging/forgecache.ts";
import { nowUtc } from "../clock.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { configValue } from "../storage/flat.ts";
import { isFile, putFile, readBytes, readText } from "../storage/taskwrite.ts";
import { shipBranchRefusal, shipGates, shipLevelRefusal } from "./actions.ts";
import { taskBase } from "./current.ts";
import { epicFinishRefusal } from "./epic-audit.ts";
import { gateHooks } from "./hooks.ts";
import { gitLevel, stateGet } from "./read.ts";
import { receiptGateMessage } from "./receipt.ts";
import { notesRefusal, notesThrough, releaseRaise } from "./release.ts";
import type { Raise } from "./release.ts";
import { shipGit } from "./route.ts";
import { nobodyAnswers } from "./set.ts";
import { cleanBranchRefusal, Landing } from "./land.ts";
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
  unverifiedNotice,
} from "./shipsteps.ts";
import type { Out } from "./shipsteps.ts";
import { routeEvidenceGate, routeEvidenceMissing } from "./signoff.ts";
import { taskUsage } from "./usage.ts";
import { guard, rewriteState } from "./write.ts";
import type { Say } from "./write.ts";

const WHO = "task ship";

/** What the ship was asked for. */
interface Args {
  readonly id: string;
  readonly messageFile: string;
  readonly title: string;
  readonly bodyFile: string;
  readonly reviewers: readonly string[];
  readonly draft: boolean;
  readonly partial: boolean;
}

function parse(args: readonly string[], cwd: string): Args {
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
 * `_task_ship_flow_v <id> <level> <base>`: where the project's git flow sends the pull request — the staging branch and
 * `git.staging_land`, or both "" when it goes into its base as it always did: the direct flow, a task that changes the
 * flow itself and a task cut from another branch than the base branch.
 */
async function shipFlow(ctx: JigCtx, forge: Forge, id: string, level: string, base: string, out: Out): Promise<{ staging: string; land: string }> {
  const none = { staging: "", land: "" };
  const problems = await gitFlowProblems(ctx);
  if (problems.length > 0) {
    throw die(`task ship: the project's git flow cannot be shipped through:\n${problems.join("\n")}\nNothing was committed. Fix it in .ai/config.yaml (jig doctor names the same) and run again.`);
  }
  const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
  if (level === "pr" || level === "merge") await forge.fetchBranches(WHO, [base]);
  const branch = cfg(ctx, ctx.keys, "git.staging_branch", "");
  if (await flowAgrees(ctx, base, flow, branch)) {
    if (base === cfg(ctx, ctx.keys, "git.base_branch", "main")) {
      // Straight into the base, as only the change of the flow itself may go: never with an epic along.
      const failed = level !== "commit" && (await forge.hasOrigin()) ? await fetchEpics(forge) : "";
      if (failed !== "") throw die(`task ship: could not fetch the epic branches from origin, so whether ${id} carries one cannot be told.\nNothing was committed. Run again.\n${failed}`);
      const merging = await gitSha(ctx, "MERGE_HEAD");
      const epic = (await epicsCarried(ctx, ["HEAD", ...(merging === "" ? [] : [merging])], await baseRef(ctx, base)))[0];
      if (epic !== undefined) throw die(`task ship: ${id} carries ${epic.name} and changes the git flow, which would take the epic past staging.\nNothing was committed. ${FLOW_FIRST}`);
    }
    out(`task ship: ${id} changes the git flow; its pull request goes into ${base}, as on the direct flow\n`);
    return none;
  }
  if (flow !== "staging") return none;
  if (base !== cfg(ctx, ctx.keys, "git.base_branch", "main")) {
    out(`task ship: ${id} is cut from ${base}, not the base branch; the staging flow does not apply to it, so it ships into ${base}\n`);
    return none;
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
  const a = parse(args, cwd);
  const temps = new Temps(ctx.env);
  try {
    return await ship(ctx, a, cwd, temps, out, err);
  } finally {
    temps.clean();
  }
}

/** A ship defers each P2 or P3 still open and names them. */
async function deferMinor(ctx: JigCtx, id: string, out: Out, err: Say): Promise<void> {
  const ids = await deferOpenMinor(ctx, id, err);
  if (ids.length > 0) out(`task ship: deferred ${ids.join(" ")}\n`);
}

/**
 * What a ship tells the metrics store about itself (core/metrics/ships.ts). It is set as the ship goes: `committed` once the commit
 * step is past, `outcome` right before each return after it. A ship that is cut short by an exception keeps `failed`.
 */
interface Trail {
  committed: boolean;
  level: string;
  head: string;
  url: string;
  outcome: ShipOutcome;
  code: string;
}

/** The ship, and the line it leaves in the metrics store once it got past its commit; the line is never the ship's failure. */
async function ship(ctx: JigCtx, a: Args, cwd: string, temps: Temps, out: Out, err: Say): Promise<number> {
  const from = nowUtc(ctx.clock);
  const trail: Trail = { committed: false, level: "", head: "", url: "", outcome: "failed", code: "" };
  try {
    return await shipSteps(ctx, a, cwd, temps, out, err, trail);
  } catch (e) {
    // Cut short after the commit: what a merge or a landing already did stands, whatever came after it.
    if (trail.outcome !== "merged" && trail.outcome !== "landed") {
      trail.outcome = "failed";
      trail.code = "";
    }
    throw e;
  } finally {
    if (trail.committed) {
      await recordShip(ctx, a.id, { from, level: trail.level, draft: a.draft, pr_url: trail.url === "" ? null : trail.url, head: trail.head === "" ? null : trail.head, outcome: trail.outcome, code: trail.code === "" ? null : trail.code });
    }
  }
}

async function shipSteps(ctx: JigCtx, a: Args, cwd: string, temps: Temps, out: Out, err: Say, trail: Trail): Promise<number> {
  const id = a.id;
  const draft = a.draft;
  const inputs = [a.messageFile, a.bodyFile].map((f) => (f === "" || paths.isAbsolute(f) ? f : paths.join(cwd, f)));
  let messageFile = a.messageFile;
  let bodyFile = a.bodyFile;
  let title = a.title;
  if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
  await guard(ctx, id, WHO);
  // On the direct flow the epic is shipped by `jig spec ship` from the finishing task's branch, which checks this task's gates.
  const finishes = stateGet(ctx, id, "finishes_epic");
  if (finishes !== "" && cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") {
    throw die(`task ship: ${id} finishes ${finishes}; on the direct flow an epic ships with \`jig spec ship ${finishes.replace(/^epic\//, "")}\` from this branch; it checks this task's gates.\nNothing was committed.`);
  }

  // The level first, before anything else changes.
  const g = await shipGit(ctx, id);
  let level = g.level;
  let key = g.key;
  const refusal = await shipLevelRefusal(ctx, id);
  if (!g.ok) throw die(refusal);
  if (level === "none") {
    // Shipped, as far as parking goes, once the completion gates pass; the refusal goes to stderr with exit 3.
    if ((await shipGates(ctx, id, draft)) === "") {
      if (!draft) await gateHooks(ctx, id, "ship", WHO, err);
      if (!draft) await deferMinor(ctx, id, out, err);
      await resumedDone(ctx, id, draft, "", err);
    }
    err(`${refusal}\n`);
    return 3;
  }

  const gates = await shipGates(ctx, id, draft);
  if (gates !== "") throw die(gates);
  if (!draft) await routeEvidenceGate(ctx, id, "consolidate", WHO, err);

  const branchRefusal = shipBranchRefusal(ctx, id);
  if (branchRefusal !== "") throw die(branchRefusal);
  const branch = stateGet(ctx, id, "branch");
  const base = taskBase(ctx, id);
  const cr = await git(ctx, ctx.root, ["symbolic-ref", "--short", "HEAD"]);
  const cur = cr.code === 0 ? text(cr.stdout).replace(/\n+$/, "") : "detached";
  if (cur !== branch) throw die(`task ship: current branch is ${cur}, but ${id} is on ${branch}; switch branches first`);
  if (!draft) await gateHooks(ctx, id, "ship", WHO, err);

  const forge = new Forge(ctx, { at: undefined }, err);
  let { staging, land } = await shipFlow(ctx, forge, id, level, base, out);
  if (staging === "" && key === "agent.git_staging") {
    // The level was read as the staging branch's before the flow was known; a task that changes the flow goes into its
    // base, which answers to agent.git.
    level = cfg(ctx, ctx.keys, "agent.git", "none");
    key = "agent.git";
    if (!gitLevel(level)) throw die(`task ship: invalid agent.git: ${level} (expected none|commit|push|pr|merge)`);
    if (level === "none") {
      if ((await shipGates(ctx, id, draft)) === "") await resumedDone(ctx, id, draft, "", err);
      err("task ship: agent.git is none in this clone; the human commits\n");
      return 3;
    }
    ({ staging, land } = await shipFlow(ctx, forge, id, level, base, out));
    if (staging !== "") throw die(`task ship: the git flow ${base} has on origin changed between two reads; nothing was committed. Run again.`);
  }
  // An open pull request into another branch is refused here, before the commit: the push would add this commit to it.
  if (staging !== "" && land === "pr" && (level === "pr" || level === "merge")) await foreignPr(forge, branch, staging);
  // The clean-branch rule, at every level and before the commit, on the staging branch as origin has it now.
  if (staging !== "") {
    await forge.originAccount(WHO, "read");
    const failed = await forge.fetchFresh([staging]);
    if (failed !== "") {
      throw die(`task ship: could not fetch ${failed} from origin; whether ${branch} carries ${staging} cannot be told without it.\nNothing was committed. Fetch it (or create it on origin) and run again.`);
    }
    const noEpics = await fetchEpics(forge);
    if (noEpics !== "") throw die(`task ship: could not fetch the epic branches from origin, so whether ${branch} carries one cannot be told.\nNothing was committed. Run again.\n${noEpics}`);
    for (const e of await cleanBranchRefusal(ctx, WHO, id, "HEAD", base, staging)) {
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

  // The tracker issue into the commit's first line and the pull request's title, written to a copy.
  const issue = stateGet(ctx, id, "issue");
  if (issue !== "") {
    const msg = bytesOf(cwd, messageFile);
    const subject = firstLine(msg);
    const named = issueSubject(subject, issue);
    if (named !== subject) {
      messageFile = temps.file("jig-ship-msg", Buffer.concat([Buffer.from(`${named}\n`, "latin1"), afterFirst(msg)]));
      out(`task ship: issue ${issue} added to the message's first line\n`);
    }
    if (title !== "") title = issueSubject(title, issue);
  }

  // The issues of the tasks this one absorbed, named once at the end of the commit and of the body.
  const refs: string[] = [];
  const absorbed = `${stateGet(ctx, id, "absorbs")},${stateGet(ctx, id, "absorbs_partly")}`.split(/[,\s]+/).filter((w) => w !== "");
  for (const one of absorbed) {
    let oneIssue = "";
    try {
      oneIssue = stateGet(ctx, one, "issue");
    } catch {
      oneIssue = "";
    }
    if (oneIssue !== "") refs.push(issueRef(oneIssue));
  }
  if (refs.length > 0 && !hasLine(bytesOf(cwd, messageFile), /^Absorbs: /)) {
    const tail = Buffer.from(`\nAbsorbs: ${refs.join(", ")}\n`, "utf8");
    messageFile = temps.file("jig-ship-msg", Buffer.concat([bytesOf(cwd, messageFile), tail]));
    if (bodyFile !== "" && !hasLine(bytesOf(cwd, bodyFile), /^Absorbs: /)) bodyFile = temps.file("jig-ship-body", Buffer.concat([bytesOf(cwd, bodyFile), tail]));
    out(`task ship: absorbed issues named: ${refs.join(", ")}\n`);
  }

  // The hooks a person waived for this task, named in the commit and in the body.
  let block = "";
  let waived = 0;
  for (const line of (readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "waivers")) ?? "").split("\n")) {
    const [wGate = "", wPath = "", , wReason = ""] = readTabs(line, 4);
    if (wGate === "") continue;
    block += `- hooks.${wGate} ${wPath}: ${wReason}\n`;
    waived++;
  }
  if (waived > 0) {
    const tail = Buffer.from(`\nHook waivers:\n${block}`, "utf8");
    if (!hasLine(bytesOf(cwd, messageFile), /^Hook waivers:/)) messageFile = temps.file("jig-ship-msg", Buffer.concat([bytesOf(cwd, messageFile), tail]));
    if (bodyFile !== "" && !hasLine(bytesOf(cwd, bodyFile), /^Hook waivers:/)) bodyFile = temps.file("jig-ship-body", Buffer.concat([bytesOf(cwd, bodyFile), tail]));
    out(`task ship: hook waivers named: ${waived}\n`);
  }

  // Only a P0 or P1 blocks (adr-20261217-only-p0-and-p1-block-a-ship): the findings left for later — every `deferred` line
  // of the ledger and, but for a draft, every P2 or P3 still open, which the ship defers right before its commit — are
  // named in the commit and in the body.
  const deferredBlock = deferredLines(readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "findings")), !draft);
  if (deferredBlock.length > 0) {
    const tail = Buffer.from(deferredTail(deferredBlock), "utf8");
    if (!hasLine(bytesOf(cwd, messageFile), /^Deferred findings:/)) messageFile = temps.file("jig-ship-msg", Buffer.concat([bytesOf(cwd, messageFile), tail]));
    if (bodyFile !== "" && !hasLine(bytesOf(cwd, bodyFile), /^Deferred findings:/)) bodyFile = temps.file("jig-ship-body", Buffer.concat([bytesOf(cwd, bodyFile), tail]));
    out(`task ship: deferred findings named: ${deferredBlock.length}\n`);
  }

  // The commit a release's notes were checked up to, as a trailer.
  const through = stateGet(ctx, id, "notes_through");
  if (through !== "" && !hasLine(bytesOf(cwd, messageFile), new RegExp(`^Release-Notes-Through: ${through}$`))) {
    messageFile = temps.file("jig-ship-msg", Buffer.concat([bytesOf(cwd, messageFile), Buffer.from(`\nRelease-Notes-Through: ${through}\n`, "latin1")]));
    const s = await shortSha(ctx, through);
    out(`task ship: release notes describe the base through ${s !== "" ? s : through}\n`);
  }

  unverifiedNotice(ctx, out);
  out(`task ship: git level ${level} (${key})\n`);

  await stageTracked(ctx, WHO, inputs, out, err);
  await checkStaged(ctx, WHO);
  if (level === "merge" && !draft && !a.partial) {
    const left = await leftOut(ctx, [messageFile, ...inputs]);
    if (left.length > 0) {
      throw die(
        `task ship: this commit would merge without these changes:\n${left.join("\n")}\nNothing was committed. Stage what belongs to the task (git add -u, git add <path>) and run again; if the rest is not this task's, run again with --partial.`,
      );
    }
  }
  // After the last refusal, so a refused ship leaves the ledger and the receipt as they were.
  if (!draft) await deferMinor(ctx, id, out, err);
  await shipCommit(ctx, WHO, messageFile, inputs, out, err);
  trail.committed = true;
  trail.level = level;
  if (through !== "") {
    const from = (await gitSha(ctx, `refs/remotes/origin/${base}`)) !== "" ? `refs/remotes/origin/${base}` : base;
    if ((await notesThrough(ctx, from)) !== through) {
      const r = await git(ctx, ctx.root, ["commit", "--allow-empty", "-F", messageFile]);
      const e = text(r.stderr);
      if (e !== "") err(e);
      if (r.code !== 0) throw die("task ship: git commit failed");
      out(`committed ${await shortSha(ctx, "HEAD")}: no change but the release notes reaching ${await shortSha(ctx, through)}\n`);
    }
  }

  // What the ship left at the head of the branch: the audit of an epic tells an item's own work by it.
  if (!draft) await rewriteState(ctx, id, WHO, "shipped_head", await gitSha(ctx, "HEAD"), err);
  // The commit is the end of the task's own work: the last stretch of its stage marks (core/metrics/marks.ts) is closed.
  if (!draft) await markEnd(ctx, id, err);

  await forge.shipRequireCommits(WHO, branch, base, (name) => baseRef(ctx, name));
  trail.head = await gitSha(ctx, "HEAD");

  if (level === "commit") {
    trail.outcome = "committed";
    await resumedDone(ctx, id, draft, staging, err);
    if (a.reviewers.length > 0) out("task ship: --reviewer: nobody was asked for a review: this ship opens no pull request at this level\n");
    out("stopped at commit: push is the human's\n");
    return 0;
  }

  // Under `external` CI lands whatever reaches origin, so a pushed draft would be merged: a draft is kept here.
  if (draft && staging !== "" && land === "external") {
    trail.outcome = "committed";
    out(`stopped at commit: a draft is not pushed, since git.staging_land is external and CI lands whatever is pushed to ${branch}; push it once it is finished\n`);
    return 0;
  }

  // A change that raises the version into the default branch is a release; the staging branch is not the default branch.
  let raise: Raise | undefined;
  if (staging === "" && base === cfg(ctx, ctx.keys, "git.base_branch", "main")) raise = await releaseRaise(ctx, base);
  if (raise !== undefined && level !== "push") {
    const gap = (await notesRefusal(ctx, forge, WHO, base)).replace(/\n+$/, "");
    if (gap !== "") throw die(`task ship: not sent: this change raises the version, and ${gap}\nThe commit stays on ${branch} here; nothing was pushed.`);
  }

  // The account is the pull request's: under `external` none is opened, and the forge is asked nothing.
  if (staging === "" || land !== "external") await forge.shipAccount(WHO, level);
  let reviewers = "";
  if (a.reviewers.length > 0) reviewers = await shipReviewers(ctx, forge, a.reviewers, staging, land, level, out, err);
  await forge.shipPush(WHO, branch, out);
  await resumedDone(ctx, id, draft, staging, err);

  if (staging !== "" && land === "external") {
    trail.outcome = "pushed";
    out(`stopped at push: git.staging_land is external, so CI lands ${branch} on ${staging}; no pull request opened\n`);
    return 0;
  }

  if (level === "push") {
    trail.outcome = "pushed";
    out("stopped at push: the pull request is the human's\n");
    return 0;
  }

  let hold = "";
  let prDraft = draft;
  if (raise !== undefined) {
    out(`task ship: this change raises the version in ${raise.file}: ${raise.old} -> ${raise.now}\n`);
    if (level === "merge" && !draft) {
      if (!nobodyAnswers(ctx, id)) hold = "this change raises the version; outside an unattended run a release's merge is the human's";
      else if (cfg(ctx, ctx.keys, "release.merge", "agent") !== "agent") hold = "release.merge is human in this clone; the release's merge is the person's";
      else if (raise.level === "major") {
        hold = "a major release needs a human; the pull request is a draft";
        prDraft = true;
        const body = bodyFile !== "" ? bytesOf(cwd, bodyFile) : afterFirst(bytesOf(cwd, messageFile));
        bodyFile = temps.file("jig-task-body", Buffer.concat([Buffer.from("Needs a human: major release?\n\n"), body]));
      }
    }
  }

  // The pull request: the title defaults to the message's first line, the body to the rest of it.
  const msg = bytesOf(cwd, messageFile);
  if (title === "") title = Buffer.from(firstLine(msg), "latin1").toString("utf8");
  if (bodyFile === "") bodyFile = temps.file("jig-ship-body", afterFirst(msg));
  let prBase = base;
  if (staging !== "") {
    prBase = staging;
    out(`task ship: git flow staging: the pull request goes into ${staging}, not ${base}\n`);
  }
  const url = await forge.shipPr(WHO, branch, prBase, title, paths.isAbsolute(bodyFile) ? bodyFile : paths.join(cwd, bodyFile), out, {
    draft: prDraft,
    reviewers,
    syncDraft: true,
  });
  trail.url = url;
  trail.outcome = url === "" ? "pushed" : "opened";
  if (url.startsWith("https://")) {
    await rewriteState(ctx, id, WHO, "pr_url", url, err);
    await rewriteState(ctx, id, WHO, "pr_into", prBase, err);
    // The board hears of the pull request at once, from what is already known; nothing asks the forge.
    await forgeCacheNote(ctx, { state: "open", head: branch, base: prBase, url, commit: await gitSha(ctx, "HEAD") });
  }

  // Landing on the staging branch: at `merge` the pull request just opened lands as `jig task land` lands it, and its
  // exit code is the ship's: 3 a person decides, 5 a conflict waits for the agent.
  if (staging !== "") {
    if (level === "merge" && draft) out("not merged: a draft pull request is never merged\n");
    else if (level === "merge" && url !== "") {
      const recorded = shippingBegin(ctx, id, err);
      const landing = new Landing(ctx, forge, out, err);
      try {
        await landing.land(WHO, id, false, false, "");
      } finally {
        if (recorded) shippingEnd(ctx, id, err);
      }
      // A person to decide (3) and a conflict (5) are named by their exit code; any other refusal by the landing's own code.
      const landed = landing.rc === 0 && (landing.outcome === "landed" || landing.outcome === "already-landed");
      trail.outcome = landed ? "landed" : "not-landed";
      trail.code = landed ? "" : landing.rc === 5 ? "conflict" : landing.rc === 3 ? "review" : landing.code !== "" ? landing.code : String(landing.rc);
      if (landing.rc !== 0) return landing.rc;
    } else if (level === "merge") out(`${branch} is not on ${staging} yet: with no pull request to land, landing is the human's\n`);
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
    const lastCheck = raise !== undefined ? async (): Promise<string> => notesRefusal(ctx, forge, WHO, base) : undefined;
    const answer = await forge.shipMerge(WHO, url, head, "any", out, lastCheck);
    merged = answer.merged;
    trail.outcome = merged ? "merged" : "not-merged";
    trail.code = answer.code;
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
