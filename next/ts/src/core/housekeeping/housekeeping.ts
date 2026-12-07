// `jig housekeeping` (cmd_housekeeping of scripts/lib/housekeeping.sh; domains/housekeeping, ADR-0005, ADR-0006):
// reconcile task workspaces with where their work stands and retire what is finished. Deterministic and unattended: no
// prompt, every decision written to the log, so that it can be reconstructed afterwards from the log alone.
// On GitHub and GitLab alike (the merge request list, the reviews of staging merge requests), and on the staging flow (each
// task's staging state, the drift report, a pull request into staging).

import type { JigCtx } from "../context.ts";
import { nowUtc, today } from "../clock.ts";
import { checkNewestRelease } from "../doctor/doctor.ts";
import { JigError, die } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import { Forge, glabFields } from "../forge/forge.ts";
import { OwnTree } from "../owntree/owntree.ts";
import { paths } from "../os/paths.ts";
import { PrdoForge, approvalGithub } from "../prdo/read.ts";
import { queuePrune } from "../queue/prune.ts";
import { trashDest } from "../spec/draft.ts";
import { cacheEntry, forgeCacheFile, readForgeCache } from "../staging/forgecache.ts";
import { driftLines, stagingDrift } from "../staging/drift.ts";
import type { DriftRow } from "../staging/drift.ts";
import { stagingInUse, stagingStates } from "../staging/parked.ts";
import type { Row } from "../staging/parked.ts";
import { redraw } from "../status/dirty.ts";
import { utcEpoch } from "../status/zone.ts";
import { pageTouchLater } from "../status/status.ts";
import { globalSource } from "../storage/adapters.ts";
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
  replaceState,
  rmdirQuiet,
  stateWithKey,
  writeOk,
} from "../storage/housekeeping.ts";
import { queueFile } from "../storage/queue.ts";
import { revisionBump } from "../storage/revision.ts";
import { readStateText, readStateValue, stateFile, taskDir, validTaskId } from "../storage/state-read.ts";
import { taskBase } from "../task/current.ts";
import { workspaceRoot } from "../task/workspace.ts";
import { busyHolder, realBusyIo } from "../verify/busy.ts";
import { branchSweep, cfgBool, taskBranchName } from "./branches.ts";
import { housekeepingDecide } from "./decide.ts";
import { hkLog, hkLogAt, logFile, runtimeDir, trimLog } from "./log.ts";
import { baseReflog, released, remoteState, unknownReason } from "./remote.ts";
import type { PrRow, RemoteWorld } from "./remote.ts";
import { printReport } from "./report.ts";
import type { ReportRow } from "./report.ts";
import { neverStarted } from "./started.ts";
import type { StartedWorld } from "./started.ts";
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

/** The forge's list and what the run heard. */
interface ForgeWorld {
  kind: string;
  token: string;
  prs: PrRow[];
  stale: boolean;
}

function splitRows(s: string): PrRow[] {
  return s
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.split("\t"));
}

/** `_hk_forge_init`: which forge, and every pull request in one call. */
async function forgeInit(ctx: JigCtx, forge: Forge, fw: ForgeWorld): Promise<void> {
  fw.prs = [];
  fw.kind = await forge.forgeKind();
  fw.token = fw.kind;
  if (fw.kind === "gitlab") {
    // A row needs a branch and a state; glabFields splits glab's compact array into its top-level objects and drops
    // those without a source branch. The merge request's own web_url, not its author's. 100, GitLab's largest page:
    // an upgrade merge request behind 30 newer ones would drop out of the forge cache this list replaces whole.
    const g = await forge.glab(["mr", "list", "--all", "--per-page", "100", "--output", "json"]);
    const rows = glabFields(g.stdout, ["source_branch", "target_branch", "state", "sha", "web_url@/merge_requests/", "detailed_merge_status"]).filter(
      (l) => (l.split("\t")[2] ?? "") !== "",
    );
    const s = `${rows.map((l) => `${l}\n`).join("")}${g.code === 0 ? "" : "__failed__"}`.replace(/\n+$/, "");
    if (s === "__failed__") {
      fw.kind = "none";
      fw.token = "failed";
      fw.stale = true;
      return;
    }
    fw.prs = splitRows(s);
    return;
  }
  if (fw.kind !== "github") return;
  await forge.ghPrepare("housekeeping");
  const r = await forge.gh(
    [
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      "200",
      "--json",
      "headRefName,baseRefName,state,headRefOid,url",
      "--jq",
      '.[] | "\\(.headRefName)\\t\\(.baseRefName)\\t\\(.state)\\t\\(.headRefOid)\\t\\(.url)"',
    ],
    false,
  );
  const s = (r.code === 0 ? r.stdout : `${r.stdout}__failed__`).replace(/\n+$/, "");
  if (s === "__failed__") {
    fw.kind = "none";
    fw.token = "failed";
    fw.stale = true;
    return;
  }
  fw.prs = splitRows(s);
  void ctx;
}

const CI_JQ = String.raw`.[] | [(if .statusCheckRollup == null then [] else .statusCheckRollup end)
          | group_by([(if .workflowName == null then "" else .workflowName end), (if .name != null then .name elif .context != null then .context else "" end)])[]
          | max_by(if .startedAt != null then .startedAt elif .completedAt != null then .completedAt else "" end)
          | if .__typename == "StatusContext" then
              (if .state == "SUCCESS" then "pass"
               elif .state == "ERROR" or .state == "FAILURE" then "fail"
               else "pending" end)
            elif .status != "COMPLETED" then "pending"
            elif .conclusion == "SUCCESS" then "pass"
            elif .conclusion == "SKIPPED" or .conclusion == "NEUTRAL" then "skip"
            elif .conclusion == "FAILURE" or .conclusion == "ERROR" or .conclusion == "TIMED_OUT"
              or .conclusion == "ACTION_REQUIRED" or .conclusion == "CANCELLED" then "fail"
            else "pending" end] as $c
        | "\(.headRefName)\t\(.baseRefName)\t\(
            if any($c[]; . == "fail") then "red"
            elif any($c[]; . == "pending") then "pending"
            elif any($c[]; . == "pass") then "green"
            else "none" end)\t\(.mergeable | if . == null or . == "" then "-" else . end)\t\(.headRefOid | if . == null or . == "" then "-" else . end)\t\(.url | if . == null or . == "" then "-" else . end)\t\(.reviewDecision | if . == null or . == "" then "-" else . end)\t\([.latestReviews[]?.state] | join(",") | if . == "" then "-" else . end)\t\([.reviewRequests[]? | (if .login then .login elif .slug then .slug else .name end) | select(. != null)] | join(",") | if . == "" then "-" else . end)"`;

/** `read -r a b c ...` with IFS a tab: runs of tabs are one separator, and the last name takes the rest. */
function readTabs(line: string, n: number): string[] {
  const s = line.replace(/^\t+/, "").replace(/\t+$/, "");
  const parts = s === "" ? [] : s.split(/\t+/);
  if (parts.length > n) return [...parts.slice(0, n - 1), parts.slice(n - 1).join("\t")];
  while (parts.length < n) parts.push("");
  return parts;
}

/** `_hk_forge_ci`: one row per open pull request on GitHub, for the forge cache. */
async function forgeCi(forge: Forge, fw: ForgeWorld): Promise<string[]> {
  if (fw.kind !== "github") return [];
  const r = await forge.gh(
    [
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "headRefName,baseRefName,statusCheckRollup,mergeable,headRefOid,url,reviewDecision,latestReviews,reviewRequests",
      "--jq",
      CI_JQ,
    ],
    false,
  );
  if (r.code !== 0) return [];
  const out: string[] = [];
  for (const line of r.stdout.replace(/\n+$/, "").split("\n")) {
    const [h, b, c, m, oid, url, dec0, reviews0, pending0] = readTabs(line, 9) as [string, string, string, string, string, string, string, string, string];
    if (h === "") continue;
    const pendingRaw = pending0.replace(/\r$/, "");
    let rv = "-";
    let w = "-";
    if (dec0 !== "") {
      const dec = dec0 === "-" ? "" : dec0;
      const reviews = reviews0 === "-" ? "" : reviews0;
      const pending = pendingRaw === "-" ? "" : pendingRaw;
      rv = approvalGithub(dec, reviews, pending);
      if (rv === "waiting") w = pending;
      else if (rv !== "approved" && rv !== "changes" && rv !== "none") rv = "-";
    }
    const d = (x: string): string => (x === "" ? "-" : x);
    out.push(`${h}\t${b}\t${d(c)}\t${d(m)}\t${d(oid)}\t${d(url)}\t${rv}\t${w}`);
  }
  return out;
}

/**
 * How long a GitLab review the cache holds at an unchanged head commit is used again without asking the forge
 * (`_HK_REVIEW_REUSE_SECS`), measured from its own stamp, not the row's fetched_at, which every run renews.
 */
const REVIEW_REUSE_SECS = 900;

/** A review GitLab was asked for (or one the cache carried forward): `[review, waiting_for, reviewed_at]`. */
type GitlabReview = readonly [string, string, string];

/**
 * `_hk_forge_gitlab_reviews`: the review of every open merge request into the staging branch, on a GitLab project on the
 * staging flow, keyed `<head>\t<staging>`; nothing otherwise. GitLab's list carries no approvals, so each one is asked
 * once (`jig_pr_approval_v`), unless the cache this run is about to replace heard it at the same head commit less than
 * REVIEW_REUSE_SECS ago: then its review and its old stamp are carried forward.
 */
async function gitlabReviews(ctx: JigCtx, forge: Forge, fw: ForgeWorld): Promise<Map<string, GitlabReview>> {
  const out = new Map<string, GitlabReview>();
  if (fw.kind !== "gitlab") return out;
  const st = await stagingInUse(ctx);
  if (st === undefined || st === "") return out;
  const rows = fw.prs.filter((p) => (p[0] ?? "") !== "" && p[1] === st && prStateOf(p[2] ?? "") === "open" && (p[4] ?? "") !== "");
  if (rows.length === 0) return out;
  const cache = await readForgeCache(ctx);
  const now = ctx.clock.epoch();
  const nowIso = nowUtc(ctx.clock);
  const prdo = new PrdoForge(ctx, () => undefined, forge);
  for (const p of rows) {
    const h = p[0] as string;
    const url = p[4] as string;
    const sha = p[3] ?? "";
    let reuse: GitlabReview | undefined;
    if (cache.length > 0 && sha !== "" && sha !== "-") {
      const e = cacheEntry(cache, h, st);
      if ((e.review === "approved" || e.review === "changes" || e.review === "waiting" || e.review === "none") && e.commit === sha && e.state === "open" && e.reviewedAt !== "") {
        const heard = utcEpoch(e.reviewedAt);
        if (heard !== undefined && now - heard >= 0 && now - heard < REVIEW_REUSE_SECS) reuse = [e.review, e.waiting, e.reviewedAt];
      }
    }
    let rv: string;
    let pend: string;
    let at = nowIso;
    if (reuse !== undefined) [rv, pend, at] = reuse;
    else {
      const a = await prdo.approval(url);
      rv = a.state;
      pend = a.pending.join(",");
    }
    const k = `${h}\t${st}`;
    if (out.has(k)) continue;
    if (rv === "approved" || rv === "changes" || rv === "none") out.set(k, [rv, "-", at]);
    else if (rv === "waiting") out.set(k, [rv, pend === "" ? "-" : pend, at]);
  }
  return out;
}

function mword(w0: string | undefined): string {
  const w = (w0 ?? "").toLowerCase();
  if (w === "conflicting" || w === "conflict") return "conflicting";
  if (w === "mergeable") return "mergeable";
  return "-";
}

/** `_hk_forge_cache_write`: keep what this run heard from the forge in the forge cache (lib/forgecache.sh). */
async function forgeCacheWrite(ctx: JigCtx, forge: Forge, fw: ForgeWorld): Promise<void> {
  if (fw.kind !== "github" && fw.kind !== "gitlab") return;
  const file = await forgeCacheFile(ctx);
  const own = paths.join(ctx.root, ".ai", "runtime", "forge-cache");
  if (file !== own) return;
  const ci = await forgeCi(forge, fw);
  const reviews = await gitlabReviews(ctx, forge, fw);
  const at = nowUtc(ctx.clock);
  const cimap = new Map<string, string[]>();
  const order: Array<[string, string, string]> = [];
  for (const line of ci) {
    const f = line.split("\t");
    if (f.length + 1 < 4) continue;
    const k = `${f[0]}\t${f[1]}`;
    if (cimap.has(k)) continue;
    cimap.set(k, f);
    order.push([k, f[0] ?? "", f[1] ?? ""]);
  }
  const word = (r: string): boolean => r === "approved" || r === "changes" || r === "waiting" || r === "none";
  const rows: string[] = [];
  const row = (h: string, b: string, s: string, c0: string, hc0: string, u0: string, m: string, key: string): void => {
    const c = c0 === "green" || c0 === "red" || c0 === "pending" || c0 === "none" ? c0 : "-";
    const hc = /^[0-9a-f]+$/.test(hc0) ? hc0 : "-";
    const u = u0 === "" || /[ \t\n\v\f\r]/.test(u0) || u0 === "null" ? "-" : u0;
    let r = "-";
    let w = "-";
    // The review of an open pull request: GitHub's from its checks call, else the one GitLab was asked for, with the
    // time it was asked as an eleventh column.
    const cf = cimap.get(key);
    const gr = reviews.get(key);
    const rv: readonly string[] | undefined = cf !== undefined ? [cf[6] ?? "", cf[7] ?? "", ""] : gr;
    if (s === "open" && rv !== undefined && word(rv[0] ?? "")) {
      r = rv[0] as string;
      if (r === "waiting" && (rv[1] ?? "") !== "" && rv[1] !== "-") w = rv[1] as string;
    }
    const x = r !== "-" && rv !== undefined && (rv[2] ?? "") !== "" ? `\t${rv[2] as string}` : "";
    rows.push(`${h}\t${b}\t${s}\t${c}\t${at}\t${hc}\t${u}\t${m}\t${r}\t${w}${x}`);
  };
  const seen = new Set<string>();
  for (const p of fw.prs) {
    if (p.length + 1 < 4 || (p[0] ?? "") === "" || (p[1] ?? "") === "") continue;
    const st = prStateOf(p[2] ?? "");
    if (st === "") continue;
    const k = `${p[0]}\t${p[1]}`;
    let c = "-";
    const cf = cimap.get(k);
    if (st === "open" && cf !== undefined) {
      c = cf[2] ?? "";
      seen.add(k);
    }
    let m = "-";
    if (st === "open") m = mword(cf !== undefined ? cf[3] : p[5]);
    row(p[0] as string, p[1] as string, st, c, p[3] ?? "", p[4] ?? "", m, k);
  }
  for (const [k, h, b] of order) {
    if (seen.has(k)) continue;
    const cf = cimap.get(k) as string[];
    row(h, b, "open", cf[2] ?? "", cf[4] ?? "", cf[5] ?? "", mword(cf[3]), k);
  }
  const tmp = `${file}.tmp.${ownPid()}`;
  if (!mkdirsOk(paths.dirname(file))) return;
  const body = `# jig forge cache: <head> <base> <state> <ci> <fetched_at> <head-commit> <url> <mergeable> <review> <waiting_for> [<reviewed_at>], written by jig housekeeping\n${rows.map((r) => `${r}\n`).join("")}`;
  if (!writeOk(tmp, body)) return;
  try {
    move(tmp, file);
  } catch {
    return;
  }
  revisionBump(ctx.root, ctx.clock);
}

function prStateOf(s: string): string {
  const w = s.toLowerCase();
  if (w === "opened") return "open";
  if (w === "locked") return "closed";
  if (w === "open" || w === "merged" || w === "closed") return w;
  return "";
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
  const root = globalSource(ctx.env);
  if (root === undefined) return;
  const file = paths.join(runtime, "latest-release");
  const tmp = `${file}.tmp.${ownPid()}`;
  const a = await checkNewestRelease(ctx, root);
  const now = nowUtc(ctx.clock);
  const body = a.code === 0 ? `latest=${a.tag.replace(/^v/, "")}\nchecked_at=${now}\n` : `failed\nchecked_at=${now}\n`;
  if (!writeOk(tmp, body)) return;
  try {
    move(tmp, file);
  } catch {
    removeQuiet(tmp);
  }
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
async function archiveTask(ctx: JigCtx, id: string, reason: string): Promise<string> {
  try {
    await workspaceRoot(ctx, id, "task archive");
    const status = readStateValue(ctx, id, "status") ?? "";
    if (status === "archived") return `task archive: task ${id} is already archived`;
    if (status !== "active" && status !== "ready" && status !== "abandoned") return `task archive: task ${id} is ${status}; only an unfinished task is archived`;
    await quietly(async () => {
      const day = today(ctx.clock);
      let t = readStateText(ctx, id) ?? "";
      for (const [k, v] of [["archived_from", status], ["archived_reason", reason], ["archived_at", day], ["status", "archived"]] as const) t = stateWithKey(t, k, v, day);
      replaceState(stateFile(ctx, id), t, ownPid());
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
    if (st === "consolidated" && remote.state === "merged") retire = true;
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
      dest = dry ? trashDest(ctx.root, ctx.clock, tid) : purge(ctx, tid);
    }

    if (action === "archive" && !dry) {
      let err = await archiveTask(ctx, tid, reason);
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
