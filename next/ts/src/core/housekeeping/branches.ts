// The branches Jig made whose work has landed (scripts/lib/housekeeping.sh: `_hk_branch_sweep`, `_hk_branch_forge_merged`,
// `_hk_superseded_upgrade`, `_hk_open_prs_of`, `_hk_origin_head`, `_hk_close_pull_request`, `_hk_branch_say`,
// `_hk_task_branch_name`; and common.sh: `jig_branch_is_jigs`, `jig_branch_deletable`, `jig_branch_recorded`,
// `jig_branch_checked_out`, `jig_branch_leave`, `jig_branches_leave_origin`, the `jig_upgrade_*` readers).
// adr-20261007-a-merged-branch-leaves-with-its-work; adr-20261117-a-superseded-upgrade-branch-leaves-without-landing.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { glabFields } from "../forge/forge.ts";
import type { Forge } from "../forge/forge.ts";
import { baseRef } from "../git/read.ts";
import { showPath } from "../git/refs.ts";
import { paths } from "../os/paths.ts";
import { hookRecordLines } from "../storage/adapters.ts";
import { cfg } from "../storage/config.ts";
import { entryNames, isFile, readText } from "../storage/housekeeping.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { liveAdoptedOn } from "../task/adopted.ts";
import { releaseVersion } from "../version.ts";
import { hkLogAt } from "./log.ts";
import { isAncestor, resolveRef } from "./remote.ts";
import type { PrRow } from "./remote.ts";

/** What the sweep needs of the run. */
export interface Sweep {
  readonly ctx: JigCtx;
  readonly dry: boolean;
  readonly forge: Forge;
  readonly forgeKind: string;
  readonly prs: readonly PrRow[];
  readonly defaultBase: string;
  readonly out: (text: string) => void;
}

function cfgOf(ctx: JigCtx, key: string, fallback: string): string {
  return cfg(ctx, ctx.keys, key, fallback);
}

/** `cfg_bool <key> <default>`. */
export function cfgBool(ctx: JigCtx, key: string, fallback: boolean): boolean {
  const v = cfgOf(ctx, key, fallback ? "true" : "false");
  return v === "true" || v === "yes" || v === "1" || v === "on";
}

/** `_hk_task_branch_name <id>`: the branch git.branch_template names for the task; "" for a template without {id}. */
export function taskBranchName(ctx: JigCtx, id: string): string {
  const t = cfgOf(ctx, "git.branch_template", "task/{id}");
  const i = t.indexOf("{id}");
  if (i < 0) return "";
  return `${t.slice(0, i)}${id}${t.slice(i + 4)}`;
}

/** `jig_branch_is_jigs <branch>`. */
export function branchIsJigs(ctx: JigCtx, b: string): boolean {
  if (b === "") return false;
  if (b === cfgOf(ctx, "git.base_branch", "main")) return false;
  if (b.startsWith("epic/") || b.startsWith("spec/")) return false;
  if (b.startsWith("jig/upgrade-") && b.length > "jig/upgrade-".length) return true;
  if (b.startsWith("finish/")) return validTaskId(b.slice(7));
  if (b.startsWith("close/")) return validTaskId(b.slice(6));
  const t = cfgOf(ctx, "git.branch_template", "task/{id}");
  const i = t.indexOf("{id}");
  if (i < 0) return false;
  const prefix = t.slice(0, i);
  const suffix = t.slice(i + 4);
  if (prefix === "") return false;
  if (!b.startsWith(prefix) || !b.endsWith(suffix) || b.length < prefix.length + suffix.length) return false;
  return validTaskId(b.slice(prefix.length, b.length - suffix.length));
}

/** The first `branch:` value of a state file, as `_jig_state_branches`' awk reads it. */
function stateBranch(file: string): string | undefined {
  const t = readText(file);
  if (t === undefined) return undefined;
  for (const line of t.split("\n")) {
    if (line.startsWith("branch:")) return line.slice(7).replace(/^[ \t]*/, "").replace(/[ \t\r]+$/, "");
  }
  return undefined;
}

/** `jig_branch_recorded`'s list: the branches task records name as Jig's, in the workspace or in trash. */
export function recordedBranches(ctx: JigCtx): Set<string> {
  const t = cfgOf(ctx, "git.branch_template", "task/{id}");
  const i = t.indexOf("{id}");
  const suffix = i < 0 ? "" : t.slice(i + 4);
  const ai = paths.join(ctx.root, ".ai");
  const found: Array<[string, string, string]> = [];
  const ws = paths.join(ai, "workspace", "tasks");
  for (const d of entryNames(ws).sort()) {
    const f = paths.join(ws, d, "state");
    if (!isFile(f)) continue;
    const b = stateBranch(f);
    if (b !== undefined) found.push(["workspace", d, b]);
  }
  const trash = paths.join(ai, "runtime", "trash");
  for (const day of entryNames(trash).sort()) {
    for (const d of entryNames(paths.join(trash, day)).sort()) {
      const f = paths.join(trash, day, d, "state");
      if (!isFile(f)) continue;
      const b = stateBranch(f);
      if (b !== undefined) found.push(["trash", d, b]);
    }
  }
  const out = new Set<string>();
  for (const [where, dir, branch] of found) {
    if (dir === "" || branch === "") continue;
    for (const pass of [0, 1]) {
      let id = dir;
      if (pass === 1) {
        if (where !== "trash") continue;
        const dash = dir.lastIndexOf("-");
        const tail = dash < 0 ? dir : dir.slice(dash + 1);
        if (tail === "" || /[^0-9]/.test(tail) || dash < 0) continue;
        id = dir.slice(0, dash);
      }
      if (!validTaskId(id)) continue;
      if (branch === `${id}${suffix}`) {
        out.add(branch);
        break;
      }
    }
  }
  return out;
}

/** `jig_branch_deletable <branch>`. */
export function branchDeletable(ctx: JigCtx, b: string, recorded: () => Set<string>): boolean {
  // A live task that took this branch for a round of fixes leads it: no answer of the forge makes it go (`task start --on-branch`).
  if (liveAdoptedOn(ctx, b).length > 0) return false;
  if (branchIsJigs(ctx, b)) return true;
  if (b === cfgOf(ctx, "git.base_branch", "main")) return false;
  if (!cfgOf(ctx, "git.branch_template", "task/{id}").startsWith("{id}")) return false;
  if (!cfgBool(ctx, "git.branch_per_task", true)) return false;
  return recorded().has(b);
}

/** `jig_branch_checked_out <branch>`: out in any worktree, this one included; also when git cannot list them. */
export async function checkedOut(ctx: JigCtx, b: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return true;
  return text(r.stdout).split("\n").includes(`branch refs/heads/${b}`);
}

async function gitOk(ctx: JigCtx, args: readonly string[]): Promise<boolean> {
  return (await git(ctx, ctx.root, args)).code === 0;
}

async function revCommit(ctx: JigCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** `_hk_branch_forge_merged <branch>`: the head of a merged pull request from it, or undefined when the forge knows none. */
function forgeMerged(s: Sweep, b: string): string | undefined {
  if (s.forgeKind === "none" || s.prs.length === 0) return undefined;
  const released = new Set<string>();
  let open = false;
  const merged: Array<[string, string]> = [];
  for (const r of s.prs) {
    const st = (r[2] ?? "").toLowerCase();
    if (st === "merged" && r[1] === s.defaultBase) released.add(r[0] ?? "");
    if ((r[0] === b || r[1] === b) && (st === "open" || st === "opened")) open = true;
    if (r[0] === b && st === "merged") merged.push([r[1] ?? "", r[3] ?? ""]);
  }
  if (open) return undefined;
  for (const [base, head] of merged) if (base === s.defaultBase || released.has(base)) return head;
  return undefined;
}

/** `_hk_origin_head <heads> <branch>`: the commit ls-remote gave for refs/heads/<branch>, or "". */
function originHead(heads: string, b: string): string {
  for (const line of heads.split("\n")) {
    const f = line.split(/[ \t]+/).filter((x) => x !== "");
    if (f[1] === `refs/heads/${b}`) return f[0] ?? "";
  }
  return "";
}

/** `_hk_branch_say <branch> <lines>`: print what was said about <branch>, and log each outcome. */
function branchSay(s: Sweep, b: string, lines: string): void {
  for (const line of lines.split("\n")) {
    if (line === "") continue;
    s.out(`${line}\n`);
    if (line.includes(`: deleted superseded branch ${b} `)) hkLogAt(s.ctx, `branch=${b} where=local action=delete`);
    else if (line.endsWith(`: deleted branch ${b} on origin`)) hkLogAt(s.ctx, `branch=${b} where=origin action=delete`);
    else if (line.endsWith(`: deleted branch ${b}`)) hkLogAt(s.ctx, `branch=${b} where=local action=delete`);
    else if (line.includes(`: kept branch ${b} on origin`)) hkLogAt(s.ctx, `branch=${b} where=origin action=keep`);
    else if (line.includes(`: kept branch ${b}`)) hkLogAt(s.ctx, `branch=${b} where=local action=keep`);
  }
}

/** `jig_branches_leave_origin housekeeping <branch> <sha> ...`: one lease push; a line per branch. */
async function leaveOrigin(s: Sweep, go: ReadonlyArray<readonly [string, string]>): Promise<string> {
  if (go.length === 0) return "";
  await s.forge.originAccount("housekeeping", "read", "push");
  const leases = go.map(([b, sha]) => `--force-with-lease=refs/heads/${b}:${sha}`);
  const refs = go.map(([b]) => `:refs/heads/${b}`);
  const r = await s.forge.gitOrigin(["push", "--porcelain", ...leases, "origin", ...refs]);
  const out = r.stdout;
  let said = "";
  for (const [b] of go) {
    const ok = out.split("\n").some((l) => {
      const f = l.split("\t");
      return f[0] === "-" && f[1] === `:refs/heads/${b}`;
    });
    said += ok ? `housekeeping: deleted branch ${b} on origin\n` : `housekeeping: kept branch ${b} on origin: it is no longer at the merged commit, or origin refused\n`;
  }
  return said;
}

/** `jig_branch_leave housekeeping <branch> "" <merged>`: the local branch only (the sweep pushes origin's after its loop). */
async function leaveLocal(s: Sweep, b: string, merged0: string, recorded: () => Set<string>): Promise<string> {
  const ctx = s.ctx;
  if (!cfgBool(ctx, "git.delete_merged_branches", true)) return "";
  if (!branchDeletable(ctx, b, recorded)) return "";
  if (await checkedOut(ctx, b)) return `housekeeping: kept branch ${b}: it is checked out in a worktree\n`;
  if (!(await gitOk(ctx, ["show-ref", "--verify", "--quiet", `refs/heads/${b}`]))) return "";
  if (!(await gitOk(ctx, ["branch", "-q", "-d", b]))) {
    const tip = await revCommit(ctx, `refs/heads/${b}`);
    const merged = /[^0-9a-f]/.test(merged0) ? "" : merged0;
    if (
      merged === "" ||
      tip === "" ||
      (await checkedOut(ctx, b)) ||
      !(await isAncestor(ctx, tip, merged)) ||
      !(await gitOk(ctx, ["update-ref", "-d", `refs/heads/${b}`, tip]))
    ) {
      return `housekeeping: kept branch ${b}: git does not see all of its commits merged\n`;
    }
    await gitOk(ctx, ["config", "--remove-section", `branch.${b}`]);
  }
  return `housekeeping: deleted branch ${b}\n`;
}

// --- upgrade branches -----------------------------------------------------------------------------------------

/** `jig_upgrade_version_at <ref>`: the Jig version the manifest records at <ref>, or "". */
export async function versionAt(ctx: JigCtx, ref: string): Promise<string> {
  const m = await showPath(ctx, ref, ".ai/manifest");
  if (m === undefined) return "";
  for (const line of m.split("\n")) {
    const x = /^jig\.version:[ \t\n\v\f\r]*(.*)$/.exec(line);
    if (x !== null) return x[1] as string;
  }
  return "";
}

/** `jig_upgrade_branch_version <branch>`. */
export function branchVersion(b: string): string {
  const v = b.startsWith("jig/upgrade-") ? b.slice("jig/upgrade-".length) : b;
  // An upgrade from unreleased code is named by its label, `<version>+<build>[.dirty]`, then `-<n>` when taken: its release core.
  const plus = v.indexOf("+");
  if (plus >= 0) return releaseVersion(`v${v.slice(0, plus)}`) ?? "";
  if (releaseVersion(`v${v}`) !== undefined) return v;
  const dash = v.lastIndexOf("-");
  const head = dash < 0 ? v : v.slice(0, dash);
  return releaseVersion(`v${head}`) ?? "";
}

function versionCore(v: string): string {
  const i = v.indexOf("+");
  return i < 0 ? v : v.slice(0, i);
}

/** `jig_version_newer <a> <b>`: a is a strictly newer release than b. */
function versionNewer(a0: string, b0: string): boolean {
  const a = releaseVersion(`v${versionCore(a0)}`);
  const b = releaseVersion(`v${versionCore(b0)}`);
  if (a === undefined || b === undefined) return false;
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] as number) !== (pb[i] as number)) return (pa[i] as number) > (pb[i] as number);
  return false;
}

/** `jig_upgrade_superseded <branch> <ref> <base-ref>`: the version the base carries, or undefined. */
async function superseded(ctx: JigCtx, b: string, ref: string, baseRef0: string): Promise<string | undefined> {
  const v = branchVersion(b);
  if (v === "") return undefined;
  const at = await versionAt(ctx, ref);
  if (at === "" || versionCore(at) !== v) return undefined;
  const have = await versionAt(ctx, baseRef0);
  if (have === "") return undefined;
  if (!versionNewer(versionCore(have), v)) return undefined;
  return have;
}

/** The manifest at <ref>: its text, "" when <ref> holds none, undefined when git could not say. */
async function manifestAt(ctx: JigCtx, ref: string): Promise<string | undefined> {
  const m = await showPath(ctx, ref, ".ai/manifest");
  if (m !== undefined) return m;
  const l = await git(ctx, ctx.root, ["ls-tree", "--name-only", ref, "--", ".ai/manifest"]);
  return l.code === 0 && l.stdout.length === 0 ? "" : undefined;
}

/** `jig_upgrade_manifest_paths_at <ref>`; undefined when git could not read the manifest. */
export async function manifestPathsAt(ctx: JigCtx, ref: string): Promise<string[] | undefined> {
  const m = await manifestAt(ctx, ref);
  if (m === undefined) return undefined;
  const out: string[] = [];
  let body = false;
  const lines = m.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (let line of lines) {
    line = line.replace(/\r$/, "");
    if (body) {
      if (line !== "") out.push(line.replace(/^[^ ]* /, ""));
      continue;
    }
    if (line === "---") body = true;
  }
  return out;
}

/**
 * The runtime files the header of the manifest at `ref` records as connected hooks (`hook.<runtime>.<hook>: <hash> <file>`): an
 * upgrade commit that connected a hook touches them besides the manifest's own paths
 * (adr-20261221-jig-connects-its-hooks-into-the-runtime-config).
 */
async function hookFiles(ctx: JigCtx, ref: string): Promise<string[] | undefined> {
  const m = await manifestAt(ctx, ref);
  if (m === undefined) return undefined;
  return hookRecordLines(m).flatMap(([, value]) => /^[^ ]* (.+)$/.exec(value)?.[1] ?? []);
}

/**
 * The paths an upgrade commit at `ref` over `base` may touch: both manifests', the hook files they record, `.ai/manifest`,
 * `AGENTS.md`. Undefined when git could not read a manifest.
 */
export async function jigsPaths(ctx: JigCtx, base: string, ref: string): Promise<ReadonlySet<string> | undefined> {
  const lists = [await manifestPathsAt(ctx, base), await manifestPathsAt(ctx, ref), await hookFiles(ctx, base), await hookFiles(ctx, ref)];
  const out = new Set([".ai/manifest", "AGENTS.md"]);
  for (const list of lists) {
    if (list === undefined) return undefined;
    for (const p of list) out.add(p);
  }
  return out;
}

/** Whether `sha` is a commit of Jig's upgrade to `label`: its subject, one parent, and only paths of `allowed`; undefined when git could not say. */
export async function isJigsCommit(ctx: JigCtx, sha: string, label: string, allowed: ReadonlySet<string>): Promise<boolean | undefined> {
  const log = await git(ctx, ctx.root, ["log", "-1", "--format=%s", sha]);
  if (log.code !== 0) return undefined;
  const subject = text(log.stdout).replace(/\n$/, "");
  if (!(subject.startsWith("Upgrade Jig ") && subject.endsWith(` -> ${label}`) && subject.length >= `Upgrade Jig  -> ${label}`.length)) return false;
  const list = await git(ctx, ctx.root, ["rev-list", "--parents", "-1", sha]);
  if (list.code !== 0) return undefined;
  if (text(list.stdout).split(/[ \t\n]+/).filter((x) => x !== "").length !== 2) return false;
  const diff = await git(ctx, ctx.root, ["-c", "core.quotepath=off", "diff-tree", "--no-commit-id", "--name-only", "-r", `${sha}^`, sha]);
  if (diff.code !== 0) return undefined;
  return !text(diff.stdout)
    .split("\n")
    .some((p) => p !== "" && !allowed.has(p));
}

/**
 * `jig_upgrade_commits_are_jigs <base-ref> <ref> <label>`: the first commit that is not Jig's, "" when it passed, or "none" with
 * no commit. What git cannot read is never Jig's, so the branch is kept.
 */
export async function notJigs(ctx: JigCtx, base: string, ref: string, label: string): Promise<{ ok: boolean; first: string }> {
  const allowed = await jigsPaths(ctx, base, ref);
  const list = await git(ctx, ctx.root, ["rev-list", `${base}..${ref}`]);
  const shas = (list.code === 0 ? text(list.stdout) : "").split("\n").filter((x) => x !== "");
  if (shas.length === 0) return { ok: false, first: "" };
  for (const sha of shas) {
    if (allowed === undefined || (await isJigsCommit(ctx, sha, label, allowed)) !== true) return { ok: false, first: sha };
  }
  return { ok: true, first: "" };
}

function notJigsWhat(first: string): string {
  return first !== "" ? `commit ${first.slice(0, 7)} on it is not Jig's upgrade` : "it holds no commit of Jig's upgrade";
}

/** `_hk_open_prs_of <branch> <head|base>`: `[head-commit, url]` of the open pull requests; undefined when not known. */
async function openPrsOf(s: Sweep, b: string, w: "head" | "base"): Promise<Array<readonly [string, string]> | undefined> {
  let lines: string[];
  if (s.forgeKind === "github") {
    const r = await s.forge.gh(
      ["pr", "list", w === "head" ? "--head" : "--base", b, "--state", "open", "--limit", "100", "--json", "headRefName,baseRefName,headRefOid,url", "--jq", '.[] | "\\(.headRefName)\\t\\(.baseRefName)\\t\\(.headRefOid)\\t\\(.url)"'],
      false,
    );
    if (r.code !== 0) return undefined;
    lines = r.stdout.split("\n");
  } else if (s.forgeKind === "gitlab") {
    const r = await s.forge.glab(["mr", "list", w === "head" ? "--source-branch" : "--target-branch", b, "--per-page", "100", "--output", "json"]);
    if (r.code !== 0) return undefined;
    lines = glabFields(r.stdout, ["source_branch", "target_branch", "sha", "web_url@/merge_requests/"]);
  } else return undefined;
  const out: Array<readonly [string, string]> = [];
  // The forge's filter, asked again here: the head or base must be <branch> exactly.
  for (const line of lines) {
    const f = line.split("\t");
    if ((f[0] ?? "") === "") continue;
    if ((w === "head" && f[0] === b) || (w === "base" && f[1] === b)) out.push([f[2] ?? "", f[3] ?? ""]);
  }
  return out;
}

/**
 * `_hk_close_pull_request <branch> <url> <comment>`: close the open pull request (merge request) of <branch> with a
 * comment, on the forge the run asked. Closing only: the branch is deleted by the sweep's own push, never by the forge.
 */
async function closePullRequest(s: Sweep, b: string, url: string, comment: string): Promise<boolean> {
  if (s.forgeKind === "github") return (await s.forge.gh(["pr", "close", url, "--comment", comment], false)).code === 0;
  if (s.forgeKind === "gitlab") return (await s.forge.glab(["mr", "note", b, "-m", comment])).code === 0 && (await s.forge.glab(["mr", "close", b])).code === 0;
  return false;
}

function sayOrPrint(s: Sweep, b: string, line: string): void {
  if (s.dry) s.out(`${line}\n`);
  else branchSay(s, b, line);
}

/**
 * What the forge leaves of origin's copy of a superseded upgrade branch at the checked commit `rsha`: its open pull request is
 * closed first where the run may. True when the sweep's push may delete the branch; false when it stays, and always in a dry run.
 */
export async function forgeLetsGo(s: Sweep, b: string, rsha: string, have: string, prRights: boolean): Promise<boolean> {
  const base = s.defaultBase;
  const rows = await openPrsOf(s, b, "head");
  const stacked = rows === undefined ? undefined : await openPrsOf(s, b, "base");
  if (rows === undefined || stacked === undefined) {
    sayOrPrint(s, b, `housekeeping: kept branch ${b} on origin: the forge did not say whether a pull request is open on it`);
    return false;
  }
  if (stacked.length > 0) {
    sayOrPrint(s, b, `housekeeping: kept branch ${b} on origin: a pull request is stacked on it`);
    return false;
  }
  if (rows.length > 0) {
    const first = rows[0]?.[1] ?? "";
    if (!prRights) {
      sayOrPrint(s, b, `housekeeping: kept branch ${b} on origin: its pull request ${first} is open; closing it needs agent.git pr or above`);
      return false;
    }
    if (rows.some(([psha]) => psha !== rsha)) {
      sayOrPrint(s, b, `housekeeping: kept branch ${b} on origin: its pull request ${first} is not at the checked commit`);
      return false;
    }
    if (s.dry) {
      for (const [, url] of rows) if (url !== "") s.out(`would close pull request ${url}\n`);
    } else {
      const textBody = `Superseded: ${base} already carries Jig ${have}, newer than this upgrade (${branchVersion(b)}). Closed by Jig housekeeping, which also deletes the branch; restore it from this pull request if anything on it is still needed.`;
      for (const [, url] of rows) {
        if (!(await closePullRequest(s, b, url, textBody))) {
          branchSay(s, b, `housekeeping: kept branch ${b} on origin: its pull request ${url} could not be closed`);
          return false;
        }
        s.out(`housekeeping: closed pull request ${url}: superseded by Jig ${have}\n`);
        hkLogAt(s.ctx, `branch=${b} where=origin action=close-pr`);
      }
    }
  }
  if (s.dry) {
    s.out(`would delete superseded branch ${b} on origin, if it is still at the checked commit\n`);
    return false;
  }
  return true;
}

/** `_hk_superseded_upgrade`: an upgrade branch that has not landed, deleted when the base carries a newer Jig. */
async function supersededUpgrade(
  s: Sweep,
  b: string,
  defRef: string,
  remoteOk: boolean,
  remoteRights: boolean,
  prRights: boolean,
  heads: string,
  originGo: Array<readonly [string, string]>,
): Promise<void> {
  const ctx = s.ctx;
  const base = s.defaultBase;
  let localKept = false;
  const tip = await revCommit(ctx, `refs/heads/${b}`);
  if (tip !== "") {
    const have = await superseded(ctx, b, tip, defRef);
    if (have !== undefined) {
      const label = await versionAt(ctx, tip);
      const j = await notJigs(ctx, defRef, tip, label);
      if (j.ok) {
        if (s.dry) s.out(`would delete superseded branch ${b}\n`);
        else if (await gitOk(ctx, ["update-ref", "-d", `refs/heads/${b}`, tip])) {
          await gitOk(ctx, ["config", "--remove-section", `branch.${b}`]);
          branchSay(s, b, `housekeeping: deleted superseded branch ${b} (was ${tip.slice(0, 7)}): ${base} carries Jig ${have}`);
        } else {
          localKept = true;
          branchSay(s, b, `housekeeping: kept branch ${b}: it moved while it was being deleted`);
        }
      } else {
        localKept = true;
        sayOrPrint(s, b, `housekeeping: kept branch ${b}: superseded by Jig ${have} on ${base}, but ${notJigsWhat(j.first)}; delete it yourself once nothing on it is needed`);
      }
    }
  }
  if (localKept || !remoteRights) return;
  let rsha: string;
  if (s.dry) {
    if (!cfgBool(ctx, "housekeeping.fetch", true)) return;
    rsha = await revCommit(ctx, `refs/remotes/origin/${b}`);
    if (rsha === "") return;
  } else {
    if (!remoteOk) return;
    rsha = originHead(heads, b);
    if (rsha === "") return;
    const trk = await revCommit(ctx, `refs/remotes/origin/${b}`);
    if (trk !== rsha) {
      if (branchVersion(b) === "") return;
      branchSay(s, b, `housekeeping: kept branch ${b} on origin: superseded, but origin's copy is not fetched here, so what is on it cannot be checked`);
      return;
    }
  }
  const have = await superseded(ctx, b, rsha, defRef);
  if (have === undefined) return;
  const label = await versionAt(ctx, rsha);
  const j = await notJigs(ctx, defRef, rsha, label);
  if (!j.ok) {
    if (tip !== rsha) sayOrPrint(s, b, `housekeeping: kept branch ${b} on origin: superseded by Jig ${have} on ${base}, but ${notJigsWhat(j.first)}; delete it yourself once nothing on it is needed`);
    return;
  }
  if (await forgeLetsGo(s, b, rsha, have, prRights)) originGo.push([b, rsha]);
}

/** `_hk_branch_sweep <dry> <keep>`: delete the branches Jig made whose work has landed and that nothing here needs. */
export async function branchSweep(s: Sweep, keep: ReadonlySet<string>): Promise<void> {
  const ctx = s.ctx;
  if (!cfgBool(ctx, "git.delete_merged_branches", true)) return;
  if (cloneRoot(ctx.root) !== ctx.root) return;
  let rec: Set<string> | undefined;
  const recorded = (): Set<string> => (rec ??= recordedBranches(ctx));
  const defRef = await baseRef(ctx, s.defaultBase);
  if (defRef === "") return;
  let remoteRights = false;
  let prRights = false;
  for (const lvl of [cfgOf(ctx, "agent.git", "none"), cfgOf(ctx, "autopilot.git", ""), cfgOf(ctx, "agent.git_staging", "")]) {
    if (lvl === "push" || lvl === "pr" || lvl === "merge") remoteRights = true;
    if (lvl === "pr" || lvl === "merge") prRights = true;
  }
  let remoteOk = false;
  let heads = "";
  if (!s.dry && remoteRights && (await s.forge.hasOrigin())) await s.forge.originAccount("housekeeping", "read");
  if (!s.dry && remoteRights && cfgBool(ctx, "housekeeping.fetch", true) && (await s.forge.hasOrigin())) {
    const r = await s.forge.gitOrigin(["ls-remote", "--heads", "origin"]);
    if (r.code === 0) {
      heads = r.stdout;
      remoteOk = true;
    }
  }
  const names = new Set<string>();
  const h = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]);
  const o = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname:strip=3)", "refs/remotes/origin/"]);
  for (const r of [h, o]) for (const n of text(r.stdout).split("\n")) if (n !== "" && n !== "HEAD") names.add(n);
  const list = [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const originGo: Array<readonly [string, string]> = [];
  for (const b of list) {
    if (!branchDeletable(ctx, b, recorded)) continue;
    if (keep.has(b)) continue;
    if (await checkedOut(ctx, b)) continue;
    let landed = false;
    let sha = forgeMerged(s, b);
    if (sha !== undefined) landed = true;
    else {
      sha = "";
      const tip = await resolveRef(ctx, b);
      if (tip !== "" && (await isAncestor(ctx, tip, defRef))) landed = true;
    }
    if (!landed) {
      if (b.startsWith("jig/upgrade-")) await supersededUpgrade(s, b, defRef, remoteOk, remoteRights, prRights, heads, originGo);
      continue;
    }
    const haveLocal = await gitOk(ctx, ["show-ref", "--verify", "--quiet", `refs/heads/${b}`]);
    const haveTrack = await gitOk(ctx, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${b}`]);
    if (s.dry) {
      if (haveLocal) s.out(`would delete branch ${b}\n`);
      if (sha !== "" && haveTrack && remoteRights && cfgBool(ctx, "housekeeping.fetch", true)) {
        s.out(`would delete branch ${b} on origin, if it is still at the merged commit\n`);
      }
      continue;
    }
    const rsha = remoteOk ? originHead(heads, b) : "";
    const merged = sha;
    if (sha === "" || rsha === "" || sha !== rsha) sha = "";
    const out = await leaveLocal(s, b, merged, recorded);
    branchSay(s, b, out);
    if (!out.includes(`: kept branch ${b}:`) && sha !== "") originGo.push([b, sha]);
    if (remoteOk && haveTrack && rsha === "" && !(await gitOk(ctx, ["show-ref", "--verify", "--quiet", `refs/heads/${b}`]))) {
      await gitOk(ctx, ["branch", "-q", "-d", "-r", `origin/${b}`]);
    }
  }
  if (originGo.length > 0) {
    const out = await leaveOrigin(s, originGo);
    for (const [b] of originGo) {
      branchSay(s, b, out.split("\n").filter((l) => l.includes(` branch ${b} on origin`)).join("\n"));
    }
  }
}
