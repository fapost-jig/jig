// `jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]` (spec_ship and its helpers in
// scripts/lib/spec.sh, adr-20260922-spec-work-ships-by-the-agent-git-level): spec work carried as far as the clone's git
// level allows, through the same steps as `jig task ship` (core/forge/forge.ts, core/task/shipsteps.ts). What to ship
// is read from the state of the checkout and printed first as `mode: <mode>`:
//
// - declare — the spec is here and its Epic: line is not on the freshest default branch yet (or it has no epic): the
//   staged spec committed on `spec/<id>`, pushed, and its pull request opened into the default branch;
// - epic — the Epic: line is on the default branch: the epic pushed, nothing committed;
// - final — on the epic (or a branch cut from it), the spec removed by `spec epic --finish`: the removal and the
//   version bump committed on `finish/<id>`, pushed, the pull request opened — and merged at `merge` in an unattended
//   run only. On the staging flow this mode refuses: the epic goes through staging as a task (./finish.ts);
// - remove — the spec is gone (`spec close`) and never had an open epic: the removal committed on `close/<id>`.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import type { ShipPrOpts } from "../forge/forge.ts";
import { freshBaseRef } from "../git/fresh.ts";
import { versionNewer } from "../install/upgrade.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { exists, isDir, isFile, readByteString, subdirNames } from "../storage/spec.ts";
import { notesRefusal, releaseFork, releaseRaise, VERSION_FILES, versionIn } from "../task/release.ts";
import { Temps, afterFirst, bytesOf as fileBytes, firstLine } from "../task/ship.ts";
import { checkStaged, deferredTail, issueSubject, shipCommit, shipLeave, staged } from "../task/shipsteps.ts";
import { releaseVersion } from "../version.ts";
import { SP } from "./awk.ts";
import { differingAt, differsCheck, differsNamed, differsTail, removedRef } from "./differs.ts";
import { draftConsume } from "./draft.ts";
import { finishByTask } from "./finish.ts";
import type { EpicFinishCheck, FinishingDeferral } from "./finish.ts";
import { sharedIssueChecked } from "./issue.ts";
import type { IssueReader } from "./issue.ts";
import { unmergedTasks } from "./unmerged.ts";
import { epicAt, epicOfFile, epicSite, info, releaseCheck } from "./epic.ts";
import { baseRef, branchNameOk, headBranch, isAncestor, sha, showPath } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { SpecExit, bytesOf, textOf } from "./out.ts";
import { AI_DIR, baseBranch, epicBranch, epicState, specsDir, validId } from "./project.ts";
import { awkLines, epicLine } from "./roadmap.ts";
import { cutOwnBranch, refuseBranchTaken } from "./start.ts";

const WHO = "spec ship";
const LEVELS = ["none", "commit", "push", "pr", "merge"];

/** What one `spec ship` run works with. */
interface Run {
  readonly ctx: JigCtx;
  readonly forge: Forge;
  readonly out: SpecOut;
  readonly cwd: string;
  readonly temps: Temps;
  /** `issueFromId` of the project, handed in by cli/spec.ts. */
  readonly issueFromId: IssueReader;
  /** The check of an epic's finish, handed in by cli/spec.ts (core/task/epic-audit.ts). */
  readonly epicCheck: EpicFinishCheck;
  /** The finishing task's deferral of its open P2/P3, handed in by cli/spec.ts. */
  readonly deferFinishing: FinishingDeferral;
  /** A line on standard output, as text. */
  readonly say: (t: string) => void;
}

/** `jig_unattended`. */
function unattended(ctx: JigCtx): boolean {
  return cfg(ctx, ctx.keys, "autopilot.unattended", "false") === "true";
}

/** `spec_ship_git`: the level, the key it came from, and whether it is a level at all. */
export function shipGit(ctx: JigCtx): { level: string; key: string; ok: boolean } {
  if (unattended(ctx)) {
    const ap = cfg(ctx, ctx.keys, "autopilot.git", "");
    if (ap !== "") return { level: ap, key: "autopilot.git", ok: LEVELS.includes(ap) };
  }
  const v = cfg(ctx, ctx.keys, "agent.git", "none");
  return { level: v, key: "agent.git", ok: LEVELS.includes(v) };
}

/** `spec_ship_removed_src <id>`: the commit a removed spec is read from, as a hash. */
async function removedSrc(ctx: JigCtx, id: string): Promise<string> {
  const ref = await removedRef(ctx, id, "HEAD");
  if (ref === "") throw die(`spec ship: no spec ${id} here, and none removed in the history of this branch`);
  const s = await sha(ctx, ref);
  if (s === "") throw die(`spec ship: cannot resolve ${ref}`);
  return s;
}

/** `spec_ship_removed_epic <id>`: the open epic a removed spec declared, its release line checked. */
async function removedEpic(ctx: JigCtx, id: string): Promise<string> {
  const roadmap = `${AI_DIR}/specs/${id}/roadmap.md`;
  const src = await removedSrc(ctx, id);
  const line = await epicAt(ctx, src, roadmap);
  if (line === undefined || line === "" || epicState(line) !== "open") {
    throw die(`spec ship: the removed ${roadmap} declares no open epic; only an epic's final pull request ships a removed spec`);
  }
  releaseCheck(WHO, roadmap, (await showPath(ctx, src, roadmap)) ?? "");
  return textOf(epicBranch(line));
}

/** `spec_ship_merges_cleanly <branch> <base>`: refuse, naming the files, a branch that conflicts with <base>. */
async function mergesCleanly(r: Run, branch: string, base: string): Promise<void> {
  const { ctx } = r;
  await r.forge.fetchBranches(WHO, [base]);
  let bref = await baseRef(ctx, base);
  if (bref === "") return;
  const m = await git(ctx, ctx.root, ["merge-tree", "--write-tree", "--name-only", "--no-messages", bref, branch]);
  if (m.code === 0) return;
  if (m.code === 1) {
    const files = [...new Set(text(m.stdout).split("\n").slice(1).filter((l) => l !== ""))].sort();
    bref = bref.replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, "");
    throw die(
      `spec ship: ${branch} does not merge into ${bref} without conflicts, and GitHub runs no CI on a conflicting pull request. Conflicting files:\n${files.join("\n")}\nNothing was pushed and no pull request opened; the commit is on this machine. Merge ${base} into ${branch}, resolve the conflicts, and run \`jig spec ship\` again.`,
    );
  }
  r.out.err(
    `jig: warning: spec ship: could not check whether ${branch} merges into ${base} without conflicts (git merge-tree --write-tree needs git 2.38); the pull request will tell\n`,
  );
}

/** A file named on the command line, as the path the process reads (relative to where it runs). */
function here(r: Run, f: string): string {
  return f === "" || paths.isAbsolute(f) ? f : paths.join(r.cwd, f);
}

/**
 * `spec_ship_steps <level> <branch> <base> <message-file> <title> <body-file> [<draft>] [<idea>]`: commit, push, open the
 * pull request, stopping where <level> stops; the URL of the pull request, "" when none.
 */
async function steps(r: Run, level: string, branch: string, base: string, msg: string, title0: string, body0: string, draft: boolean, idea = "", watch: Pick<ShipPrOpts, "onOpen" | "onReplaced"> = {}): Promise<string> {
  const { ctx, forge } = r;
  const before = idea !== "" ? await sha(ctx, "HEAD") : "";
  await shipCommit(ctx, WHO, here(r, msg), [], r.say, (t) => r.out.err(t));
  if (idea !== "" && before !== (await sha(ctx, "HEAD"))) draftConsume(ctx, ctx.clock, idea, r.out);
  await forge.shipRequireCommits(WHO, branch, base, (name) => baseRef(ctx, name));
  if (level === "commit") {
    r.say("stopped at commit: push is the human's\n");
    return "";
  }
  await mergesCleanly(r, branch, base);
  await forge.shipAccount(WHO, level);
  await forge.shipPush(WHO, branch, r.say);
  if (level === "push") {
    r.say("stopped at push: the pull request is the human's\n");
    return "";
  }
  const message = fileBytes(r.cwd, msg);
  const title = title0 !== "" ? title0 : Buffer.from(firstLine(message), "latin1").toString("utf8");
  const body = body0 !== "" ? here(r, body0) : r.temps.file("jig-ship-body", afterFirst(message));
  return forge.shipPr(WHO, branch, base, title, body, r.say, { draft, syncDraft: true, ...watch });
}

/** The paths staged outside <rel>/, one a line. */
async function stagedOutside(ctx: JigCtx, rel: string): Promise<string[]> {
  return (await staged(ctx)).filter((p) => !p.startsWith(`${rel}/`));
}

async function shipDeclare(r: Run, id: string, level: string, here0: string, def: string, msg: string, title: string, body: string, line: string): Promise<void> {
  const { ctx } = r;
  const rel = `${AI_DIR}/specs/${id}`;
  if (msg === "") throw die("spec ship: declaring commits; --message-file is required");
  if (here0.startsWith("epic/")) throw die(`spec ship: ${here0} is an epic branch; the declaration goes into ${def} from a branch of its own`);
  await checkStaged(ctx, WHO);
  const bad = await stagedOutside(ctx, rel);
  if (bad.length > 0) throw die(`spec ship: a declaration commits only ${rel}/; staged outside it:\n${bad.join("\n")}`);
  let branch = here0;
  if (here0 === def) {
    // Nothing is committed to the default branch: the declaration gets a branch of its own.
    branch = await cutOwnBranch(ctx, id, WHO);
    r.say(`switched to ${branch}\n`);
  }
  // The one mode that consumes the idea draft: it puts the conversation into git.
  await steps(r, level, branch, def, msg, title, body, false, id);
  if (line !== "") info(ctx, r.out, `spec ship: once ${branch} is merged into ${def}, run \`jig spec epic ${id}\` to cut ${textOf(epicBranch(line))}`);
}

async function shipRemove(r: Run, id: string, level: string, here0: string, def: string, msg: string, title: string, body: string): Promise<void> {
  const { ctx } = r;
  const rel = `${AI_DIR}/specs/${id}`;
  if (msg === "") throw die("spec ship: removing commits; --message-file is required");
  if (here0.startsWith("epic/")) throw die(`spec ship: ${here0} is an epic branch; the removal goes into ${def} from a branch of its own`);
  // Fails when the removal is staged already and nothing of the spec is left; the staged check below says what is there.
  await git(ctx, ctx.root, ["add", "-A", "--", rel]);
  await checkStaged(ctx, WHO);
  const bad = await stagedOutside(ctx, rel);
  if (bad.length > 0) throw die(`spec ship: a removal commits only ${rel}/; staged outside it:\n${bad.join("\n")}`);
  // Cut a branch only for a removal there is to commit.
  if (here0 === def && (await staged(ctx)).length === 0) throw die(`spec ship: nothing of ${rel}/ is left to commit; the removal is already in ${def}`);
  let branch = here0;
  if (here0 === def) {
    branch = await cutOwnBranch(ctx, id, WHO, "close");
    r.say(`switched to ${branch}\n`);
  }
  await steps(r, level, branch, def, msg, title, body, false);
}

async function shipEpic(r: Run, id: string, level: string, branch: string): Promise<void> {
  const { ctx, forge } = r;
  if ((await staged(ctx)).length > 0) throw die(`spec ship: pushing ${branch} commits nothing, and something is staged; commit it through a task or unstage it first`);
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code !== 0) {
    throw die(`spec ship: ${branch} is not a local branch here; cut it with \`jig spec epic ${id}\``);
  }
  if (level === "commit") {
    r.say(`stopped at commit: pushing ${branch} is the human's\n`);
    return;
  }
  // The one ship that sends no commit and means to: an epic is pushed so that it exists on the forge for its tasks.
  forge.shipSends = "no commit: an epic branch is pushed to exist, not to carry a change";
  await forge.shipPush(WHO, branch, r.say);
}

/** `spec_ship_notes_refusal <default>`: why a release epic's notes do not reach the default branch's tip, or "". */
async function notesRefusalOf(r: Run, def: string): Promise<string> {
  const gap = (await notesRefusal(r.ctx, r.forge, WHO, def)).replace(/\n+$/, "");
  if (gap === "") return "";
  if (gap.startsWith("could not fetch ")) return gap;
  return `${gap}\nthe trailer counts only on a commit the epic already has, never in spec ship's own --message-file: on the release notes task, run jig task set <task> notes_through <sha>, ship that task into the epic, then run spec ship again`;
}

/** `spec_ship_final_raise <default>`: whether the change raises the declared version, in HEAD or only staged. */
async function finalRaises(ctx: JigCtx, def: string): Promise<boolean> {
  if ((await releaseRaise(ctx, def)) !== undefined) return true;
  const fork = await releaseFork(ctx, def, "HEAD");
  if (fork === "") return false;
  for (const f of VERSION_FILES) {
    const shown = await git(ctx, ctx.root, ["show", `:${f}`]);
    const now = versionIn(f, shown.code === 0 ? shown.stdout.toString("latin1") : "");
    if (now === "") continue;
    const old = versionIn(f, (await showPath(ctx, fork, f)) ?? "");
    if (old === "" || old === now) continue;
    const o = old.replace(/^v/, "");
    const n = now.replace(/^v/, "");
    if (releaseVersion(`v${o}`) !== undefined && releaseVersion(`v${n}`) !== undefined && !versionNewer(n, o)) continue;
    return true;
  }
  return false;
}

/** `spec_unchecked_items`: each unchecked roadmap item that is real work, not `fog:` and not a `<placeholder>`. */
export function uncheckedItems(roadmap: string): string[] {
  const item = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
  const prefix = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]${SP}*`);
  const items: string[] = [];
  for (const l of awkLines(roadmap)) {
    if (!item.test(l)) continue;
    const t = l.replace(prefix, "");
    if (!t.startsWith("<") && !t.startsWith("fog:")) items.push(t);
  }
  return items;
}

/** `spec_ship_final_ready <id> <branch> <default> <src>`: what still stands in the way of merging the epic, or "". */
export async function finalReady(ctx: JigCtx, forge: Forge, err: (t: string) => void, id: string, branch: string, def: string, src: string): Promise<string> {
  await forge.fetchBranches(WHO, [def]);
  const start = await freshBaseRef(ctx, def, WHO, err);
  if (start !== "HEAD" && !(await isAncestor(ctx, start, "HEAD"))) return `${branch} does not contain the latest ${def}`;
  if (exists(paths.join(specsDir(ctx.root), id))) return `the spec ${id} is on disk again`;
  const items = uncheckedItems((await showPath(ctx, src, `${AI_DIR}/specs/${id}/roadmap.md`)) ?? "");
  if (items.length > 0) return `the epic is not finished: ${items.length} roadmap item(s) unchecked, first: ${textOf(items[0] as string)}`;
  const tasks = await unmergedTasks(ctx, branch);
  if (tasks.length > 0) return `task(s) cut from ${branch} not merged into it: ${tasks.join(" ")}`;
  return "";
}

/** Whether a final pull request is merged by this run: what is printed before it is opened, whether it is opened as a draft, and what is said when it is left open. */
export interface FinalPlan {
  readonly merges: boolean;
  readonly draft: boolean;
  /** Lines printed before the pull request is opened. */
  readonly says: string;
  /** The line said after it, when the run leaves the merge to somebody; "" below level `merge`. */
  readonly hold: string;
}

/** Who merges the epic's final pull request, on data: <release> is the Release: line's level, "" for a feature epic. */
export function finalHold(o: { level: string; unattended: boolean; releaseMerge: string; release: string }): FinalPlan {
  const left = (hold: string): FinalPlan => ({ merges: false, draft: false, says: "", hold });
  const { release } = o;
  if (o.level !== "merge") return left("");
  if (o.unattended && release !== "" && o.releaseMerge !== "agent") return left("not merged: release.merge is human in this clone; the release's merge is the person's\n");
  if (!o.unattended) {
    if (release !== "") return left("not merged: the epic's final merge is the release, and outside an unattended run it is the human's\n");
    return left("not merged: the epic's final merge is the human's outside an unattended run\n");
  }
  const says = release !== "" ? `release: ${release}\n` : "";
  if (release === "major") return { merges: false, draft: true, says, hold: "not merged: a major release needs a human; the pull request is a draft\n" };
  return { merges: true, draft: false, says, hold: "" };
}

/** `finalHold` at <level>, the level this ship runs at, with this clone's `autopilot.unattended` and `release.merge`. */
export function finalMergePlan(ctx: JigCtx, level: string, release: string): FinalPlan {
  return finalHold({ level, unattended: unattended(ctx), releaseMerge: cfg(ctx, ctx.keys, "release.merge", "agent"), release });
}

/** The message and the title with the epic's issue named as `task ship` names it; <added> when the message's first line changed. */
export function issueNamed(message: Buffer, title: string, issue: string): { message: Buffer; title: string; added: boolean } {
  const subject = firstLine(message);
  const withIssue = issueSubject(subject, issue);
  const added = withIssue !== subject;
  return {
    message: added ? Buffer.concat([Buffer.from(`${withIssue}\n`, "latin1"), afterFirst(message)]) : message,
    title: title !== "" ? issueSubject(title, issue) : title,
    added,
  };
}

/** `spec_ship_final`: the epic's final pull request, merged at `merge` in an unattended run only. */
async function shipFinal(r: Run, id: string, level: string, branch: string, def: string, msg: string, title: string, body0: string, here0: string): Promise<void> {
  const { ctx, forge } = r;
  const rel = `${AI_DIR}/specs/${id}`;
  if (msg === "") throw die("spec ship: the final pull request commits; --message-file is required");
  await forge.fetchBranches(WHO, [def]);
  const start = await freshBaseRef(ctx, def, WHO, (t) => r.out.err(t));
  // Checked again although --finish checked it: the default branch may have moved since.
  if (start !== "HEAD" && !(await isAncestor(ctx, start, "HEAD"))) throw die(`spec ship: ${branch} does not contain the latest ${def}; merge ${def} into it first`);
  // The first pass, before finish/<id> is cut, committed or pushed: --finish may have been bypassed, so the epic's work is
  // audited again, and a finishing task here answers with its own gates
  // (adr-20261216-an-epic-is-finished-only-over-reviewed-work). On finish/<id> — a run again after a stop, a fix after the
  // pull request opened — it is not asked: what is added there is the epic pull request's human review's, as before.
  if (here0 !== `finish/${id}`) {
    if (start === "HEAD") throw die(`spec ship: ${def} exists neither here nor on origin, so the epic's work cannot be told from it; nothing was committed, pushed or opened`);
    const refusal = await r.epicCheck(ctx, { spec: id, epic: branch, head: "HEAD", baseRef: start, here: here0, step: "ship", say: (t) => r.out.err(t) });
    if (refusal !== "") throw die(`spec ship: ${refusal}\nNothing was committed, pushed or opened.`);
  }
  await checkStaged(ctx, WHO);
  const cached = await git(ctx, ctx.root, ["ls-files", "--cached", "--", `${rel}/`]);
  if (text(cached.stdout) !== "") {
    throw die(`spec ship: the removal of ${rel}/ is not staged; stage it first (with the version bump, when the roadmap has a Release: line)`);
  }
  const src = await removedSrc(ctx, id);
  const removed = (await showPath(ctx, src, `${rel}/roadmap.md`)) ?? "";
  const release = releaseCheck(WHO, `${rel}/roadmap.md`, removed);
  // The pull request that moves the epic's card names the issue the epic's items shared, as `task ship` does.
  const issue = sharedIssueChecked(WHO, id, removed, (v) => r.issueFromId(ctx, v), (t) => r.out.err(t));
  if (release === "") {
    // A feature epic: finished work, no release; the release is made apart, from a fresh default branch.
    if (await finalRaises(ctx, def)) {
      throw die(
        `spec ship: a feature epic does not raise the version; the release is made apart from it (jig-release). Take the version raise out of ${branch}, or declare the epic a release with a Release: line`,
      );
    }
  } else {
    // A release epic raises the version: its notes must describe everything that is on the default branch now.
    const gap = await notesRefusalOf(r, def);
    if (gap !== "") throw die(`spec ship: not sent: the epic raises the version, and ${gap}`);
  }
  const plan = finalMergePlan(ctx, level, release);
  if (plan.says !== "") r.say(plan.says);
  const draft = plan.draft;
  let body = body0;
  if (draft) {
    const rest = body0 !== "" ? fileBytes(r.cwd, body0) : afterFirst(fileBytes(r.cwd, msg));
    body = r.temps.file("jig-spec-body", Buffer.concat([Buffer.from("Needs a human: major release?\n\n"), rest]));
  }
  let named = msg;
  let titled = title;
  if (issue !== "") {
    const made = issueNamed(fileBytes(r.cwd, msg), title, issue);
    if (made.added) {
      named = r.temps.file("jig-spec-msg", made.message);
      r.say(`spec ship: issue ${issue} added to the message's first line\n`);
    }
    titled = made.title;
  }
  // The finishing task's ship is this one on the direct flow: its P2/P3 still open are deferred and every deferred one is
  // named in the commit and the body, as `task ship` does (adr-20261217-only-p0-and-p1-block-a-ship). The task's ledger is
  // the task domain's: the deferral comes in from cli/spec.ts, as the epic's audit does.
  // It is asked before finish/<id> is cut, once that name is known to be free, and again on it: a P0 or P1 recorded there
  // stops the run too (adr-20261216-an-epic-is-finished-only-over-reviewed-work, as amended).
  const finishBranch = `finish/${id}`;
  if (here0 !== finishBranch) await refuseBranchTaken(ctx, finishBranch, WHO);
  const lines = await r.deferFinishing(ctx, here0, r.say, branch);
  // The epic is never pushed to by a finish: the finish goes on `finish/<id>`, cut from it, the pull request's head.
  let head = here0;
  if (here0 !== finishBranch) {
    head = await cutOwnBranch(ctx, id, WHO, "finish");
    r.say(`switched to ${head}\n`);
  }
  if (lines.length > 0) {
    const added = (f: string): Buffer => {
      const of = fileBytes(r.cwd, f);
      return Buffer.concat([of, deferredTail(lines, of)]);
    };
    const holds = (f: string): boolean => /^Deferred findings:/m.test(fileBytes(r.cwd, f).toString("utf8"));
    if (!holds(named)) named = r.temps.file("jig-spec-msg", added(named));
    if (body !== "" && !holds(body)) body = r.temps.file("jig-spec-body", added(body));
    r.say(`spec ship: deferred findings named: ${lines.length}\n`);
  }
  // The decisions that differ from the request go where the reviewers read them. While the removal is still to be
  // committed (the spec is in HEAD), into that commit and the body; after that into the body alone.
  const marked = await differingAt(ctx, src, id);
  let count = 0;
  if (marked.length > 0) {
    const pending = src === (await sha(ctx, "HEAD"));
    const added = (of: Buffer): Buffer => {
      const tail = differsTail(marked, of.toString("utf8"));
      count = Math.max(count, differsNamed(tail));
      return Buffer.concat([of, Buffer.from(tail, "utf8")]);
    };
    // With no body file the body is the message's rest, so a block added to the message is in it already.
    if (body !== "" || !pending) {
      const was = body !== "" ? fileBytes(r.cwd, body) : afterFirst(fileBytes(r.cwd, named));
      body = r.temps.file("jig-spec-body", added(was));
    }
    if (pending) named = r.temps.file("jig-spec-msg", added(fileBytes(r.cwd, named)));
    if (count > 0) r.say(`spec ship: decisions that differ from the request named: ${count}\n`);
  }
  let wasOpen = false;
  let replaced = false;
  const url = await steps(r, level, head, def, named, titled, body, draft, "", { onOpen: () => void (wasOpen = true), onReplaced: () => void (replaced = true) });
  if (count > 0 && wasOpen && !replaced) r.say(differsCheck(WHO));
  if (!plan.merges) {
    if (plan.hold !== "") r.say(plan.hold);
    return;
  }
  const left = await finalReady(ctx, forge, (t) => r.out.err(t), id, branch, def, src);
  if (left !== "") {
    r.say(`not merged: ${left}\n`);
    return;
  }
  // The default branch may move while the pull request waits for CI: a release epic's notes are checked again.
  const lastCheck = release !== "" ? (): Promise<string> => notesRefusalOf(r, def) : undefined;
  const headSha = await sha(ctx, "HEAD");
  const merged = await forge.shipMerge(WHO, url, headSha, "merge-commit", r.say, lastCheck);
  // The finish branch goes with the release; the epic is never Jig's to delete.
  if (merged.merged) await shipLeave(ctx, forge, WHO, head, def, headSha, r.say);
}

/** `spec_ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]`. */
export async function specShip(init: () => Promise<JigCtx>, args: readonly string[], cwd: string, out: SpecOut, issueFromId: IssueReader, epicCheck: EpicFinishCheck, deferFinishing: FinishingDeferral): Promise<void> {
  if (args.length < 1) throw die("spec ship: missing spec id (usage: jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>])");
  const id = args[0] as string;
  let msg = "";
  let title = "";
  let body = "";
  for (let i = 1; i < args.length; i += 2) {
    const a = args[i] as string;
    if (a !== "--message-file" && a !== "--title" && a !== "--body-file") throw die(`spec ship: unexpected argument: ${a}`);
    if (i + 1 >= args.length) throw die(`spec ship: ${a} requires a value`);
    const v = args[i + 1] as string;
    if (a === "--message-file") msg = v;
    else if (a === "--title") title = v;
    else body = v;
  }
  if (!validId(id)) throw die(`spec ship: invalid spec id: ${id}`);
  const ctx = await init();
  const at = (f: string): string => (paths.isAbsolute(f) ? f : paths.join(cwd, f));
  if (msg !== "" && !isFile(at(msg))) throw die(`spec ship: --message-file: no such file: ${msg}`);
  if (body !== "" && !isFile(at(body))) throw die(`spec ship: --body-file: no such file: ${body}`);

  // The level first, before anything else changes (as `task ship`).
  const g = shipGit(ctx);
  if (!g.ok) throw die(`spec ship: invalid ${g.key}: ${g.level} (expected none|commit|push|pr|merge)`);
  if (g.level === "none") {
    out.err(`spec ship: ${g.key} is none in this clone; committing, pushing and the pull request are the human's\n`);
    throw new SpecExit(3);
  }
  const level = g.level;

  const temps = new Temps(ctx.env);
  const r: Run = { ctx, forge: new Forge(ctx, { at: undefined }, (t) => out.err(t)), out, cwd, temps, issueFromId, epicCheck, deferFinishing, say: (t) => out.out(bytesOf(t)) };
  try {
    const dir = paths.join(specsDir(ctx.root), id);
    const rel = `${AI_DIR}/specs/${id}`;
    const roadmap = `${rel}/roadmap.md`;
    const def = baseBranch(ctx);
    const here0 = await headBranch(ctx);
    if (here0 === "") throw die("spec ship: HEAD is detached; switch to a branch first");

    let mode: "declare" | "epic" | "final" | "remove";
    let line = "";
    let branch = "";
    if (isDir(dir)) {
      if (!isFile(paths.join(dir, "roadmap.md"))) throw die(`spec ship: ${rel} has no roadmap`);
      const l = epicOfFile(paths.join(dir, "roadmap.md"));
      if (l === undefined) throw die(`spec ship: ${roadmap} declares more than one epic; keep one Epic: line`);
      line = l;
      releaseCheck(WHO, roadmap, readByteString(paths.join(dir, "roadmap.md")) ?? "");
      mode = "declare";
      if (line !== "") {
        branch = textOf(epicBranch(line));
        if (epicState(line) !== "open") throw die(`spec ship: ${roadmap} marks epic ${branch} finished, as an older jig did; a finished epic's spec is removed now`);
        if (!(await branchNameOk(ctx, branch))) throw die(`spec ship: git rejects the branch name: ${branch}`);
        if (here0 === branch) mode = "epic";
        else {
          await r.forge.fetchBranches(WHO, [def]);
          const start = await freshBaseRef(ctx, def, WHO, (t) => out.err(t));
          if (start !== "HEAD" && (await epicAt(ctx, start, roadmap)) === `${epicBranch(line)} open`) mode = "epic";
        }
      }
    } else {
      // A removed spec with an open epic is the epic's final pull request; any other removal ships on a branch of its own.
      const src = await removedSrc(ctx, id);
      const t = await showPath(ctx, src, roadmap);
      const l = t === undefined ? "" : epicLine(t);
      if (l === undefined) throw die(`spec ship: the removed ${roadmap} declares more than one epic; keep one Epic: line`);
      if (t !== undefined && l !== "" && epicState(l) === "open") {
        mode = "final";
        branch = await removedEpic(ctx, id);
        await epicSite(ctx, WHO, branch, "an epic's final pull request");
        const other = await finishByTask(ctx, "ship", id, branch, here0);
        if (other !== "") throw die(`spec ship: ${other}`);
      } else mode = "remove";
    }

    r.say(`mode: ${mode}\n`);
    r.say(`spec ship: git level ${level} (${g.key})\n`);
    switch (mode) {
      case "declare":
        return await shipDeclare(r, id, level, here0, def, msg, title, body, line);
      case "epic":
        return await shipEpic(r, id, level, branch);
      case "final":
        return await shipFinal(r, id, level, branch, def, msg, title, body, here0);
      case "remove":
        return await shipRemove(r, id, level, here0, def, msg, title, body);
    }
  } finally {
    temps.clean();
  }
}
