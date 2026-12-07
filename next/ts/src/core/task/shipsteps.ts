// The steps of `jig task ship` that are not the forge's: the index it commits (adr-20261029-task-ship-stages-tracked-
// changes-and-refuses-new-files), the commit, the record of a ship waiting for CI, the branch let go after a merge
// (adr-20261007-a-merged-branch-leaves-with-its-work), the open findings handed to one triage task
// (adr-20261029-a-ship-hands-open-findings-to-one-triage-task), the issue a commit names, and the notice that nothing
// verifies the project. Ported from scripts/lib/common.sh (`jig_ship_staged`, `jig_ship_check_staged`, `_jig_ship_abs`,
// `jig_ship_untracked`, `jig_ship_stage_tracked`, `jig_ship_left_out`, `jig_ship_commit`, `jig_shipping_begin`,
// `jig_shipping_end`, `jig_ship_leave`, `jig_branch_leave`, `jig_branches_leave_origin`) and scripts/lib/task.sh
// (`_task_issue_ref`, `_task_issue_in_line`, `_task_issue_subject`, `_task_open_minor_findings`, `_task_ship_triage`,
// `_task_triage_md`, `_task_ship_still_on`, `_task_ship_resumed_done`, `_task_ship_unverified_notice`).

import { nowUtc, today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import type { Forge } from "../forge/forge.ts";
import { realNow } from "../forge/net.ts";
import { branchDeletable, cfgBool, checkedOut, recordedBranches } from "../housekeeping/branches.ts";
import { realPath } from "../storage/framework.ts";
import { removeQuiet } from "../storage/taskfiles.ts";
import { makeTempFile } from "../storage/verify-files.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { isDir, isFile, lexists, makeDirsOk, physicalDir, putFile, readText, removeQuietly } from "../storage/taskwrite.ts";
import { stagingInUse } from "../staging/parked.ts";
import { busyValue } from "../verify/busy.ts";
import { Profiles, cfgWords } from "../verify/profiles.ts";
import { taskBase } from "./current.ts";
import { taskNew } from "./new.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { recordChanged, rewriteState, rewriteStateRemove, warn } from "./write.ts";
import type { Say } from "./write.ts";

/** Where a ship's lines go: standard output. */
export type Out = (text: string) => void;

const EXCLUDED = [".ai/workspace", ".ai/runtime"];

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

function nonEmpty(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** `git -C <root> <args>` with its stderr passed through, as a bash call that does not silence it. */
async function gitLoud(ctx: JigCtx, err: Say, args: readonly string[]): Promise<number> {
  const r = await git(ctx, ctx.root, args);
  const e = text(r.stderr);
  if (e !== "") err(e);
  return r.code;
}

async function gitOut(ctx: JigCtx, args: readonly string[]): Promise<{ code: number; out: string }> {
  const r = await git(ctx, ctx.root, args);
  return { code: r.code, out: text(r.stdout) };
}

/** `git rev-parse --short <ref>`. */
export async function shortSha(ctx: JigCtx, ref: string): Promise<string> {
  return chomp((await gitOut(ctx, ["rev-parse", "--short", ref])).out);
}

// --- the index and the commit ---------------------------------------------------------------------------------------

/** `jig_ship_staged`: the paths staged, one a line. */
export async function staged(ctx: JigCtx): Promise<string[]> {
  return nonEmpty((await gitOut(ctx, ["diff", "--cached", "--name-only"])).out);
}

/** `jig_ship_check_staged <who>`: refuse, changing nothing, when anything under .ai/workspace/ or .ai/runtime/ is staged. */
export async function checkStaged(ctx: JigCtx, who: string): Promise<void> {
  const bad = (await staged(ctx)).filter((p) => p.startsWith(".ai/workspace/") || p.startsWith(".ai/runtime/"));
  if (bad.length > 0) throw die(`${who}: staged changes under .ai/workspace/ or .ai/runtime/ are not shippable:\n${bad.join("\n")}`);
}

/** `_jig_ship_abs <file>`: the file with its directory's links resolved; "" when the directory does not exist. */
function shipAbs(file: string): string {
  const d = physicalDir(paths.dirname(file));
  return d === undefined ? "" : paths.join(d, paths.basename(file));
}

/** `jig_ship_untracked [<file>...]`: the files git neither tracks nor ignores, but the workspace, the runtime and the inputs. */
export async function untracked(ctx: JigCtx, inputs: readonly string[]): Promise<string[]> {
  let root: string;
  try {
    root = realPath(ctx.root);
  } catch {
    root = ctx.root;
  }
  const given = inputs.filter((f) => f !== "").map(shipAbs);
  const out: string[] = [];
  for (const p of nonEmpty((await gitOut(ctx, ["ls-files", "--others", "--exclude-standard"])).out)) {
    if (EXCLUDED.some((x) => p === x || p.startsWith(`${x}/`))) continue;
    const abs = `${root}/${p}`;
    if (given.includes(abs)) continue;
    out.push(p);
  }
  return out;
}

/** `jig_ship_stage_tracked <who> [<file>...]`: with nothing staged, stage the tracked changes; a new file refuses. */
export async function stageTracked(ctx: JigCtx, who: string, inputs: readonly string[], out: Out, err: Say): Promise<void> {
  if ((await staged(ctx)).length > 0) return;
  const loose = await untracked(ctx, inputs);
  if (loose.length > 0) {
    throw die(
      `${who}: nothing is staged, and these files are not tracked by git:\n${loose.join("\n")}\nA new file is never staged for you: stage the ones that belong to the change (git add <path>), ignore or remove the rest. Once anything is staged, that index is the commit, so stage the changes to tracked files too (git add -u), and run again.`,
    );
  }
  if ((await gitLoud(ctx, err, ["add", "-u", "--", ".", ...EXCLUDED.map((x) => `:(exclude)${x}`)])) !== 0) throw die(`${who}: git add -u failed`);
  const now = await staged(ctx);
  if (now.length > 0) out(`${who}: nothing was staged; staged the tracked changes:\n${now.join("\n")}\n`);
}

/** `jig_ship_left_out [<file>...]`: what the index would leave in the working tree. */
export async function leftOut(ctx: JigCtx, inputs: readonly string[]): Promise<string[]> {
  const diff = nonEmpty((await gitOut(ctx, ["diff", "--name-only", "--", ".", ...EXCLUDED.map((x) => `:(exclude)${x}`)])).out);
  return [...diff, ...(await untracked(ctx, inputs))];
}

/** `jig_ship_commit <who> <message-file> [<file>...]`: commit the index as it is; an empty index with tracked changes refuses. */
export async function shipCommit(ctx: JigCtx, who: string, messageFile: string, inputs: readonly string[], out: Out, err: Say): Promise<void> {
  if ((await staged(ctx)).length > 0) {
    if ((await gitLoud(ctx, err, ["commit", "-F", messageFile])) !== 0) throw die(`${who}: git commit failed`);
    out(`committed ${await shortSha(ctx, "HEAD")}\n`);
    const left = await leftOut(ctx, [messageFile, ...inputs]);
    if (left.length > 0) warn(err, `${who}: these changes are not part of this commit; stage them and ship again if they belong to it:\n${left.join("\n")}`);
    return;
  }
  const unstaged = nonEmpty((await gitOut(ctx, ["diff", "--name-only"])).out);
  if (unstaged.length > 0) {
    throw die(
      `${who}: nothing is staged, and these tracked files have changes that are not:\n${unstaged.join("\n")}\nShipping now would carry whatever the branch already holds and leave the change behind. Stage it and run again.`,
    );
  }
  const loose = await untracked(ctx, [messageFile, ...inputs]);
  if (loose.length > 0) warn(err, `${who}: nothing is staged, and these files are not tracked by git:\n${loose.join("\n")}`);
  out("nothing staged; no commit\n");
}

// --- the record of a ship waiting for CI ----------------------------------------------------------------------------

function shippingFile(ctx: JigCtx, id: string): string {
  if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "shipping", id);
}

/**
 * `jig_shipping_begin <id>`: the record that this process waits for CI and merges itself; its deadline is the CI timeout
 * plus a quarter of an hour, none when agent.ci_timeout is not whole minutes. Returns whether the record was written.
 */
export function shippingBegin(ctx: JigCtx, id: string, err: Say): boolean {
  const file = shippingFile(ctx, id);
  if (!makeDirsOk(paths.dirname(file))) return false;
  const t = cfg(ctx, ctx.keys, "agent.ci_timeout", "30");
  // real clock: the deadline is a wait, ended by the clock the verify runs on
  const deadline = /^[0-9]{1,4}$/.test(t) ? `deadline: ${realNow() + Number(t) * 60 + 900}\n` : "";
  try {
    putFile(file, `pid: ${ownPid()}\nsince: ${nowUtc(ctx.clock)}\n${deadline}`, paths.join(paths.dirname(file), `.tmp.${id}.${ownPid()}`));
  } catch {
    return false;
  }
  recordChanged(ctx, err);
  return true;
}

/** `jig_shipping_end <id>`: remove the record when it is this process's. */
export function shippingEnd(ctx: JigCtx, id: string, err: Say): void {
  const file = shippingFile(ctx, id);
  if (!isFile(file)) return;
  if ((busyValue(file, "pid") ?? "") !== String(ownPid())) return;
  removeQuietly(file);
  recordChanged(ctx, err);
}

// --- leaving the merged branch --------------------------------------------------------------------------------------

async function ok(ctx: JigCtx, args: readonly string[]): Promise<boolean> {
  return (await git(ctx, ctx.root, args)).code === 0;
}

/** `jig_branches_leave_origin <who> <branch> <sha>`: delete the branch on origin while it is still at <sha>. */
async function leaveOrigin(ctx: JigCtx, forge: Forge, who: string, b: string, sha: string): Promise<string> {
  await forge.originAccount(who, "read", "push");
  const r = await forge.gitOrigin(["push", "--porcelain", `--force-with-lease=refs/heads/${b}:${sha}`, "origin", `:refs/heads/${b}`]);
  const done = r.stdout.split("\n").some((l) => {
    const f = l.split("\t");
    return f[0] === "-" && f[1] === `:refs/heads/${b}`;
  });
  return done ? `${who}: deleted branch ${b} on origin` : `${who}: kept branch ${b} on origin: it is no longer at the merged commit, or origin refused`;
}

/**
 * `jig_branch_leave <who> <branch> <sha> [<merged>]`: let the merged branch go, here and, with <sha>, on origin while it
 * is still at <sha>; <merged> (default <sha>) is the commit a branch `git branch -d` refuses is measured against.
 */
export async function branchLeave(ctx: JigCtx, forge: Forge, who: string, b: string, sha: string, out: Out, merged0: string = sha): Promise<void> {
  if (!cfgBool(ctx, "git.delete_merged_branches", true)) return;
  if (!branchDeletable(ctx, b, () => recordedBranches(ctx))) return;
  if (await checkedOut(ctx, b)) {
    out(`${who}: kept branch ${b}: it is checked out in a worktree\n`);
    return;
  }
  if (await ok(ctx, ["show-ref", "--verify", "--quiet", `refs/heads/${b}`])) {
    if (!(await ok(ctx, ["branch", "-q", "-d", b]))) {
      const t = await gitOut(ctx, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}^{commit}`]);
      const tip = t.code === 0 ? chomp(t.out) : "";
      const merged = /[^0-9a-f]/.test(merged0) ? "" : merged0;
      if (
        merged === "" ||
        tip === "" ||
        (await checkedOut(ctx, b)) ||
        !(await ok(ctx, ["merge-base", "--is-ancestor", tip, merged])) ||
        !(await ok(ctx, ["update-ref", "-d", `refs/heads/${b}`, tip]))
      ) {
        out(`${who}: kept branch ${b}: git does not see all of its commits merged\n`);
        return;
      }
      await ok(ctx, ["config", "--remove-section", `branch.${b}`]);
    }
    out(`${who}: deleted branch ${b}\n`);
  }
  if (sha === "") return;
  if (!(await forge.hasOrigin())) return;
  await forge.originAccount(who, "read", "push");
  const said = await leaveOrigin(ctx, forge, who, b, sha);
  if (said.endsWith(`: deleted branch ${b} on origin`)) {
    out(`${said}\n`);
    return;
  }
  const ls = await forge.gitOrigin(["ls-remote", "--heads", "origin", `refs/heads/${b}`]);
  if (ls.code === 0 && chomp(ls.stdout) === "") {
    await ok(ctx, ["branch", "-q", "-d", "-r", `origin/${b}`]);
    return;
  }
  out(`${who}: kept branch ${b} on origin: it is no longer at the merged commit, or origin refused\n`);
}

/**
 * `jig_ship_leave <who> <branch> <base> <sha>`: after a merge this run made, put this checkout back on <base>, bring it up
 * to origin's and let the branch go. A linked worktree is never moved. Returns the branch this checkout went back on
 * (JIG_SHIP_BACK_ON), "" when it did not move.
 */
export async function shipLeave(ctx: JigCtx, forge: Forge, who: string, b: string, base: string, sha: string, out: Out): Promise<string> {
  let backOn = "";
  if (!cfgBool(ctx, "git.delete_merged_branches", true)) return backOn;
  if (!branchDeletable(ctx, b, () => recordedBranches(ctx))) return backOn;
  if (b === base) return backOn;
  const cur = chomp((await gitOut(ctx, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out);
  if (cur === b) {
    if (!paths.same(cloneRoot(ctx.root), ctx.root)) {
      out(`${who}: kept branch ${b}: it is checked out in this worktree; housekeeping deletes both once its task is closed\n`);
      return backOn;
    }
    if (!(await ok(ctx, ["checkout", "-q", base]))) {
      out(`${who}: kept branch ${b}: this checkout cannot switch to ${base}; housekeeping deletes it once its task is closed\n`);
      return backOn;
    }
    backOn = base;
    await forge.fetchBranches(who, [base]);
    if ((await ok(ctx, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`])) && !(await ok(ctx, ["merge", "--ff-only", "-q", `refs/remotes/origin/${base}`]))) {
      out(`${who}: back on ${base}, which could not be fast-forwarded to origin/${base}\n`);
    } else out(`${who}: back on ${base}\n`);
  }
  await branchLeave(ctx, forge, who, b, sha, out);
  return backOn;
}

// --- the issue a commit names ---------------------------------------------------------------------------------------

/** `_task_issue_ref <issue>`: `#123` for an issue of digits, else as it is. */
export function issueRef(issue: string): string {
  return /^[0-9]+$/.test(issue) && issue !== "" ? `#${issue}` : issue;
}

/** `_task_issue_in_line <line> <ref>`: <ref> is a word of <line>, no letter, digit or `_` beside it. */
function issueInLine(line: string, ref: string): boolean {
  if (ref === "") return false;
  let from = 0;
  for (;;) {
    const p = line.indexOf(ref, from);
    if (p < 0) return false;
    const before = p > 0 ? line.charAt(p - 1) : "";
    const after = line.charAt(p + ref.length);
    if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) return true;
    from = p + 1;
  }
}

/** `_task_issue_subject <line> <issue>`: <line> naming <issue>: `SRD-2455 <line>`, or `<line> (#123)` for digits. */
export function issueSubject(line0: string, issue: string): string {
  const ref = issueRef(issue);
  const line = line0.replace(/\r$/, "");
  if (line === "" || issueInLine(line, ref)) return line0;
  return ref.startsWith("#") ? `${line} (${ref})` : `${ref} ${line}`;
}

// --- the open findings, handed to a triage task ---------------------------------------------------------------------

/** `_task_open_minor_findings <id>`: the open P2 and P3 lines of the ledger. */
export function openMinorFindings(ctx: JigCtx, id: string): string[] {
  const t = readText(paths.join(workspaceDir(ctx, id), "findings"));
  if (t === undefined) return [];
  return t.split("\n").filter((l) => {
    const f = l.split("\t");
    return (f[1] === "P2" || f[1] === "P3") && f[2] === "open";
  });
}

/** `_task_triage_md <id> <pr-url> <findings>`: the triage task's task.md. */
function triageMd(ctx: JigCtx, id: string, url: string, open: readonly string[]): string {
  let s = `# Triage the open findings of ${id}\n\n## Goal\n\n`;
  s += `Decide each open finding of ${id} with a person: file a task for it, or dismiss it with a reason.\n`;
  s += `Once each is decided, close this task as done: \`jig task set ${id}-findings status consolidated\`.\n\n`;
  s += `## Source\n\n- Task: ${id}\n- Pull request: ${url}\n- Handed over by \`jig task ship ${id}\` on ${today(ctx.clock)}\n\n`;
  s += "## Findings\n\n";
  for (const l of open) {
    if (l === "") continue;
    const f = l.split("\t");
    s += `- ${f[0] ?? ""} · ${f[1] ?? ""} · ${f[3] ?? ""} — ${f[4] ?? ""}\n`;
  }
  s += "\n## Notes\n\n<!-- What was decided for each finding: the task filed for it, or why it was dismissed. -->\n";
  return s;
}

/**
 * `_task_ship_triage <id> <pr-url>`: hand the open P2/P3 to one triage task, filed not started and not queued, linked
 * both ways in state. Never stops the ship: whatever goes wrong is a warning on stdout. `task new` runs in this process.
 */
export async function shipTriage(ctx: JigCtx, id: string, url: string, out: Out, err: Say): Promise<void> {
  const open = openMinorFindings(ctx, id);
  if (open.length === 0) return;
  const n = open.length;
  const tid = `${id}-findings`;
  if (!validTaskId(tid)) {
    out(`task ship: warning: ${n} open finding(s) not handed over: ${tid} is not a valid task id\n`);
    return;
  }
  const tdir = workspaceDir(ctx, tid);
  const known = stateGet(ctx, id, "triage_task");
  if (known !== "" && validTaskId(known) && isFile(paths.join(workspaceDir(ctx, known), "state"))) {
    out(`task ship: ${n} open finding(s) already handed to ${known}\n`);
    return;
  }
  if (lexists(tdir)) {
    if (stateGet(ctx, tid, "triage_of") === id) {
      await rewriteState(ctx, id, "task ship", "triage_task", tid, err);
      out(`task ship: ${n} open finding(s) already handed to ${tid}\n`);
    } else out(`task ship: warning: ${n} open finding(s) not handed over: task ${tid} already exists and is not their triage\n`);
    return;
  }
  const tmp = ctx.env["TMPDIR"] ?? "";
  const md = makeTempFile(tmp !== "" ? tmp.replace(/\/+$/, "") || "/" : "/tmp", "jig-triage-md");
  if (md === undefined) throw die("task ship: cannot make a temporary file");
  let said = "";
  let failed = false;
  try {
    putFile(md, Buffer.from(triageMd(ctx, id, url, open), "utf8"), `${md}.tmp`);
    await taskNew(ctx, [tid, "--from", md], () => Promise.resolve(""), (t) => (said += t));
  } catch (e) {
    failed = true;
    said += `jig: error: ${e instanceof JigError || e instanceof Error ? e.message : String(e)}\n`;
  } finally {
    removeQuiet(md);
  }
  if (failed || !isFile(paths.join(tdir, "state"))) {
    const last = chomp(said).split("\n").pop() ?? "";
    out(`task ship: warning: ${n} open finding(s) not handed over: ${last.replace(/^jig: error: /, "")}\n`);
    return;
  }
  await rewriteState(ctx, tid, "task ship", "triage_of", id, err);
  await rewriteState(ctx, id, "task ship", "triage_task", tid, err);
  out(`task ship: ${n} open finding(s) handed to task ${tid}\n`);
}

// --- small notices --------------------------------------------------------------------------------------------------

/** `_task_ship_still_on <id> [<why>]`: an autopilot run still on is told how to go on. */
export function stillOn(ctx: JigCtx, id: string, why: string, out: Out): void {
  if (stateGet(ctx, id, "autopilot") !== "on") return;
  out(`autopilot: the run of ${id} is still on: ship again once it can merge, or end it: jig task autopilot ${id} end --reason "not merged: ${why !== "" ? why : "<why>"}"\n`);
}

/** `_task_ship_resumed_done <id> <draft> <staging>`: a non-draft ship has shipped the fix a person took the task back for. */
export async function resumedDone(ctx: JigCtx, id: string, draft: boolean, staging: string, err: Say): Promise<void> {
  if (draft) return;
  if (stateGet(ctx, id, "park_resumed_at") === "") return;
  if (staging === "") {
    if ((await stagingInUse(ctx)) === undefined) return;
    if (taskBase(ctx, id) !== cfg(ctx, ctx.keys, "git.base_branch", "main")) return;
  }
  await rewriteStateRemove(ctx, id, "task ship", "park_resumed_at", err);
}

/** `_task_ship_unverified_notice`: no profile but a fallback covers the project, so nothing verifies what ships. */
export function unverifiedNotice(ctx: JigCtx, out: Out): void {
  const p = new Profiles(ctx, () => undefined);
  const installed = p.installedDir();
  let names: string[];
  try {
    const st = p.stack([]);
    names = "error" in st ? [...new Set(["generic", ...cfgWords(ctx, "profiles", "generic")])] : st.names;
  } catch {
    return;
  }
  for (const name of names) {
    let dir: string;
    try {
      dir = p.dir(installed, name);
    } catch {
      continue;
    }
    if (!isDir(dir)) continue;
    if (!p.isFallback(dir)) return;
  }
  out("task ship: no profile covers this project, so nothing verifies it; this ships unverified\n");
}
