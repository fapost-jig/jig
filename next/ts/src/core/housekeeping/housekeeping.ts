// `jig housekeeping` (cmd_housekeeping of scripts/lib/housekeeping.sh; domains/housekeeping, ADR-0005, ADR-0006):
// reconcile task workspaces with where their work stands and retire what is finished. Deterministic and unattended: no
// prompt, every decision written to the log, so that it can be reconstructed afterwards from the log alone.
// On GitHub and GitLab alike (the merge request list, the reviews of staging merge requests), and on the staging flow (each
// task's staging state, the drift report, a pull request into staging).

import { changeTask } from "../storage/taskchange.ts";
import { stateValue } from "../storage/flat.ts";
import type { JigCtx } from "../context.ts";
import { nowUtc, today } from "../clock.ts";
import { JigError, die } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import { recordTask } from "../metrics/derive.ts";
import { mustReadLedger, unreadLedger } from "../metrics/ledger.ts";
import { captureSpend } from "../metrics/spend.ts";
import { trimStore } from "../metrics/store.ts";
import { OwnTree } from "../owntree/owntree.ts";
import { paths } from "../os/paths.ts";
import { queuePrune } from "../queue/prune.ts";
import { recordNewestRelease } from "../release.ts";
import { trashDest } from "../spec/draft.ts";
import { readForgeCache } from "../staging/forgecache.ts";
import { driftLines, stagingDrift } from "../staging/drift.ts";
import type { DriftRow } from "../staging/drift.ts";
import { stagingInUse, stagingStates } from "../staging/parked.ts";
import type { Row } from "../staging/parked.ts";
import { redraw } from "../status/dirty.ts";
import { pageTouchLater } from "../status/status.ts";
import { cfg } from "../storage/config.ts";
import {
  claim,
  entryNames,
  isDir,
  isFile,
  lstatKind,
  mkdirsOk,
  move,
  physicalDir,
  removeAll,
  removeQuiet,
  rmdirQuiet,
  stateWithKey,
  writeOk,
} from "../storage/housekeeping.ts";
import { queueFile } from "../storage/queue.ts";
import { cloneRoot, revisionBump } from "../storage/revision.ts";
import { readStateValue, taskDir, validTaskId } from "../storage/state-read.ts";
import { taskBase } from "../task/current.ts";
import { workspaceRoot } from "../task/workspace.ts";
import { busyHolder, realBusyIo } from "../verify/busy.ts";
import { branchSweep, cfgBool, taskBranchName } from "./branches.ts";
import { finishedBranch, leaveBlockers, leaveForBase } from "../checkout/leave.ts";
import { housekeepingDecide } from "./decide.ts";
import { hkLog, hkLogAt, logFile, runtimeDir, trimLog } from "./log.ts";
import { baseReflog, released, remoteState, unknownReason } from "./remote.ts";
import type { RemoteWorld } from "./remote.ts";
import { captureCiRuns } from "./ci-runs.ts";
import { captureExternalReview } from "./external-review.ts";
import { forgeCacheWrite, forgeInit } from "./forgefacts.ts";
import type { ForgeWorld } from "./forgefacts.ts";
import { printReport } from "./report.ts";
import type { ReportRow } from "./report.ts";
import { neverStarted } from "./started.ts";
import type { StartedWorld } from "./started.ts";
import { fileSweep } from "./sweep.ts";
import { checkoutKeep, taskWorktrees, worktreeFor, worktreeRetire } from "./worktree.ts";
import type { WorktreeSay } from "./worktree.ts";

export const HOUSEKEEPING_USAGE = "usage: jig housekeeping [--dry-run] [--verbose]";

/** How long a claimed lock still counts as live without a reachable pid behind it (`_hk_lock_ttl`). */
const LOCK_TTL = 3600;

export interface HkOut {
  out(text: string): void;
  err(text: string): void;
}

/** `jig_duration_seconds <d>`: 7d, 12h, 30m, 45s or a bare number of days. */
export function durationSeconds(d: string): number {
  const m = /^([0-9]*)([dhms]?)$/.exec(d);
  const n = m?.[1] ?? "";
  if (m === null || n === "") throw die(`invalid duration: ${d}`);
  const v = Number.parseInt(n, 10);
  switch (m[2]) {
    case "h":
      return v * 3600;
    case "m":
      return v * 60;
    case "s":
      return v;
    default:
      return v * 86400;
  }
}

/** `_hk_days_since <YYYY-MM-DD>`: whole days since that day's local midnight, 0 when it does not read as a day. */
export function daysSince(d: string, now: number): number {
  const m = /^([0-9]{1,4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(d);
  if (m === null) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return 0;
  const t = new Date(y, mo - 1, day, 0, 0, 0);
  if (y < 100) t.setFullYear(y);
  return Math.trunc((now - Math.floor(t.getTime() / 1000)) / 86400);
}

/** `_hk_lock_acquire <dir>`: false only while a live run holds it; a directory that will not be made fails open. */
function lockAcquire(ctx: JigCtx, dir: string): boolean {
  mkdirsOk(dir);
  const take = (): boolean => {
    if (mkdirsOk(`${dir}/busy`) && claim(`${dir}/busy/run`)) {
      writeOk(`${dir}/busy/run`, `checkout: ${ctx.root}\npid: ${ownPid()}\n`);
      return true;
    }
    return false;
  };
  if (take()) return true;
  if (isDir(`${dir}/busy`)) {
    if (busyHolder(realBusyIo, dir, LOCK_TTL) !== undefined) return false;
    removeQuiet(`${dir}/busy/run`);
    rmdirQuiet(`${dir}/busy`);
  }
  take();
  return true;
}

/** `_hk_lock_release <dir>`: only the exact record this run made. */
function lockRelease(dir: string): void {
  if (!dir.endsWith("/.ai/runtime/housekeeping-lock")) return;
  removeQuiet(`${dir}/busy/run`);
  rmdirQuiet(`${dir}/busy`);
}

/** `_hk_fetch <dry>`: refresh the remote refs once per run; a failure leaves the run on local state. */
async function fetchOrigin(ctx: JigCtx, forge: Forge, dry: boolean, fw: ForgeWorld): Promise<void> {
  if (!cfgBool(ctx, "housekeeping.fetch", true) || dry) return;
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", "HEAD"])).code !== 0) return;
  if (!(await forge.hasOrigin())) return;
  await forge.originAccount("housekeeping", "read");
  const r = await forge.gitOrigin(["fetch", "--quiet", "--no-prune", "origin"]);
  if (r.code !== 0) fw.stale = true;
}

/** `_hk_check_latest_release <dry> <runtime>`: the newest jig release, for `jig status` (`jig_release_check_record`). */
async function checkLatestRelease(ctx: JigCtx, dry: boolean): Promise<void> {
  if (!cfgBool(ctx, "housekeeping.fetch", true) || dry) return;
  const runtime = runtimeDir(ctx);
  if (!mkdirsOk(runtime)) return;
  await recordNewestRelease(ctx, paths.join(runtime, "latest-release"));
}

/** Keep the status page's flags as they were around a call that must not mark it (bash ran these in a subshell or a child). */
async function quietly<T>(f: () => Promise<T>): Promise<T> {
  const dirty = redraw.dirty;
  const flush = redraw.flush;
  try {
    return await f();
  } finally {
    redraw.dirty = dirty;
    redraw.flush = flush;
  }
}

/** `_hk_queue_prune <dry>`: `jig queue prune`, its lines printed when it took anything out; a refusal is a warning. */
async function hkQueuePrune(ctx: JigCtx, dry: boolean, o: HkOut): Promise<void> {
  if (!isFile(queueFile(ctx))) return;
  let said = "";
  try {
    said = await quietly(() => queuePrune(ctx, { dryRun: dry, revision: undefined }, false, (t) => (said += t)));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    o.err(`jig: warning: housekeeping: the queue was not pruned: ${msg}\n`);
    return;
  }
  const out = said.replace(/\n+$/, "");
  if (out !== "queue: no finished task to take out") o.out(`${out}\n`);
}

/** `_task_archive <id> <reason>`: the task domain's one writer of `archived`, asked for one task; its refusal, if any. */
async function archiveTask(ctx: JigCtx, id: string, reason: string, warn: (text: string) => void): Promise<string> {
  try {
    await workspaceRoot(ctx, id, "task archive");
    const status = readStateValue(ctx, id, "status") ?? "";
    if (status === "archived") return `task archive: task ${id} is already archived`;
    if (status !== "active" && status !== "ready" && status !== "abandoned") return `task archive: task ${id} is ${status}; only an unfinished task is archived`;
    await quietly(async () => {
      const day = today(ctx.clock);
      // The status is asked again of the state as it is written over: a task closed or archived meanwhile is left as it is.
      changeTask(ctx, id, { warn }, (e) => {
        let t = e.read("state") ?? "";
        if (stateValue(t, "status") !== status) throw new Error(`its status changed from ${status} meanwhile`);
        for (const [k, v] of [["archived_from", status], ["archived_reason", reason], ["archived_at", day], ["status", "archived"]] as const) t = stateWithKey(t, k, v, day);
        e.put("state", t);
      });
      revisionBump(ctx.root, ctx.clock);
      if (isFile(queueFile(ctx))) {
        try {
          await queuePrune(ctx, { dryRun: false, revision: undefined }, true, () => undefined);
        } catch {
          // `_task_queue_prune` warns, and the warning went with the subshell's stderr.
        }
      }
    });
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** `_hk_purge <id>`: move the workspace to trash; its destination. Contains no deletion (ADR-0006, phase one). */
function purge(ctx: JigCtx, id: string): string {
  const dir = taskDir(ctx, id);
  if (!isDir(dir)) throw die(`housekeeping: not a directory: ${dir}`);
  const expect = physicalDir(paths.join(ctx.root, ".ai", "workspace", "tasks")) ?? "";
  const real = physicalDir(dir) ?? "";
  if (expect === "" || !real.startsWith(`${expect}/`)) throw die(`housekeeping: refusing to move a path outside ${expect}: ${dir}`);
  const dest = trashDest(ctx.root, ctx.clock, id);
  mkdirsOk(paths.dirname(dest));
  move(dir, dest);
  return dest;
}

/** `_hk_task_facts <id>`: the attributes a purged task takes with it, as log fields. */
function taskFacts(ctx: JigCtx, id: string): string {
  const out: string[] = [];
  const cls = readStateValue(ctx, id, "class") ?? "";
  const created = readStateValue(ctx, id, "created_at") ?? "";
  const cons = readStateValue(ctx, id, "knowledge_consolidated") ?? "";
  if (cls !== "") out.push(`class=${cls}`);
  if (created !== "") out.push(`created=${created}`);
  if (cons !== "") out.push(`consolidated=${cons}`);
  return out.join(" ");
}

/** `_hk_trash_expire <dry> <ttl_days>`: phase two of ADR-0006; the age is the directory's name, not its mtime. */
function trashExpire(ctx: JigCtx, dry: boolean, ttl: number, o: HkOut): void {
  const trash = paths.join(runtimeDir(ctx), "trash");
  if (!isDir(trash)) return;
  const days = entryNames(trash)
    .filter((n) => lstatKind(paths.join(trash, n)) === "dir")
    .sort((a, b) => Buffer.compare(Buffer.from(`${trash}/${a}`), Buffer.from(`${trash}/${b}`)));
  for (const day of days) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)) continue;
    const age = daysSince(day, ctx.clock.epoch());
    if (!(age > ttl)) continue;
    const entry = paths.join(trash, day);
    const real = physicalDir(entry) ?? "";
    if (!real.startsWith(`${physicalDir(trash) ?? ""}/`)) throw die(`housekeeping: refusing to delete outside ${trash}: ${entry}`);
    if (dry) o.out(`would-delete trash/${day} (${age} days old)\n`);
    else {
      removeAll(entry);
      o.out(`delete trash/${day} (${age} days old)\n`);
      hkLogAt(ctx, `trash=${day} action=delete age=${age}d`);
    }
  }
}

/** `find <tasks> -mindepth 2 -maxdepth 2 -name state -type f | LC_ALL=C sort`: the task directories holding a state. */
function stateDirs(ctx: JigCtx): string[] {
  const tasks = paths.join(ctx.root, ".ai", "workspace", "tasks");
  if (lstatKind(tasks) !== "dir") return [];
  return entryNames(tasks)
    .filter((n) => lstatKind(paths.join(tasks, n)) === "dir" && lstatKind(paths.join(tasks, n, "state")) === "file")
    .sort((a, b) => Buffer.compare(Buffer.from(`${a}/state`), Buffer.from(`${b}/state`)));
}

/** The staging flow as the run reads it once: the branch ("" off a sound staging flow), each task's state, the drift rows. */
interface StagingWorld {
  readonly branch: string;
  readonly states: ReadonlyMap<string, "on" | "behind">;
  readonly driftRows: readonly DriftRow[];
}

/**
 * `_hk_staging_init`: on a sound staging flow, the staging branch and every started task's staging state, in one walk
 * after this run's fetch: derived every run, like the remote state, and written into no task's state (ADR-0005).
 */
async function stagingInit(ctx: JigCtx, ids: readonly string[]): Promise<StagingWorld> {
  const branch = await stagingInUse(ctx);
  if (branch === undefined) return { branch: "", states: new Map(), driftRows: [] };
  const rows: Row[] = [];
  const driftRows: DriftRow[] = [];
  for (const id of ids) {
    if (!validTaskId(id)) continue;
    const b = readStateValue(ctx, id, "branch") ?? "";
    if (b === "") continue;
    const base = taskBase(ctx, id);
    rows.push({ id, branch: b, base });
    // The drift report's rows add the promotion this checkout opened.
    driftRows.push({ id, branch: b, base, promote: readStateValue(ctx, id, "promote_url") ?? "" });
  }
  return { branch, states: await stagingStates(ctx, branch, rows), driftRows };
}

/**
 * `_hk_staging_drift`: the staging drift report, a `staging: ` line each as `jig status` prints them, read from git after
 * this run's fetch and from the forge cache this run wrote (on a dry run, the last one). Nothing off a sound staging flow.
 */
async function stagingDriftReport(ctx: JigCtx, st: StagingWorld, o: HkOut): Promise<void> {
  if (st.branch === "") return;
  const d = await stagingDrift(ctx, st.branch, st.driftRows, await readForgeCache(ctx));
  if (d === undefined) return;
  for (const line of driftLines(st.branch, d)) o.out(`${line}\n`);
}

/**
 * The main checkout stands on a finished task's branch: take it back to the base branch when nothing is in the way, say
 * why not when something is (adr-20261216-a-finished-branch-leaves-the-checkout). A task's own worktree is never moved
 * here; `worktreeRetire` takes it. The branch itself is the sweep's to delete, by its own rules.
 */
async function leaveFinishedBranch(ctx: JigCtx, dry: boolean, o: HkOut): Promise<void> {
  if (!paths.same(cloneRoot(ctx.root), ctx.root)) return;
  const f = await finishedBranch(ctx);
  if (f.finished === undefined) return;
  const blocked = (await leaveBlockers(ctx, f, "auto"))[0];
  if (blocked !== undefined) {
    o.out(`housekeeping: left this checkout on ${f.branch}: ${blocked.text}\n`);
    if (!dry) hkLogAt(ctx, `checkout=${ctx.root} action=keep-on branch=${f.branch} reason=${blocked.code}`);
    return;
  }
  if (dry) {
    o.out(`would switch this checkout from ${f.branch} to ${f.base}\n`);
    return;
  }
  const r = await leaveForBase(ctx, f);
  if (!r.ok && r.headMoved === true) {
    o.out(`housekeeping: left this checkout alone: ${r.error}\n`);
    hkLogAt(ctx, `checkout=${ctx.root} action=keep-on branch=${f.branch} reason=checkout-moved`);
    return;
  }
  if (!r.ok) {
    o.out(`housekeeping: left this checkout on ${f.branch}: git cannot switch to ${f.base}${r.error !== "" ? `: ${r.error}` : ""}\n`);
    hkLogAt(ctx, `checkout=${ctx.root} action=keep-on branch=${f.branch} reason=switch-failed`);
    return;
  }
  o.out(`housekeeping: switched this checkout from ${f.branch} to ${f.base} (${f.finished})\n`);
  hkLogAt(ctx, `checkout=${ctx.root} action=switch from=${f.branch} to=${f.base}`);
}

/** The arguments of `jig housekeeping`, read after the project is required. */
export function parseHousekeeping(args: readonly string[]): { dry: boolean; verbose: boolean } {
  let dry = false;
  let verbose = false;
  for (const a of args) {
    if (a === "--dry-run") dry = true;
    else if (a === "--verbose") verbose = true;
    else throw die(HOUSEKEEPING_USAGE);
  }
  return { dry, verbose };
}

/** `cmd_housekeeping`: the run; its exit status (3 when a person has something to do). */
export async function housekeeping(ctx: JigCtx, args: readonly string[], o: HkOut): Promise<number> {
  const { dry, verbose } = parseHousekeeping(args);
  let lockDir = "";
  let bump = false;
  try {
    return await run(ctx, dry, verbose, o, (d) => (lockDir = d), () => (bump = true));
  } finally {
    if (lockDir !== "") lockRelease(lockDir);
    if (bump) revisionBump(ctx.root, ctx.clock);
  }
}

async function run(ctx: JigCtx, dry: boolean, verbose: boolean, o: HkOut, locked: (dir: string) => void, bumpAtEnd: () => void): Promise<number> {
  const runtime = runtimeDir(ctx);
  const rows: ReportRow[] = [];
  const trashTtl = cfg(ctx, ctx.keys, "housekeeping.trash_ttl", "7d");
  const abandonedTtl = cfg(ctx, ctx.keys, "housekeeping.abandoned_ttl", "14d");
  const staleAfter = cfg(ctx, ctx.keys, "housekeeping.stale_after", "60d");
  const trashTtlDays = Math.trunc(durationSeconds(trashTtl) / 86400);
  const abandonedTtlDays = Math.trunc(durationSeconds(abandonedTtl) / 86400);
  const staleAfterDays = Math.trunc(durationSeconds(staleAfter) / 86400);

  const forge = new Forge(ctx, { at: undefined }, (t) => o.err(t));
  if (!dry) {
    mkdirsOk(runtime);
    const dir = paths.join(runtime, "housekeeping-lock");
    if (!lockAcquire(ctx, dir)) {
      o.out("another housekeeping run holds this clone; skipping\n");
      return 0;
    }
    locked(dir);
    bumpAtEnd();
    trimLog(logFile(ctx));
    // The metrics store outlives the tasks it describes for housekeeping.extract_ttl. It is one database per clone whatever
    // checkout this run is in, and the trim is one transaction, so no concurrent write is lost.
    try {
      trimStore(ctx, durationSeconds(cfg(ctx, ctx.keys, "housekeeping.extract_ttl", "180d")), (t) => o.err(t));
    } catch {
      // An invalid duration is `jig config`'s to refuse; the run goes on.
    }
    // The project's spend of the day, read from the runtime's transcripts and recorded in the store; it never fails the run.
    try {
      await captureSpend(ctx, (t) => o.err(t));
    } catch {
      // A measurement is not what housekeeping is for.
    }
    await new OwnTree(ctx, (t) => o.err(t)).sweep();
  }

  const defaultBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const fw: ForgeWorld = { kind: "none", token: "none", prs: [], stale: false };
  await fetchOrigin(ctx, forge, dry, fw);
  await checkLatestRelease(ctx, dry);
  await forgeInit(ctx, forge, fw);
  if (!dry) await forgeCacheWrite(ctx, forge, fw);

  const ids = stateDirs(ctx);
  const bases = [defaultBase, ...ids.filter((id) => validTaskId(id)).map((id) => taskBase(ctx, id))];
  const baseLog = await baseReflog(ctx, bases);
  const staging = await stagingInit(ctx, ids);
  const world: RemoteWorld = { defaultBase, forgeKind: fw.kind, prs: fw.prs, stagingBranch: staging.branch, baseLog };
  const started: StartedWorld = { forgeToken: fw.token, prs: fw.prs };

  await hkQueuePrune(ctx, dry, o);

  if (!dry) hkLog(ctx, `--- run ${nowUtc(ctx.clock)} forge=${fw.token}`);

  let needsConsolidation = false;
  let wrongBase = false;
  let archiveRefused = false;
  let found = false;
  const keep = new Set<string>();
  const worktrees = await taskWorktrees(ctx);
  // A finished task's branch leaves this checkout before the tasks are judged, so that they are judged by where it is now.
  await leaveFinishedBranch(ctx, dry, o);
  const hr = await git(ctx, ctx.root, ["symbolic-ref", "--short", "HEAD"]);
  const here = hr.code === 0 ? text(hr.stdout).replace(/\n+$/, "") : "detached";

  for (const tid of ids) {
    if (!validTaskId(tid)) {
      if (verbose) o.out(`skip ${tid} (invalid task id)\n`);
      rows.push({ group: "skipped", tid, note: "" });
      continue;
    }
    found = true;
    if (!dry) await workspaceRoot(ctx, tid, "housekeeping");
    const st = readStateValue(ctx, tid, "status") ?? "";
    const paused = readStateValue(ctx, tid, "paused") ?? "";
    const branch = readStateValue(ctx, tid, "branch") ?? "";
    const touched = readStateValue(ctx, tid, "updated_at") ?? "";
    const age = daysSince(touched !== "" ? touched : (readStateValue(ctx, tid, "created_at") ?? ""), ctx.clock.epoch());
    const baseCommit = readStateValue(ctx, tid, "base_commit") ?? "";
    const tBase = taskBase(ctx, tid);
    const remote = await remoteState(ctx, world, branch, baseCommit, tBase);
    const via = remote.via;
    const landed = remote.landed;
    const stagingState = staging.states.get(tid) ?? "";

    let isReleased = true;
    if (remote.state === "merged" && tBase !== defaultBase) isReleased = await released(ctx, world, branch, baseCommit, tBase);

    let archivedFrom = "";
    let archivedReason = "";
    if (st === "archived") {
      archivedFrom = readStateValue(ctx, tid, "archived_from") ?? "";
      archivedReason = readStateValue(ctx, tid, "archived_reason") ?? "";
    }

    let isStarted = true;
    let keepNote = "";
    if (st === "consolidated" && branch === "" && baseCommit === "") {
      const why = await neverStarted(ctx, started, tid);
      if (why === undefined) isStarted = false;
      else keepNote = why;
    }

    const decision = housekeepingDecide({
      status: st,
      remote: remote.state,
      paused,
      age,
      abandonedTtl: abandonedTtlDays,
      staleAfter: staleAfterDays,
      released: isReleased,
      archivedFrom,
      archivedReason,
      started: isStarted,
    });
    let action: string = decision.action;
    let flags = decision.flags;
    // A pull request into staging closed unmerged is no abandoned work when the work is on staging all the same: a
    // landing pushed directly, its pull request closed by hand. Git says where the task stands.
    if (stagingState !== "" && `,${flags},`.includes(",abandoned?,")) {
      flags = flags
        .split(",")
        .filter((f) => f !== "abandoned?")
        .join(",");
    }

    let wrongNote = "";
    if (landed !== "") {
      flags = flags !== "" ? `${flags},wrong-base` : "wrong-base";
      wrongBase = true;
      wrongNote = via === "forge" ? `pull request merged into ${landed}, not ${tBase}` : `its branch is merged into ${landed}, not ${tBase}`;
    }
    if (flags.includes("needs-consolidation")) needsConsolidation = true;

    // A purged task's findings leave with its workspace unless the store takes them from the ledger. One that cannot be
    // read keeps the task, and this is decided before anything of it is retired (convention-not-read-is-not-empty).
    let ledgerKept = false;
    if (action === "purge") {
      try {
        mustReadLedger(ctx, tid);
      } catch (e) {
        ledgerKept = true;
        action = "preserve";
        flags = flags !== "" ? `${flags},findings-unreadable` : "findings-unreadable";
        o.err(`jig: warning: housekeeping: ${tid} is kept, so that its findings are not lost: ${unreadLedger(tid, e)}; make the file readable, and the next run removes the task\n`);
      }
    }

    const say: WorktreeSay = { line: "", note: "" };
    let retire = action === "purge";
    let reason = "";
    if (action === "archive") {
      if (st === "abandoned") {
        reason = "abandoned";
        retire = true;
      } else {
        reason = "stale";
        const wt = branch === "" ? "" : worktreeFor(branch, worktrees);
        // Kept as well: work landed on the wrong base, and work on the staging branch waiting for its promotion
        // (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).
        if (wt !== "" || landed !== "" || stagingState !== "" || (branch !== "" && branch === here && !(await checkoutKeep(ctx, dry, tid, say)))) {
          action = "preserve";
          reason = "";
          flags = flags !== "" ? `${flags},STALE_CANDIDATE` : "STALE_CANDIDATE";
        }
      }
    }
    if (st === "consolidated" && remote.state === "merged" && !ledgerKept) retire = true;
    if (retire && branch !== "") {
      const wt = worktreeFor(branch, worktrees);
      if (wt !== "" && !(await worktreeRetire(ctx, dry, tid, wt, say))) {
        if (action === "purge") {
          action = "preserve";
          flags = "worktree-kept";
        } else flags = flags !== "" ? `${flags},worktree-kept` : "worktree-kept";
      } else if (wt === "" && action === "purge" && branch === here && !(await checkoutKeep(ctx, dry, tid, say))) {
        action = "preserve";
        flags = "worktree-kept";
      }
      if (verbose && say.line !== "") o.out(`${say.line}\n`);
    }

    let dest = "";
    let facts = "";
    if (action === "purge") {
      facts = taskFacts(ctx, tid);
      // What the task cost is written down while its workspace is still there to be read; the line outlives the trash.
      if (!dry) {
        // The reviews of the task's pull request are asked of the forge now, GET only, and kept in the workspace for the line.
        await captureExternalReview(ctx, forge, fw, tid);
        // So are the CI runs of that pull request and when it was opened and merged.
        await captureCiRuns(ctx, forge, fw, tid);
        await recordTask(ctx, tid, (t) => o.err(t));
      }
      dest = dry ? trashDest(ctx.root, ctx.clock, tid) : purge(ctx, tid);
    }

    if (action === "archive" && !dry) {
      let err = await archiveTask(ctx, tid, reason, (text) => o.err(`jig: warning: ${text}\n`));
      if ((readStateValue(ctx, tid, "status") ?? "") !== "archived") {
        if (err === "") err = "its state was not written";
        o.err(`housekeeping: ${tid} was not archived: ${err}\n`);
        action = "preserve";
        reason = "";
        archiveRefused = true;
      }
    }

    if (action !== "purge") {
      for (const b of [branch, taskBranchName(ctx, tid), tBase]) if (b !== "") keep.add(b);
    }

    // _hk_report: the log line, and the same decision on stdout with --verbose.
    let shown = action;
    let rel = "";
    if (action === "purge") {
      const b = `${ctx.root.replace(/\/$/, "")}/`;
      rel = dest.startsWith(b) ? dest.slice(b.length) : dest;
      if (dry) shown = "would-purge";
    }
    if (action === "archive" && dry) shown = "would-archive";
    let line = `${tid} status=${st} remote=${remote.state} via=${via} action=${shown}`;
    if (reason !== "") line += ` reason=${reason}`;
    if (rel !== "") line += ` dest=${rel}`;
    if (flags !== "") line += ` flags=${flags}`;
    if (stagingState !== "") line += ` staging=${stagingState}`;
    if (verbose) o.out(`${line}\n`);
    if (!dry) {
      hkLogAt(
        ctx,
        `task=${tid} status=${st} remote=${remote.state} via=${via} action=${shown}${reason !== "" ? ` reason=${reason}` : ""}${rel !== "" ? ` dest=${rel}` : ""}${flags !== "" ? ` flags=${flags}` : ""}${stagingState !== "" ? ` staging=${stagingState}` : ""}${facts !== "" ? ` ${facts}` : ""}`,
      );
    }

    rows.push(await record(ctx, world, { tid, st, remote: remote.state, action, flags, age, ttl: abandonedTtlDays, branch, baseCommit, base: tBase, wtNote: say.note, wrongNote, keepNote, stagingState }));
  }

  try {
    o.out(printReport(rows, dry, today(ctx.clock), trashTtlDays));
  } catch {
    o.err("jig: warning: housekeeping: could not print the report; the decisions are in .ai/runtime/housekeeping.log\n");
  }
  if (!found) o.out("no task workspaces\n");
  // After the tasks are judged, so that the findings of those purged just now count.
  await fileSweep(ctx, dry, o);
  // The staging drift report is a fact for the person, like the report: a failure to work it out stops nothing else.
  try {
    await stagingDriftReport(ctx, staging, o);
  } catch {
    o.err("jig: warning: housekeeping: the staging drift report failed; the rest goes on\n");
  }

  await branchSweep({ ctx, dry, forge, forgeKind: fw.kind, prs: fw.prs, defaultBase, out: (t) => o.out(t) }, keep);

  trashExpire(ctx, dry, trashTtlDays, o);

  if (fw.stale) o.out("stale-remote: remote state could not be refreshed\n");

  if (dry) {
    o.out("dry run: nothing was changed\n");
    return 0;
  }

  mkdirsOk(runtime);
  writeOk(paths.join(runtime, "last-housekeeping"), "");
  pageTouchLater(true);

  if (needsConsolidation) o.out("action needed: consolidate the tasks flagged needs-consolidation\n");
  if (wrongBase) o.out("action needed: check the tasks flagged wrong-base; their work landed outside their base\n");
  if (archiveRefused) o.out("action needed: a task could not be archived; the reason is above\n");
  return needsConsolidation || wrongBase || archiveRefused ? 3 : 0;
}

interface RecordIn {
  readonly tid: string;
  readonly st: string;
  readonly remote: string;
  readonly action: string;
  readonly flags: string;
  readonly age: number;
  readonly ttl: number;
  readonly branch: string;
  readonly baseCommit: string;
  readonly base: string;
  readonly wtNote: string;
  readonly wrongNote: string;
  readonly keepNote: string;
  /** on, behind or "": where the task's work is on the staging flow. */
  readonly stagingState: string;
}

/** `_hk_record`: the report group a task's outcome belongs to, with a note a person can act on. */
async function record(ctx: JigCtx, w: RemoteWorld, r: RecordIn): Promise<ReportRow> {
  const has = (f: string): boolean => `,${r.flags},`.includes(`,${f},`);
  let group: string;
  let note = "";
  if (r.action === "purge") {
    group = "removed";
    note = r.wtNote;
  } else if (r.action === "archive") {
    group = "archived";
    note = r.wtNote;
    if (has("worktree-kept")) note = note !== "" ? `${note}, its worktree stays` : "its worktree stays";
  } else if (has("findings-unreadable")) {
    group = "needs";
    note = `its findings cannot be read, make .ai/workspace/tasks/${r.tid}/findings readable`;
  } else if (has("worktree-kept")) {
    group = "needs";
    note = r.wtNote;
  } else if (has("wrong-base")) {
    group = "needs";
    note = r.wrongNote;
  } else if (has("base-unreleased")) {
    group = "waiting";
    note = `waiting for ${r.base} to reach ${w.defaultBase}${r.wtNote !== "" ? `, ${r.wtNote}` : ""}`;
  } else if (has("needs-consolidation")) {
    group = "needs";
    note = r.st === "archived" ? `merged after it was archived, run jig task unarchive ${r.tid}, then jig-consolidate` : "merged but not consolidated, run jig-consolidate";
  } else if (has("abandoned?")) {
    group = "needs";
    note = "pull request closed, run jig task abandon or reopen it";
  } else if (r.st === "abandoned") {
    group = "expiring";
    note = `goes to the archive in ${r.ttl - r.age + 1} days`;
  } else if (r.st === "archived") {
    group = "shelved";
  } else if (r.st === "consolidated") {
    if (r.remote === "open") group = "waiting";
    else {
      group = "unknown";
      note = r.keepNote !== "" ? r.keepNote : await unknownReason(ctx, w, r.branch, r.baseCommit, r.base);
    }
  } else {
    group = "progress";
    if (r.remote === "open") note = "pull request open";
    if (r.branch === "" && r.baseCommit === "" && r.st === "active") {
      group = "filed";
      note = "";
    }
  }
  // Where the task's work is on the staging flow says more than "cannot tell whether it landed": it landed on the
  // staging branch, and the base is the step still to come. (Only an outcome no flag decided is in either group.)
  if (r.stagingState !== "") {
    if (group === "progress") note = `${r.stagingState} staging${note !== "" ? `, ${note}` : ""}`;
    else if (group === "unknown") note = `${r.stagingState} staging, not on ${r.base} yet`;
  }
  if (has("STALE_CANDIDATE")) note = note !== "" ? `${note}, untouched for more than the stale_after period` : "untouched for more than the stale_after period";
  return { group, tid: r.tid, note };
}

export { JigError };
