// What the forge says about pull requests, read into the forge cache (`.ai/runtime/forge-cache`, read by core/staging/forgecache.ts):
// the list of every pull request, the checks and review of the open ones, and the cache written whole from them. Shared by
// `jig housekeeping` (which writes it as part of a run) and `jig refresh --forge` (which writes only this).

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { ownPid } from "../exec.ts";
import { Forge, glabFields } from "../forge/forge.ts";
import { paths } from "../os/paths.ts";
import { PrdoForge, approvalGithub } from "../prdo/read.ts";
import { FORGE_CACHE_HEADER, cacheEntry, forgeCacheFile, readForgeCache } from "../staging/forgecache.ts";
import { stagingInUse } from "../staging/parked.ts";
import { utcEpoch } from "../status/zone.ts";
import { mkdirsOk, move, writeOk } from "../storage/housekeeping.ts";
import { revisionBump } from "../storage/revision.ts";
import type { PrRow } from "./remote.ts";

/** The forge's list and what the run heard. */
export interface ForgeWorld {
  kind: string;
  token: string;
  prs: PrRow[];
  stale: boolean;
  /** The forge kind that was detected when its list call failed (`kind` is then none), for a reader that says which. */
  failed?: string;
}

export function splitRows(s: string): PrRow[] {
  return s
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.split("\t"));
}

/** `_hk_forge_init`: which forge, and every pull request in one call. */
export async function forgeInit(ctx: JigCtx, forge: Forge, fw: ForgeWorld, who = "housekeeping"): Promise<void> {
  fw.prs = [];
  fw.kind = await forge.forgeKind();
  fw.token = fw.kind;
  if (fw.kind === "gitlab") {
    // A row needs a branch and a state; glabFields splits glab's compact array into its top-level objects and drops
    // those without a source branch. The merge request's own web_url, not its author's. 100, GitLab's largest page:
    // an upgrade merge request behind 30 newer ones would drop out of the forge cache this list replaces whole.
    const g = await forge.glab(["mr", "list", "--all", "--per-page", "100", "--output", "json"]);
    const rows = glabFields(g.stdout, ["source_branch", "target_branch", "state", "sha", "web_url@/merge_requests/", "detailed_merge_status", "has_conflicts"]).filter(
      (l) => (l.split("\t")[2] ?? "") !== "",
    );
    const s = `${rows.map((l) => `${l}\n`).join("")}${g.code === 0 ? "" : "__failed__"}`.replace(/\n+$/, "");
    if (s === "__failed__") {
      fw.failed = fw.kind;
      fw.kind = "none";
      fw.token = "failed";
      fw.stale = true;
      return;
    }
    fw.prs = splitRows(s);
    return;
  }
  if (fw.kind !== "github") return;
  await forge.ghPrepare(who);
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
    fw.failed = fw.kind;
    fw.kind = "none";
    fw.token = "failed";
    fw.stale = true;
    return;
  }
  fw.prs = splitRows(s);
  void ctx;
}

export const CI_JQ = String.raw`.[] | [(if .statusCheckRollup == null then [] else .statusCheckRollup end)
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
export function readTabs(line: string, n: number): string[] {
  const s = line.replace(/^\t+/, "").replace(/\t+$/, "");
  const parts = s === "" ? [] : s.split(/\t+/);
  if (parts.length > n) return [...parts.slice(0, n - 1), parts.slice(n - 1).join("\t")];
  while (parts.length < n) parts.push("");
  return parts;
}

/**
 * `_hk_forge_ci`: one row per open pull request on GitHub, for the forge cache; undefined when the forge did not answer,
 * so that the last cache is kept rather than rewritten with every open pull request's checks unknown.
 */
export async function forgeCi(forge: Forge, fw: ForgeWorld): Promise<string[] | undefined> {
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
  if (r.code !== 0) return undefined;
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
export const REVIEW_REUSE_SECS = 900;

/** A review GitLab was asked for (or one the cache carried forward): `[review, waiting_for, reviewed_at]`. */
type GitlabReview = readonly [string, string, string];

/**
 * `_hk_forge_gitlab_reviews`: the review of every open merge request into the staging branch, on a GitLab project on the
 * staging flow, keyed `<head>\t<staging>`; nothing otherwise. GitLab's list carries no approvals, so each one is asked
 * once (`jig_pr_approval_v`), unless the cache this run is about to replace heard it at the same head commit less than
 * REVIEW_REUSE_SECS ago: then its review and its old stamp are carried forward.
 */
export async function gitlabReviews(ctx: JigCtx, forge: Forge, fw: ForgeWorld): Promise<Map<string, GitlabReview>> {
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

/** The cache's word for a pull request's mergeability: GitHub's own, or GitLab's status with its `has_conflicts`. */
export function mword(w0: string | undefined, hasConflicts?: string): string {
  const w = (w0 ?? "").toLowerCase();
  // GitLab says `conflict` for a second after a push, with no conflict behind it.
  if (w === "conflicting" || hasConflicts === "true") return "conflicting";
  if (w === "mergeable") return "mergeable";
  return "-";
}

/** What a cache write did: whether it replaced the file, with how many rows (how many of them open) and their fetched_at. */
export interface CacheWritten {
  readonly wrote: boolean;
  readonly rows: number;
  readonly open: number;
  readonly at: string;
  /** The checks call did not answer: the open rows carry the last cache's checks, mergeability and review. */
  readonly unanswered?: boolean;
}

/** `_hk_forge_cache_write`: keep what this run heard from the forge in the forge cache (lib/forgecache.sh). */
export async function forgeCacheWrite(ctx: JigCtx, forge: Forge, fw: ForgeWorld, o: { borrowed?: boolean } = {}): Promise<CacheWritten> {
  const none: CacheWritten = { wrote: false, rows: 0, open: 0, at: "" };
  if (fw.kind !== "github" && fw.kind !== "gitlab") return none;
  const file = await forgeCacheFile(ctx);
  // A worktree that borrows the tasks directory of another resolves to that checkout's cache: housekeeping leaves it to
  // that checkout's own run, `jig refresh --forge` writes it (the cache is one per clone).
  if (o.borrowed !== true && file !== paths.join(ctx.root, ".ai", "runtime", "forge-cache")) return none;
  const before = await readForgeCache(ctx);
  // Checks that did not answer leave the states written and the checks, mergeability and review of each open pull
  // request as the last cache heard them at the same commit: unknown only where nothing was ever heard.
  const asked = await forgeCi(forge, fw);
  const unanswered = asked === undefined;
  const ci = asked ?? [];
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
    let x = r !== "-" && rv !== undefined && (rv[2] ?? "") !== "" ? `\t${rv[2] as string}` : "";
    let cc = c;
    let mm = m;
    if (unanswered && s === "open" && cf === undefined) {
      const was = cacheEntry(before, h, b);
      if (was.state === "open" && hc !== "-" && was.commit === hc) {
        if (was.ci !== "") cc = was.ci;
        if (was.mergeable !== "") mm = was.mergeable;
        if (r === "-" && word(was.review)) {
          r = was.review;
          w = r === "waiting" && was.waiting !== "" ? was.waiting : "-";
          x = was.reviewedAt !== "" ? `\t${was.reviewedAt}` : "";
        }
      }
    }
    rows.push(`${h}\t${b}\t${s}\t${cc}\t${at}\t${hc}\t${u}\t${mm}\t${r}\t${w}${x}`);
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
    if (st === "open") m = cf !== undefined ? mword(cf[3]) : mword(p[5], p[6]);
    row(p[0] as string, p[1] as string, st, c, p[3] ?? "", p[4] ?? "", m, k);
  }
  for (const [k, h, b] of order) {
    if (seen.has(k)) continue;
    const cf = cimap.get(k) as string[];
    row(h, b, "open", cf[2] ?? "", cf[4] ?? "", cf[5] ?? "", mword(cf[3]), k);
  }
  const tmp = `${file}.tmp.${ownPid()}`;
  if (!mkdirsOk(paths.dirname(file))) return none;
  const body = `${FORGE_CACHE_HEADER}${rows.map((r) => `${r}\n`).join("")}`;
  if (!writeOk(tmp, body)) return none;
  try {
    move(tmp, file);
  } catch {
    return none;
  }
  // Only a change in what the forge said raises the clone's revision: rows that differ in their fetched_at alone leave it,
  // so that a program polling `jig refresh --forge` does not turn every revision it read into a stale one.
  // GitLab's reviewed_at (the eleventh column) is renewed when its reuse lapses, the review unchanged: a time, not a fact.
  const facts = (lines: readonly string[]): string => lines.map((l) => l.split("\t").filter((_, i) => i !== 4 && i !== 10).join("\t")).join("\n");
  if (facts(before) !== facts(rows)) revisionBump(ctx.root, ctx.clock);
  return { wrote: true, unanswered, rows: rows.length, open: rows.filter((r) => r.split("\t")[2] === "open").length, at };
}

export function prStateOf(s: string): string {
  const w = s.toLowerCase();
  if (w === "opened") return "open";
  if (w === "locked") return "closed";
  if (w === "open" || w === "merged" || w === "closed") return w;
  return "";
}
