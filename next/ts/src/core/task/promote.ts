// `jig task promote`, "prepare for prod" (scripts/lib/promote.sh and `task_promote` in scripts/lib/task.sh;
// adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone): a task tested on the staging branch reaches a pull
// request into the base branch. It runs from git and the forge alone — a CI runner has the repository and a forge token,
// never a workspace, a queue or `agent.git` — and every refusal comes before the first step that leaves the machine
// (adr-20260925-a-ship-refuses-before-it-sends), but one: when origin's branch is not the tested one, auto-merge on the
// open promotion is switched off first. With `git.promote_merge: auto` the forge's auto-merge is switched on where the
// base requires checks and the promotion is no release (adr-20261112-a-promotion-merges-itself-only-where-ci-gates-it).
// A person's promotion (`--by human`, adr-20261114-a-persons-pull-request-action-does-not-read-agent-git) does not read
// the git level.

import type { JigCtx } from "../context.ts";
import { asFailureCode, die, JigError } from "../errors.ts";
import { git, text, waitSeconds } from "../exec.ts";
import { errorLine, firstLine, Forge, glabFields, glabIid } from "../forge/forge.ts";
import type { NetResult } from "../forge/net.ts";
import { gitFlowProblems } from "../doctor/doctor.ts";
import { baseRef } from "../git/refs.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { queuePlace } from "../queue/read.ts";
import { epicByPullRequest, epicsCarried, fetchEpics, openEpics, specOfEpic, unfinishedText } from "../staging/epics.ts";
import type { CarriedEpic } from "../staging/epics.ts";
import { differsCheck, differsNamed, differsTail, removedDiffering } from "../spec/differs.ts";
import { forgeCacheNote } from "../staging/forgecache.ts";
import { stagingWalk } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { readQueueLines } from "../storage/queue.ts";
import { revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { removeQuiet } from "../storage/taskfiles.ts";
import { makeTempFile } from "../storage/verify-files.ts";
import { isFile, putFile, readBytes } from "../storage/taskwrite.ts";
import { promoteCommandRefusal } from "./actions.ts";
import { taskBase } from "./current.ts";
import { taskJsonOne } from "./json.ts";
import { branchTemplate, recordedBranch } from "./template.ts";
import { ancestor, mergeConflicts, onCiRunner, short, stagingBranchProblems, untestedCount } from "./promote-branch.ts";
import { landedHeads, mergedIntoBase } from "./promote-merged.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { notesGap, releaseRaise } from "./release.ts";
import { flowAgrees } from "./ship.ts";
import type { Out } from "./shipsteps.ts";
import { taskUsage } from "./usage.ts";
import { claimOrRefuse, rewriteState, validRevision, warn } from "./write.ts";
import type { Say } from "./write.ts";

const WHO = "task promote";

/** The seconds to wait before each further read of a pull request the forge may not show right yet. */
const READ_WAITS: readonly number[] = [1, 2, 3, 4];

/** The jq filter gh is given for classic branch protection: how many status checks the base requires (0 when off or none). */
export const CLASSIC_PROTECTION_FILTER =
  '(if .protection.required_status_checks == null then {} else .protection.required_status_checks end) as $r | if $r.enforcement_level == "off" then 0 else (((if $r.contexts == null then [] else $r.contexts end) + (if $r.checks == null then [] else $r.checks end)) | length) end';

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

function nonEmpty(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** `IFS=$'\t' read -r a b c`: tabs are IFS whitespace, so runs of them are one separator; the last field takes the rest. */
function readTabs(line: string, n: number): string[] {
  let rest = line.replace(/^\t+/, "");
  const res: string[] = [];
  for (let k = 0; k < n - 1; k++) {
    const i = rest.indexOf("\t");
    if (i < 0) {
      res.push(rest);
      rest = "";
      continue;
    }
    res.push(rest.slice(0, i));
    rest = rest.slice(i).replace(/^\t+/, "");
  }
  res.push(rest.replace(/\t+$/, ""));
  return res;
}

/** `read -r a b c d`: the words of the first line, the last taking the rest. */
function words(s: string, n: number): string[] {
  let rest = (s.split("\n")[0] ?? "").replace(/^[ \t]+/, "");
  const res: string[] = [];
  for (let k = 0; k < n - 1; k++) {
    const m = /^([^ \t]*)[ \t]*/.exec(rest) as RegExpExecArray;
    res.push(m[1] as string);
    rest = rest.slice(m[0].length);
  }
  res.push(rest.replace(/[ \t]+$/, ""));
  return res;
}

/** A coded refusal: `_promote_refuse <code> <message>`. */
function refuse(code: string, message: string): JigError {
  return new JigError(asFailureCode(code), message);
}

/** A promotion only a person can finish (exit 3); under `--json` a coded refusal instead. */
export class NeedsPerson extends Error {}

/** `_promote_needs_person <code> <message>`: under `--json` a coded refusal; else the message goes to `err` and the signal for exit 3 comes back. */
export function needsPerson(run: Pick<PromoteRun, "json" | "err">, code: string, message: string): NeedsPerson {
  if (run.json) throw refuse(code, message);
  run.err(`${message}\n`);
  return new NeedsPerson(message);
}

/** `_promote_branch_of <id>`. */
const branchOf = recordedBranch;

async function gitOut(ctx: JigCtx, args: readonly string[]): Promise<{ ok: boolean; text: string }> {
  const r = await git(ctx, ctx.root, args);
  return { ok: r.code === 0, text: r.code === 0 ? text(r.stdout) : "" };
}

async function commitOf(ctx: JigCtx, ref: string): Promise<string> {
  const r = await gitOut(ctx, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok ? chomp(r.text) : "";
}

/** The flow and its branches, `_promote_flow`. */
interface Flow {
  readonly flow: string;
  readonly base: string;
  readonly staging: string;
}

/** What one run shares between its tasks. */
export interface PromoteRun {
  readonly ctx: JigCtx;
  readonly forge: Forge;
  readonly out: Out;
  readonly err: Say;
  readonly byHuman: boolean;
  readonly json: boolean;
  /** The revision claimed right before the first thing is sent; "" for none. */
  readonly expected: string;
  /** The tasks of `--all` whose pull requests the forge has already said go into no epic. */
  readonly noEpic: Set<string>;
}

/** `_promote_flow <who>`: the project's flow, which must be staging. */
async function promoteFlow(ctx: JigCtx): Promise<Flow> {
  const problems = await gitFlowProblems(ctx);
  if (problems.length > 0) {
    throw refuse("failed", `${WHO}: the project's git flow cannot be read:\n${problems.join("\n")}\nFix it in .ai/config.yaml (jig doctor names the same) and run again.`);
  }
  const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  if (flow !== "staging") throw refuse("failed", `${WHO}: the git flow is ${flow !== "" ? flow : "direct"}, not staging; a task reaches ${base} by jig task ship`);
  return { flow, base, staging: cfg(ctx, ctx.keys, "git.staging_branch", "") };
}

/** `_promote_full_history`: refuse a shallow clone. */
async function fullHistory(ctx: JigCtx): Promise<void> {
  if (chomp((await gitOut(ctx, ["rev-parse", "--is-shallow-repository"])).text) === "true") {
    throw refuse(
      "shallow-clone",
      `${WHO}: this clone is shallow, so what the tested commit contains cannot be told. Fetch the full history (actions/checkout fetch-depth: 0; GitLab GIT_DEPTH: 0) and run again.`,
    );
  }
}

/** `_promote_fetch <who> <name>...`: refresh origin/<name> for each, refused when one cannot be fetched. */
async function promoteFetch(run: PromoteRun, names: readonly string[]): Promise<void> {
  const { forge } = run;
  if (!(await forge.hasOrigin())) throw refuse("failed", `${WHO}: this clone has no origin, so nothing can be judged against what was tested`);
  await forge.originAccount(WHO, "read");
  for (const name of names) {
    const r = await forge.gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`], { LC_ALL: "C" });
    if (r.code === 0) continue;
    const out = chomp(`${r.stdout}${r.stderr}`);
    if (out.includes("couldn't find remote ref")) throw refuse("not-found", `${WHO}: origin has no branch ${name}; what was not pushed was not tested`);
    throw refuse(
      "failed",
      `${WHO}: could not fetch ${name} from origin, so it cannot be judged as origin has it now. Nothing was pushed and no pull request opened; fix the fetch and run again.\n${out}`,
    );
  }
}

/** `promoteFetch` of the task's branch: the refusal where origin has no such branch, for the caller to judge. */
async function fetchTaskBranch(run: PromoteRun, branch: string): Promise<JigError | undefined> {
  try {
    await promoteFetch(run, [branch]);
    return undefined;
  } catch (e) {
    if (e instanceof JigError && e.code === "not-found") return e;
    throw e;
  }
}

/**
 * Whether a branch origin no longer has was brought to the base by a merged promotion, as GitLab does when it deletes the
 * branch it merges. The branch here and the head of its newest pull request into staging are both judged: either may hold
 * work the other lacks. Without the branch here, as on a runner, that pull request alone; without it too, or with no
 * answer from the forge, no.
 */
async function goneIsInBase(run: PromoteRun, j: { id: string; branch: string; base: string; staging: string; baseSha: string }): Promise<boolean> {
  const { ctx, forge } = run;
  const { id, branch, base, staging, baseSha } = j;
  const landed = await landedHeads(forge, branch, staging);
  if (landed === undefined) return false;
  const heads = [await commitOf(ctx, `refs/heads/${branch}`), landed[0] ?? ""].filter((h) => h !== "");
  for (const sha of heads) {
    if (!(await mergedIntoBase(ctx, forge, base, baseSha, [{ id, name: branch, sha }])).urls.has(id)) return false;
  }
  return heads.length > 0;
}

/** `_promote_tested_commit`: the tested commit (on origin/<staging>) and the base's commit. */
export async function testedCommit(ctx: JigCtx, commitArg: string, base: string, staging: string): Promise<{ csha: string; baseSha: string }> {
  const stip = await commitOf(ctx, `refs/remotes/origin/${staging}`);
  if (stip === "") throw refuse("failed", `${WHO}: origin has no ${staging} branch, so nothing was tested on it`);
  let csha = stip;
  if (commitArg !== "") {
    csha = await commitOf(ctx, commitArg);
    if (csha === "") throw refuse("not-found", `${WHO}: --commit ${commitArg} names no commit here; fetch it and run again`);
    if (!(await ancestor(ctx, csha, stip))) throw refuse("failed", `${WHO}: ${commitArg} is not a commit of origin/${staging}; the tested commit is one the staging branch has`);
  }
  const bref = await baseRef(ctx, base);
  if (bref === "") throw refuse("failed", `${WHO}: no branch ${base} here or on origin; fetch it and run again`);
  return { csha, baseSha: await commitOf(ctx, bref) };
}

/**
 * What a promotion asks of the forge's side: the three calls the merge of a pull request needs, each as `Forge` has it (so
 * GitHub is asked as the clone's account; `Forge` is one). A test answers them with no process.
 */
export interface PromoteForge {
  gh(args: readonly string[], bounded: boolean): Promise<NetResult>;
  glab(args: readonly string[]): Promise<NetResult>;
  forgeKind(): Promise<"github" | "gitlab" | "none">;
}

/** How switching auto-merge off went: `not-on` where there was nothing to switch off. */
export type SwitchOff = "off" | "not-on" | "locked" | "failed";

/** The seconds before each further try of a call GitLab answered 405. */
const RETRY_WAITS = [1, 2];

/** The top-level object of a JSON answer, or undefined. */
function jsonObject(json: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * "<url>\t<title>" of `glab mr list --output json`, by each merge request's own fields: its author comes first in the text,
 * with a `web_url` of their own. Undefined for an answer that is no list.
 */
function gitlabList(json: string): string[] | undefined {
  let list: unknown;
  try {
    list = JSON.parse(json.trim() === "" ? "[]" : json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  return (list as (Record<string, unknown> | null)[]).flatMap((o) => {
    const url = o?.["web_url"];
    const title = o?.["title"];
    return typeof url === "string" ? [`${url}\t${typeof title === "string" ? title.replace(/[\t\n]/g, " ") : ""}`] : [];
  });
}

/**
 * What `jig task promote` does at the forge once the pull request is open: the open promotion's state and its auto-merge,
 * the decision and the printing of the merge (adr-20261112-a-promotion-merges-itself-only-where-ci-gates-it). It holds what
 * the run learned of the forge and of its own push, for the refusals that switch auto-merge off and for `--json`.
 */
export class PromotionMerge {
  mergeOutcome = "";
  mergeReason = "";
  /** Whether this run pushed the task branch. */
  pushed = false;
  /** The head origin's branch had before this run pushed it, "" when it had none: what a slow forge may still show. */
  priorHead = "";
  /** The wait before a further read of the pull request: real by default, a test's own in tests. */
  wait: (seconds: number) => Promise<void> = waitSeconds;
  private kind = "";
  private prState = "unknown";
  private prDraft = "false";
  private prHead = "";
  private prAuto = "off";

  private readonly forge: PromoteForge;
  private readonly out: Out;
  private readonly err: Say;

  constructor(forge: PromoteForge, out: Out, err: Say) {
    this.forge = forge;
    this.out = out;
    this.err = err;
  }

  /** `_promote_kind_once`. */
  async kindOnce(): Promise<string> {
    if (this.kind === "") {
      try {
        this.kind = await this.forge.forgeKind();
      } catch {
        this.kind = "none";
      }
      if (this.kind === "") this.kind = "none";
    }
    return this.kind;
  }

  /**
   * `_promote_pr_rows <head> <base> <open|all>`: "<url>\t<title>" of the pull requests, newest first; undefined where
   * GitLab gave no list, which is not an empty one.
   */
  async prRows(head: string, base: string, state: "open" | "all"): Promise<string[] | undefined> {
    let kind: string;
    try {
      kind = await this.forge.forgeKind();
    } catch {
      return [];
    }
    if (kind === "github") {
      const r = await this.forge.gh(["pr", "list", "--head", head, "--base", base, "--state", state, "--json", "url,title", "--jq", '.[] | .url + "\\t" + .title'], true);
      return nonEmpty(chomp(r.stdout));
    }
    if (kind === "gitlab") {
      const args = ["mr", "list", "--source-branch", head, "--target-branch", base, ...(state === "all" ? ["--all"] : []), "--output", "json"];
      const r = await this.forge.glab(args);
      return r.code === 0 ? gitlabList(r.stdout) : undefined;
    }
    return [];
  }

  /** `_promote_open_url <head> <base>`: the open pull request from <head> into <base>, "" for none, undefined for no answer. */
  async openUrl(head: string, base: string): Promise<string | undefined> {
    const rows = await this.prRows(head, base, "open");
    if (rows === undefined) return undefined;
    const first = rows[0] ?? "";
    const url = first.split("\t")[0] as string;
    return url.startsWith("https://") ? url : "";
  }

  /** `_promote_refuse_untested`: switch auto-merge off on the open promotion first, then refuse. */
  async refuseUntested(code: string, msg0: string, branch: string, base: string): Promise<never> {
    let msg = msg0;
    const url = await this.openUrl(branch, base);
    if (url === undefined) msg += `\nCould not tell whether a merge request from ${branch} into ${base} is open with auto-merge on; look there yourself.`;
    else if (url !== "") {
      const off = await this.autoOff(url, `${branch} is not the commit that was tested`);
      if (off === "off") msg += `\nAuto-merge on ${url} was switched off: it would have merged this into ${base} on green CI.`;
      // GitLab's words only: what GitHub is told stays as it was.
      else if (this.kind === "gitlab") {
        if (off === "not-on") msg += this.prState === "merged" ? `\n${url} is merged already.` : `\nAuto-merge was not on for ${url}.`;
        else if (off === "locked") msg += `\nGitLab is already merging ${url}; it cannot be stopped from here.`;
        else msg += `\nCould not check or switch off auto-merge on ${url}; look at the merge request yourself.`;
      }
    }
    throw refuse(code, msg);
  }

  // --- the merge of the promotion ----------------------------------------------------------------------------------

  /** `_promote_merge`: decide and print the merge of the promotion at <url>. */
  async merge(url: string, tip: string, base: string, pm: string, may: boolean, level: string, draft: boolean, release: { file: string; old: string; now: string } | undefined): Promise<void> {
    if (pm !== "auto") {
      this.out(`${WHO}: the merge is the person's (git.promote_merge: ${pm})\n`);
      this.mergeOutcome = "person";
      this.mergeReason = `git.promote_merge: ${pm}`;
      return;
    }
    const kind = await this.kindOnce();
    if (release !== undefined) {
      const why = `this promotion is a release (${release.file} ${release.old} -> ${release.now})`;
      const off = await this.autoOff(url, why);
      if (draft) await this.makeDraft(url);
      this.notOnAfter(url, why, off);
      return;
    }
    if (!may) {
      this.notOn(`agent.git is ${level} in this clone; switching it on needs merge`);
      return;
    }
    if (kind === "github") await this.autoGithub(url, tip, base);
    else if (kind === "gitlab") await this.autoGitlab(url, tip);
    else this.notOn("no forge available");
  }

  /** `_promote_not_on <why>`. */
  private notOn(why: string): void {
    this.out(`auto-merge not switched on: ${why}; the merge is the person's\n`);
    this.mergeOutcome = "not-switched-on";
    this.mergeReason = why;
  }

  /** `notOn` after a switch-off: on GitLab, never "not switched on" where auto-merge may still be on. */
  private notOnAfter(url: string, why: string, off: SwitchOff): void {
    if (this.kind !== "gitlab" || off === "off" || off === "not-on") return this.notOn(why);
    const said = off === "locked" ? "GitLab is merging it now" : "look at the merge request and switch it off there";
    this.out(`auto-merge may still be on ${url} (${why}); ${said}\n`);
    this.mergeOutcome = "not-switched-on";
    this.mergeReason = `it may still be on: ${why}`;
  }

  /** What the forge says of the pull request; GitLab's `locked` lasts while it merges, so it is read again. */
  private async autoState(url: string): Promise<void> {
    await this.readState(url);
    for (const w of READ_WAITS) {
      if (this.prState !== "locked") return;
      await this.wait(w);
      await this.readState(url);
    }
  }

  /** `_promote_auto_state <url>`: one read; anything unread stays `unknown`. */
  private async readState(url: string): Promise<void> {
    this.prState = "unknown";
    this.prDraft = "false";
    this.prHead = "";
    this.prAuto = "off";
    const kind = this.kind !== "" ? this.kind : "none";
    if (kind === "github") {
      const r = await this.forge.gh(
        ["pr", "view", url, "--json", "state,isDraft,headRefOid,autoMergeRequest", "--jq", '"\\(.state) \\(.isDraft) \\(.headRefOid) \\(if .autoMergeRequest then "on" else "off" end)"'],
        true,
      );
      if (r.code !== 0) return;
      const [s = "", d = "", h = "", a = ""] = words(chomp(r.stdout), 4);
      if (s === "OPEN") this.prState = "open";
      else if (s === "MERGED") this.prState = "merged";
      else if (s === "CLOSED") this.prState = "closed";
      else return;
      this.prDraft = d !== "" ? d : "false";
      this.prHead = h;
      if (a === "on") this.prAuto = "on";
    } else if (kind === "gitlab") {
      const iid = glabIid(url);
      if (iid === "") return;
      const r = await this.forge.glab(["mr", "view", iid, "--output", "json"]);
      if (r.code !== 0) return;
      const json = r.stdout;
      const s = glabFields(json, ["state"]).join("\n");
      if (s === "opened") this.prState = "open";
      else if (s === "merged") this.prState = "merged";
      else if (s === "closed") this.prState = "closed";
      else if (s === "locked") this.prState = "locked";
      else return;
      const flat = json.replace(/[ \n]/g, "");
      if (flat.includes('"draft":true') || flat.includes('"work_in_progress":true')) this.prDraft = "true";
      if (flat.includes('"merge_when_pipeline_succeeds":true') || flat.includes('"auto_merge_enabled":true')) this.prAuto = "on";
      let h = glabFields(flat, ["head_sha"]).join("\n");
      if (h === "") h = glabFields(flat, ["sha"]).join("\n");
      this.prHead = h;
    }
  }

  /** `_promote_base_gated_github <base>`: yes, no, or unknown. */
  private async baseGatedGithub(base: string): Promise<string> {
    const a = await this.forge.gh(["api", `repos/{owner}/{repo}/rules/branches/${base}`, "--jq", '[.[] | select(.type == "required_status_checks")] | length'], true);
    let rules = a.code === 0 ? chomp(a.stdout) : "";
    const b = await this.forge.gh(
      [
        "api",
        `repos/{owner}/{repo}/branches/${base}`,
        "--jq",
        CLASSIC_PROTECTION_FILTER,
      ],
      true,
    );
    let classic = b.code === 0 ? chomp(b.stdout) : "";
    if (!/^[0-9]+$/.test(rules)) rules = "";
    if (!/^[0-9]+$/.test(classic)) classic = "";
    if (Number(rules || "0") > 0 || Number(classic || "0") > 0) return "yes";
    if (rules !== "" || classic !== "") return "no";
    return "unknown";
  }

  /**
   * The forge may still show the head from before this run's push: while it shows exactly that one, read again, waiting 1 to
   * 4 seconds, so that a correct auto-merge is not switched off. Any other head is judged at once.
   */
  private async afterPush(url: string): Promise<void> {
    if (!this.pushed || this.priorHead === "") return;
    for (const w of READ_WAITS) {
      if (this.prHead !== this.priorHead) return;
      await this.wait(w);
      await this.autoState(url);
    }
  }

  /** `_promote_auto_settled <url> <base>`. */
  private async autoSettled(url: string, base: string): Promise<void> {
    await this.autoState(url);
    // The forge may confirm late: while the pull request is open and auto-merge does not show, read again.
    for (const w of READ_WAITS) {
      if (this.prState !== "open" || this.prAuto === "on") break;
      await this.wait(w);
      await this.autoState(url);
    }
    if (this.prState === "merged") {
      this.out(`merged ${url}\n`);
      this.mergeOutcome = "merged";
      this.mergeReason = "the forge merged it at once: its checks had already passed";
    } else if (this.prAuto === "on") {
      this.out(`auto-merge on ${url}: it merges with a merge commit once ${base}'s required checks pass\n`);
      this.mergeOutcome = "auto-merge-on";
      this.mergeReason = `it merges with a merge commit once ${base}'s required checks pass`;
    } else if (this.prState === "locked") {
      this.out(`auto-merge on ${url}: GitLab is merging it now\n`);
      this.mergeOutcome = "auto-merge-on";
      this.mergeReason = "GitLab is merging it now";
    } else if (this.prState === "unknown") this.notOnAfter(url, "the forge did not confirm it", "failed");
    else this.notOn("the forge did not confirm it");
  }

  /**
   * GitLab: the merge request's own squash wins over the command's flags and over auto-merge, and a squash loses the
   * ancestry. Clears it; "" when it is not set or was cleared, else why it may still be.
   */
  private async unsquash(iid: string): Promise<string> {
    const view = await this.forge.glab(["mr", "view", iid, "--output", "json"]);
    if (view.code !== 0) return `could not read the merge request: ${errorLine(`${view.stdout}${view.stderr}`)}`;
    if (!view.stdout.replace(/[ \n]/g, "").includes('"squash":true')) return "";
    const put = await this.forge.glab(["api", "-X", "PUT", `projects/:id/merge_requests/${iid}`, "-F", "squash=false"]);
    return put.code === 0 ? "" : `could not set squash=false on the merge request: ${errorLine(`${put.stdout}${put.stderr}`)}`;
  }

  /** `_promote_auto_known <url> <tip>`: true when auto-merge may be switched on now. */
  private async autoKnown(url: string, tip: string): Promise<boolean> {
    if (this.prState === "merged") {
      this.out(`merged ${url}\n`);
      this.mergeOutcome = "merged";
      this.mergeReason = "the pull request is merged";
      return false;
    }
    if (this.prState === "locked") {
      this.out(`GitLab is merging ${url} now; nothing to switch on\n`);
      this.mergeOutcome = "auto-merge-already-on";
      this.mergeReason = "GitLab is merging it now";
      return false;
    }
    if (this.prState !== "open") {
      // Unread, and an earlier run may have switched auto-merge on.
      if (this.prState === "unknown") this.notOnAfter(url, "could not read the pull request", "failed");
      else this.notOn("could not read the pull request");
      return false;
    }
    if (this.prDraft === "true") {
      this.notOn("the pull request is a draft");
      return false;
    }
    if (this.prHead !== "" && this.prHead !== tip) {
      const why = `the pull request is at ${this.prHead}, not at the promoted ${tip}`;
      if (this.prAuto === "on") this.notOnAfter(url, why, await this.autoOff(url, why));
      else this.notOn(why);
      return false;
    }
    if (this.prAuto === "on") {
      const why = this.kind === "gitlab" ? await this.unsquash(glabIid(url)) : "";
      if (why !== "") {
        this.notOnAfter(url, why, await this.autoOff(url, why));
        return false;
      }
      this.out(`auto-merge on ${url} (already on)\n`);
      this.mergeOutcome = "auto-merge-already-on";
      this.mergeReason = "auto-merge was already on";
      return false;
    }
    return true;
  }

  /** `_promote_auto_github <url> <tip> <base>`. */
  private async autoGithub(url: string, tip: string, base: string): Promise<void> {
    await this.autoState(url);
    await this.afterPush(url);
    if (!(await this.autoKnown(url, tip))) return;
    const r = await this.forge.gh(["repo", "view", "--json", "autoMergeAllowed,mergeCommitAllowed", "--jq", '"\\(.autoMergeAllowed) \\(.mergeCommitAllowed)"'], true);
    const allowed = r.code === 0 ? chomp(r.stdout) : "";
    const [am = "", mc = ""] = words(allowed, 2);
    if (allowed === "") return this.notOn("could not read the repository's merge settings");
    if (am !== "true") return this.notOn("the repository does not allow auto-merge (Settings, General, Allow auto-merge)");
    if (mc !== "true") return this.notOn("the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
    const gated = await this.baseGatedGithub(base);
    if (gated === "no") return this.notOn(`${base} requires no status check, so auto-merge would merge at once and CI would gate nothing`);
    if (gated !== "yes") return this.notOn(`could not tell whether ${base} requires status checks`);
    const m = await this.forge.gh(["pr", "merge", url, "--auto", "--merge", "--match-head-commit", tip], true);
    if (m.code !== 0) return this.notOn(`the forge refused: ${errorLine(chomp(`${m.stdout}${m.stderr}`))}`);
    await this.autoSettled(url, base);
  }

  /** `_promote_auto_gitlab <url> <tip>`. */
  private async autoGitlab(url: string, tip: string): Promise<void> {
    await this.autoState(url);
    await this.afterPush(url);
    if (!(await this.autoKnown(url, tip))) return;
    const iid = glabIid(url);
    const p = await this.forge.glab(["api", "projects/:id"]);
    const settings = jsonObject(p.stdout);
    if (settings === undefined) return this.notOn("could not read the project's merge settings");
    const project = p.stdout.replace(/[ \n]/g, "");
    if (!project.includes('"only_allow_merge_if_pipeline_succeeds":true')) {
      return this.notOn("the project does not require a successful pipeline to merge, so auto-merge would merge at once");
    }
    // GitLab answers null until somebody sets it, and holds a skipped pipeline then too.
    const skipped = settings["allow_merge_on_skipped_pipeline"];
    if (skipped === true) return this.notOn("the project lets a skipped pipeline count as a success, so auto-merge could merge with nothing checked");
    if (skipped !== false && skipped !== null) return this.notOn("could not read whether the project lets a skipped pipeline count as a success");
    const mm = /.*"merge_method":"([^"]*)".*/.exec(project)?.[1] ?? "";
    const so = /.*"squash_option":"([^"]*)".*/.exec(project)?.[1] ?? "";
    if (!["merge:never", "merge:default_off"].includes(`${mm}:${so}`)) {
      return this.notOn("the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
    }
    const why = await this.unsquash(iid);
    if (why !== "") return this.notOn(why);
    const ask = ["mr", "merge", iid, "--auto-merge", "--sha", tip, "--yes"];
    let m = await this.forge.glab(ask);
    // Right after a merge request opens or is pushed to, GitLab may answer 405 once. Ask again only for what was judged.
    for (const w of RETRY_WAITS) {
      if (m.code === 0 || !/\b405\b/.test(`${m.stdout}${m.stderr}`)) break;
      await this.wait(w);
      await this.autoState(url);
      if (this.prState !== "open" || this.prAuto === "on" || this.prHead !== tip) break;
      m = await this.forge.glab(ask);
    }
    if (m.code !== 0) {
      // A call that failed may still have reached GitLab (a timeout, a 502): what the merge request reads now is what
      // happened, and auto-merge on at another head was not tested.
      await this.autoState(url);
      const refused = `the forge refused: ${errorLine(chomp(`${m.stdout}${m.stderr}`))}`;
      if (this.prState === "unknown") return this.notOnAfter(url, refused, "failed");
      if (this.prState === "open" && this.prAuto === "on" && this.prHead !== tip) {
        const moved = `the pull request is at ${this.prHead}, not at the promoted ${tip}`;
        return this.notOnAfter(url, moved, await this.autoOff(url, moved));
      }
      const took = this.prState === "merged" || this.prState === "locked" || this.prAuto === "on";
      if (!took) return this.notOn(refused);
    }
    await this.autoSettled(url, "the target branch");
  }

  /** `_promote_auto_off <url> <why>`: switch auto-merge off where the forge says it is on; a failure is a warning. */
  async autoOff(url: string, why: string): Promise<SwitchOff> {
    const kind = await this.kindOnce();
    await this.autoState(url);
    if (this.prState === "locked") return "locked";
    if (this.prState === "unknown") return "failed";
    if (this.prState !== "open" || this.prAuto !== "on") return "not-on";
    let r;
    if (kind === "github") r = await this.forge.gh(["pr", "merge", url, "--disable-auto"], true);
    else if (kind === "gitlab") r = await this.forge.glab(["api", "-X", "POST", `projects/:id/merge_requests/${glabIid(url)}/cancel_merge_when_pipeline_succeeds`]);
    else return "failed";
    if (r.code !== 0) {
      warn(this.err, `${WHO}: could not switch auto-merge off on ${url} (${why}): ${errorLine(chomp(`${r.stdout}${r.stderr}`))}; switch it off by hand`);
      return "failed";
    }
    this.out(`auto-merge switched off on ${url}: ${why}\n`);
    return "off";
  }

  /** `_promote_make_draft <url>`: a major release found on a promotion opened before becomes a draft. */
  private async makeDraft(url: string): Promise<void> {
    const kind = await this.kindOnce();
    await this.autoState(url);
    if (this.prState !== "open" || this.prDraft === "true") return;
    let r;
    if (kind === "github") r = await this.forge.gh(["pr", "ready", url, "--undo"], true);
    else if (kind === "gitlab") r = await this.forge.glab(["mr", "update", glabIid(url), "--draft"]);
    else return;
    if (r.code !== 0) {
      warn(this.err, `${WHO}: could not make ${url} a draft: ${errorLine(chomp(`${r.stdout}${r.stderr}`))}; a major release needs a human`);
      return;
    }
    this.out(`${WHO}: ${url} is now a draft: a major release needs a human\n`);
  }
}

/** What the arguments of `jig task promote` say. */
export interface PromoteArgs {
  readonly ids: string[];
  readonly commit: string;
  readonly title: string;
  readonly bodyFile: string;
  /** `bodyFile` made absolute against the working directory; "" for none. */
  readonly bodyPath: string;
  readonly all: boolean;
  /** "human" for `--by human`, else "". */
  readonly by: string;
  readonly rev: string;
  readonly revGiven: boolean;
  /** `--all` or several ids: the run of `promoteMany`, not of one task. */
  readonly many: boolean;
}

/**
 * The arguments of `jig task promote`, read and refused (usage) in the order `taskPromote` has always refused them: the ids
 * with repeats removed, `--all`, `--commit`, `--title`, `--body-file` (which must name a file: `bodyExists`, the disk's answer
 * by default), `--by human` and `--revision`. It touches nothing but `bodyExists`.
 */
export function promoteArgs(args0: readonly string[], asJson: boolean, cwd: string, bodyExists: (path: string) => boolean = isFile): PromoteArgs {
  const args = args0.filter((a) => a !== "--json");
  let commit = "";
  let title = "";
  let bodyFile = "";
  let all = false;
  let by = "";
  let rev = "";
  let revGiven = false;
  let ids: string[] = [];
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `${WHO}: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    switch (a) {
      case "--by": {
        const v = value();
        if (v !== "human") throw new JigError("usage", `${WHO}: --by takes human, not ${v}`);
        by = "human";
        break;
      }
      case "--revision":
        rev = value();
        revGiven = true;
        break;
      case "--commit":
        commit = value();
        break;
      case "--title":
        title = value();
        break;
      case "--body-file":
        bodyFile = value();
        break;
      case "--all":
        all = true;
        i++;
        break;
      default:
        if (a.startsWith("-")) throw new JigError("usage", `${WHO}: unknown argument: ${a}`);
        ids.push(a);
        i++;
    }
  }
  // The same id twice is one task, so the mode is chosen after duplicates go.
  if (ids.length > 1) ids = [...new Set(ids)];
  if (all) {
    if (ids.length !== 0) throw new JigError("usage", `${WHO}: --all names its tasks from the tested commit; give ids or --all, not both`);
    if (commit === "") throw new JigError("usage", `${WHO}: --all needs --commit <sha>, the staging commit that was tested`);
  }
  if (!all && ids.length < 1) throw new JigError("usage", (taskUsage("promote") as string).replace(/\n+$/, ""));
  const many = all || ids.length > 1;
  if (many && (title !== "" || bodyFile !== "")) throw new JigError("usage", `${WHO}: --title and --body-file are for one task; each of several pull requests gets its own`);
  const bodyPath = bodyFile === "" || paths.isAbsolute(bodyFile) ? bodyFile : paths.join(cwd, bodyFile);
  if (bodyFile !== "" && !bodyExists(bodyPath)) throw new JigError("usage", `${WHO}: --body-file: no such file: ${bodyFile}`);
  if (revGiven) {
    if (rev === "") throw new JigError("usage", `${WHO}: --revision is empty`);
    if (!validRevision(rev)) throw new JigError("usage", `${WHO}: --revision is not a revision: ${rev}`);
  }
  if ((asJson || by === "human") && (all || ids.length !== 1)) throw new JigError("usage", `${WHO}: a person's promotion and --json take exactly one task id`);
  if (by !== "human" && !asJson && revGiven) throw new JigError("usage", `${WHO}: --revision is for a person's promotion: add --by human`);
  return { ids, commit, title, bodyFile, bodyPath, all, by, rev, revGiven, many };
}

/** What a task's promotion starts from once its rights are settled. */
export interface PromoteRights {
  /** The task has a workspace here. */
  readonly haveWs: boolean;
  readonly branch: string;
  /** A CI runner with no workspace: the pipeline's own rights. */
  readonly runner: boolean;
  /** The clone's `agent.git` ("" on a runner or for a person's promotion, which do not read it). */
  readonly level: string;
}

/**
 * Steps 2 and 3 of a promotion: the task's branch and, where a workspace records one, its base; then the rights. A runner's
 * pipeline is the team's decision, a checkout's is its person's agent.git, and autopilot never promotes. Refused when the task
 * is cut from another base, runs on autopilot, or the level is below pr (a person's, exit 3 or `git-level` under `--json`).
 */
export async function promoteRights(run: PromoteRun, id: string, base: string): Promise<PromoteRights> {
  const { ctx } = run;
  const who = WHO;
  // 2. The task: its branch, and its base where a workspace records one.
  const haveWs = isFile(paths.join(workspaceDir(ctx, id), "state"));
  const branch = branchOf(ctx, id);
  if (haveWs) {
    const tbase = taskBase(ctx, id);
    if (tbase !== base) throw refuse("failed", `${who}: ${id} is cut from ${tbase}, not ${base}; the staging flow does not apply to it`);
  }

  // 3. Rights: a runner's pipeline is the team's decision; a checkout's is its person's agent.git. Autopilot never
  // promotes.
  if (haveWs && stateGet(ctx, id, "autopilot") === "on") {
    throw refuse("autopilot-running", `${who}: ${id} runs on autopilot, which never promotes; stop it, or let the person say prepare for prod`);
  }
  const runner = !haveWs && onCiRunner(ctx.env);
  let level = "";
  if (!runner && !run.byHuman) {
    level = cfg(ctx, ctx.keys, "agent.git", "none");
    if (!["none", "commit", "push", "pr", "merge"].includes(level)) throw refuse("failed", `${who}: invalid agent.git: ${level} (expected none|commit|push|pr|merge)`);
    if (level !== "pr" && level !== "merge") {
      throw needsPerson(run, "git-level", `${who}: agent.git is ${level} in this clone; opening the pull request into ${base} is the person's. Nothing was pushed.`);
    }
  }
  return { haveWs, branch, runner, level };
}

/** What `judgePromotion` answers: the task is in the base already, a conflict a person must resolve, or the tip to send. */
export type Judged =
  | { readonly kind: "in-base" }
  | { readonly kind: "conflict"; readonly said: string; readonly message: string }
  | {
      readonly kind: "ok";
      /** What the pull request will carry once pushed. */
      readonly tip: string;
      /** The local branch is ahead of origin's: the promotion pushes it. */
      readonly push: boolean;
      /** Origin's tip of the branch, "" when it has none. */
      readonly osha: string;
      /** The warnings said, one a line; they go into the pull request's body too. */
      readonly warnings: string;
      readonly epics: readonly CarriedEpic[];
    };

/**
 * Steps 7 to 10 of a promotion: judge the task's branch against the tested commit `csha` and the base `baseSha`. It answers
 * `in-base` (and says so), or the `conflict` with the base (its `said` line names an open promotion, its `message` is the
 * person's to read), or `ok` with the tip, whether it is to be pushed and the warnings (printed here). Every other verdict is
 * a refusal, thrown through `m.refuseUntested`, which first switches the open promotion's auto-merge off.
 */
export async function judgePromotion(
  run: PromoteRun,
  m: PromotionMerge,
  j: { id: string; branch: string; base: string; staging: string; haveWs: boolean; csha: string; baseSha: string },
): Promise<Judged> {
  const { ctx, forge, out } = run;
  const { id, branch, base, staging, haveWs, csha, baseSha } = j;
  const who = WHO;
  // 7. The tip: what the pull request will carry once pushed.
  const lsha = await commitOf(ctx, `refs/heads/${branch}`);
  const osha = await commitOf(ctx, `refs/remotes/origin/${branch}`);
  let tip: string;
  let push = false;
  if (lsha === "" && osha === "") throw refuse("not-found", `${who}: no branch ${branch} here or on origin`);
  else if (lsha === "" || lsha === osha) tip = osha;
  else if (osha === "") {
    tip = lsha;
    push = true;
  } else if (await ancestor(ctx, lsha, osha)) tip = osha;
  else if (await ancestor(ctx, osha, lsha)) {
    tip = lsha;
    push = true;
  } else {
    return m.refuseUntested("branch-diverged", `${who}: ${branch} here and on origin have diverged; nothing is forced. Bring them together and run again.`, branch, base);
  }
  if (await ancestor(ctx, tip, baseSha)) {
    out(`${who}: ${branch} is already in ${base}; nothing to promote\n`);
    return { kind: "in-base" };
  }

  // An epic reaches the base whole, with the task that finishes it; a task of one is told apart from git, then by the
  // forge, also where no workspace records its base.
  const open = await openEpics(ctx, baseSha);
  const epics = await epicsCarried(ctx, [tip], baseSha, undefined, open);
  const unfinished = epics.find((e) => e.how !== "finishes");
  if (unfinished !== undefined) {
    return m.refuseUntested(unfinished.how === "moved" ? "behind-staging" : "wrong-flow", `${who}: ${unfinishedText(branch, unfinished, base, staging)}`, branch, base);
  }
  const recorded = haveWs && stateGet(ctx, id, "base_branch") !== "";
  if (!recorded && epics.length === 0 && !run.noEpic.has(id) && open.some((e) => e.spec)) {
    const into = await epicByPullRequest(forge, branch);
    if (into === undefined) {
      throw refuse("forge-unavailable", `${who}: origin has an open epic, and the forge could not say whether ${branch} belongs to it. Nothing was pushed and no pull request opened; run again, or run it in the checkout the task was started in.`);
    }
    if (into !== "") return m.refuseUntested("wrong-flow", `${who}: ${branch} is a task of ${into}: its pull request goes there. It reaches ${base} with that epic's finishing task`, branch, base);
  }

  // 8. Against the tested commit: on it, nothing of its own after it, and no staging merged in.
  const walk = await stagingWalk(ctx, csha, [{ id, branch, base, tip }]);
  let state: string = walk.states.get(id) ?? "";
  const own = [...(walk.own.get(id) ?? [])];
  const sh = await short(ctx, csha);
  let bad = "";
  let carryWarn = "";
  for (const line of await stagingBranchProblems(ctx, branch, tip, base, staging, 0, "", epics.map((e) => e.tip))) {
    const [dkind = "", dval = "", dsha = ""] = readTabs(line, 3);
    if (dkind === "bad") bad += `\n  ${dval}`;
    else if (dkind === "dep") {
      const merged = (await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${dsha}^2`])).code === 0;
      carryWarn += `${id} carries ${dval} (${merged ? "merged at" : "cut from it at"} ${await short(ctx, dsha)}); it reaches ${base} with this task\n`;
    }
  }
  if (bad !== "") {
    return m.refuseUntested(
      "carries-staging",
      `${who}: ${branch} is not a clean task branch: it carries work that ${base} does not have and that is not its own:${bad}\nits pull request would take it to ${base}. Rebuild the branch from ${base} with its own commits only (a clean branch of another task may be merged in), ship it to ${staging} again, and run again after the test.`,
      branch,
      base,
    );
  }
  if (state === "") {
    return m.refuseUntested(
      "not-on-staging",
      `${who}: ${branch} is not in the tested commit ${sh} of ${staging}: none of its own commits is there.\nIt reaches ${base} only after it was tested on ${staging}: land it there (jig task ship) and run again after the test.`,
      branch,
      base,
    );
  }
  // On the task's first-parent line every commit but a merge of the base is its own work and must be in the tested
  // commit, a merge of a clean dependency included.
  const notinR = await gitOut(ctx, ["rev-list", tip, `^${baseSha}`, `^${csha}`]);
  const notin = nonEmpty(notinR.text);
  if (notin.length > 0) {
    for (const fpline of nonEmpty((await gitOut(ctx, ["rev-list", "--first-parent", "--parents", tip, `^${baseSha}`])).text)) {
      const parts = fpline.split(" ").filter((w) => w !== "");
      const fc = parts[0] as string;
      if (!notin.includes(fc)) continue;
      if (own.includes(fc)) continue;
      // Its work is on the tested commit by content (a squash or a rebase merge there).
      if (walk.covered.get(id)?.has(fc) === true) continue;
      if (parts.length > 2) {
        let fbase = true;
        for (const p of parts.slice(2)) if (!(await ancestor(ctx, p, baseSha))) fbase = false;
        if (fbase) continue;
      }
      own.push(fc);
      state = "behind";
    }
  }
  if (state === "behind") {
    let list = "";
    for (const s of own) {
      let note = "";
      if (push && (osha === "" || !(await ancestor(ctx, s, osha)))) note = " (not pushed)";
      list += `\n  ${chomp((await gitOut(ctx, ["log", "-1", "--format=%h %s", s])).text)}${note}`;
    }
    const openUrl = (await m.openUrl(branch, base)) ?? "";
    return m.refuseUntested(
      "behind-staging",
      `${who}: ${branch} has commit(s) of its own that the tested commit ${sh} does not have:${list}\nA fix made after the test must be tested before it reaches ${base}: ship it to ${staging} and run again after the test.` +
        (openUrl !== ""
          ? `\nThe open pull request ${openUrl} already carries them: it must not be merged before they are tested.\nClose it first: it comes from this same branch, so jig task ship refuses while it is open, and every push reaches it. Then ship the fix to ${staging}, and run jig task promote again after the test.`
          : ""),
      branch,
      base,
    );
  }

  // 9. A conflict with the base is resolved by whoever merges the base into the task branch.
  const conflicts = await mergeConflicts(ctx, baseSha, tip);
  if (conflicts === undefined) throw refuse("failed", `${who}: could not try the merge of ${branch} into ${base} here`);
  if (conflicts.length > 0) {
    const openUrl = (await m.openUrl(branch, base)) ?? "";
    return {
      kind: "conflict",
      said: openUrl !== "" ? `pr ${openUrl} (already open)\n` : "",
      message:
        `${who}: ${branch} conflicts with ${base} in:\n${conflicts.map((c) => `  ${c}`).join("\n")}\nNothing was pushed. Merge ${base} into the task branch and resolve it in the task's checkout\n(git switch ${branch} && git merge origin/${base}), commit, and run jig task promote ${id} again: it pushes the merge and opens the pull request.`,
    };
  }

  // 10. Dependencies on the staging branch but not in the base, where this checkout has a queue: a warning.
  let warnings = carryWarn;
  const rows: { id: string; branch: string; base: string; reason: string }[] = [];
  const place = queuePlace(readQueueLines(ctx), id);
  if (place !== undefined) {
    for (const d of place.deps) {
      if (!d.on.startsWith("task:")) continue;
      const depId = d.on.slice(5);
      if (!validTaskId(depId)) continue;
      rows.push({ id: depId, branch: branchOf(ctx, depId), base, reason: d.reason });
    }
  }
  if (rows.length > 0) {
    const states = (await stagingWalk(ctx, csha, rows.map((r) => ({ id: r.id, branch: r.branch, base: r.base })))).states;
    const deps: { r: (typeof rows)[number]; sha: string }[] = [];
    for (const r of rows) {
      if (!states.has(r.id)) continue;
      const dline = await baseRef(ctx, r.branch);
      if (dline === "") continue;
      if (!(await ancestor(ctx, dline, baseSha))) deps.push({ r, sha: await commitOf(ctx, dline) });
    }
    // As origin has each branch now: this run did not fetch them, and a fix pushed from elsewhere is work too.
    const live = deps.length === 0 ? undefined : await forge.gitOrigin(["ls-remote", "--heads", "origin"]);
    const tips = new Map((live?.stdout ?? "").split("\n").map((l) => readTabs(l, 2)).map(([sha = "", ref = ""]) => [ref, sha] as const));
    const asked = live === undefined || live.code !== 0 ? [] : deps.map((d) => ({ id: d.r.id, name: d.r.branch, sha: tips.get(`refs/heads/${d.r.branch}`) ?? d.sha }));
    // A dependency whose promotion the forge merged by a squash or a rebase needs no warning; one it cannot say keeps it.
    const merged = await mergedIntoBase(ctx, forge, base, baseSha, asked);
    for (const { r } of deps) {
      if (merged.urls.has(r.id)) continue;
      warnings += `${id} depends on ${r.id} (queue${r.reason !== "" ? `: ${r.reason}` : ""}), which is on ${staging} but not in ${base}; promote ${r.id} with this task or before it\n`;
    }
  }
  for (const w of nonEmpty(warnings)) out(`${who}: warning: ${w}\n`);

  return { kind: "ok", tip, push, osha, warnings, epics };
}

/** Who merges a promotion, and whether it opens as a draft: `git.promote_merge`'s value as read, the rights, and whether the version rise is a major one. */
export function mergePlan(o: { pm: string; runner: boolean; level: string; byHuman: boolean; major: boolean }): { pm: "human" | "auto"; may: boolean; draft: boolean } {
  const pm = o.pm === "auto" ? "auto" : "human";
  // A runner's pipeline, a clone at agent.git merge and a person's own promotion may switch auto-merge on.
  const may = o.runner || o.level === "merge" || o.byHuman;
  return { pm, may, draft: pm === "auto" && may && o.major };
}

/** What `sendPromotion` needs of what came before. */
export interface PromoteSend {
  readonly id: string;
  readonly branch: string;
  readonly base: string;
  readonly staging: string;
  readonly haveWs: boolean;
  readonly runner: boolean;
  readonly level: string;
  readonly baseSha: string;
  /** The tested commit, short. */
  readonly sh: string;
  readonly tip: string;
  readonly push: boolean;
  readonly osha: string;
  readonly warnings: string;
  readonly epics: readonly CarriedEpic[];
  /** `--title`; "" for the staging pull request's title, or the branch's last commit's. */
  readonly title: string;
  /** `--body-file` made absolute; "" for the generated body. */
  readonly bodyFile: string;
}

/** What `sendPromotion` opened, and how the merge of it is to be decided. */
export interface Sent {
  readonly url: string;
  readonly alreadyOpen: boolean;
  readonly pm: "human" | "auto";
  readonly may: boolean;
  readonly draft: boolean;
  readonly release: { file: string; old: string; now: string } | undefined;
}

/**
 * Steps 11 and 12 of a promotion: name a version raise, decide who merges, then send. A forge that is not there is a person's
 * (exit 3, or `forge-unavailable` under `--json`) before the clone's revision is claimed and before anything is pushed; then
 * the revision is claimed, the task branch pushed where the judge said so (`m.pushed`, `m.priorHead`), the pull request opened
 * into the base (or found open), the board told and `promote_url` written where a workspace is. The merge itself is `m.merge`.
 */
export async function sendPromotion(run: PromoteRun, m: PromotionMerge, s: PromoteSend): Promise<Sent> {
  const { ctx, forge, out } = run;
  const { id, branch, base, staging, haveWs, runner, level, baseSha, sh, tip, push, osha, warnings, epics, bodyFile } = s;
  const title0 = s.title;
  const who = WHO;
  // 11. A raised version makes the promotion a release; its merge is a person's.
  const raise = await releaseRaise(ctx, base, tip);
  let releaseLine = "";
  if (raise !== undefined) {
    out(`${who}: this promotion raises the version in ${raise.file}: ${raise.old} -> ${raise.now}; it is a release, and its merge is a person's\n`);
    releaseLine = `Release: this promotion raises the version in ${raise.file}: ${raise.old} -> ${raise.now}`;
    // `jig spec ship` refuses a release epic whose notes the base has outrun; here the base moves with every promotion,
    // and the person who merges the release is told instead.
    const gap = epics.length === 0 ? "" : chomp(await notesGap(ctx, baseSha, tip));
    if (gap !== "") {
      out(`${who}: warning: the release notes do not describe all of ${base}: ${gap}\n`);
      releaseLine += `\n\nThe release notes do not describe all of ${base}: ${gap}`;
    }
  }

  // Who merges (git.promote_merge), decided before the pull request opens.
  const { pm, may, draft } = mergePlan({ pm: cfg(ctx, ctx.keys, "git.promote_merge", "human"), runner, level, byHuman: run.byHuman, major: raise?.level === "major" });
  if (draft) {
    out(`${who}: a major release needs a human; the pull request is a draft\n`);
  }

  // 12. Send: the base merges already made on the task branch, then the pull request into the base branch.
  forge.shipSends = "no commit: a promotion commits nothing; it pushes only merges of the base already on the branch";
  if ((await m.kindOnce()) === "none") {
    if (push) {
      throw needsPerson(run, "forge-unavailable", `${who}: no forge available; push ${branch} to the remote first, then open the pull request from ${branch} into ${base} by hand. Nothing was pushed.`);
    }
    throw needsPerson(run, "forge-unavailable", `${who}: no forge available; open the pull request from ${branch} into ${base} by hand. Nothing was pushed.`);
  }
  if (run.expected !== "") claimOrRefuse(ctx, who, Number(run.expected));
  if (push) {
    await forge.shipPush(who, branch, out);
    m.pushed = true;
    m.priorHead = osha;
  }
  let stagingUrl = "";
  let stagingTitle = "";
  const srows = (await m.prRows(branch, staging, "all")) ?? [];
  if (srows.length > 0) {
    const line = srows[0] as string;
    const tab = line.indexOf("\t");
    stagingUrl = tab < 0 ? line : line.slice(0, tab);
    stagingTitle = tab < 0 ? "" : line.slice(tab + 1);
  }
  let title = title0;
  if (title === "") {
    title = stagingTitle;
    if (title === "") title = chomp((await gitOut(ctx, ["log", "-1", "--no-merges", "--format=%s", tip, `^${baseSha}`])).text);
    if (title === "") title = `Promote ${branch} to ${base}`;
  }
  const parts: (string | Buffer)[] = [];
  if (draft) parts.push("Needs a human: major release?\n\n");
  if (bodyFile !== "") parts.push(readBytes(bodyFile) ?? Buffer.alloc(0));
  else {
    parts.push(`Promotes ${branch} to ${base}, tested on ${staging} at ${sh}.\n`);
    if (stagingUrl.startsWith("https://")) parts.push(`Staging pull request: ${stagingUrl}\n`);
  }
  if (warnings !== "") parts.push(`\nDepends on\n\n${nonEmpty(warnings).map((w) => `- ${w}\n`).join("")}`);
  if (releaseLine !== "" && bodyFile === "") parts.push(`\n${releaseLine}\n`);
  // The decisions of a finished epic's spec that differ from the request, a given body included.
  let named = 0;
  for (const e of epics.filter((x) => x.how === "finishes")) {
    const spec = specOfEpic(e.name);
    const marked = await removedDiffering(ctx, spec, tip);
    if (marked === undefined) {
      warn(run.err, `${who}: cannot find the removed .ai/specs/${spec}/ in git history, so the decisions that differ from the request are not named; add them to the pull request by hand`);
      continue;
    }
    const tail = differsTail(marked, Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf8") : p))).toString("utf8"));
    if (tail !== "") parts.push(tail);
    named += differsNamed(tail);
  }
  if (named > 0) out(`${who}: decisions that differ from the request named: ${named}\n`);
  const dir = bashTempDir(ctx.env);
  const body = makeTempFile(dir, "jig-promote-body");
  if (body === undefined) throw die(`${who}: cannot make a temporary file in ${dir}`);
  let said = "";
  let url: string;
  try {
    putFile(body, Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf8") : p))), `${body}.tmp`);
    url = await forge.shipPr(who, branch, base, title, body, (l) => {
      said += l;
    }, { draft, match: true });
  } finally {
    removeQuiet(body);
    out(said);
  }
  // No forge at all was refused above; this is a forge that answered without an https address.
  if (!url.startsWith("https://")) throw needsPerson(run, "forge-unavailable", `${who}: no forge available; open the pull request from ${branch} into ${base} by hand`);
  const alreadyOpen = said.includes("(already open)");
  // A pull request already open keeps its text.
  if (alreadyOpen && named > 0) out(differsCheck(who));
  // Open now, whether just opened or already so; an auto-merge only arms the forge to merge it later.
  await forgeCacheNote(ctx, { state: "open", head: branch, base, url, commit: tip });
  if (haveWs) await rewriteState(ctx, id, WHO, "promote_url", url, run.err);
  return { url, alreadyOpen, pm, may, draft, release: raise === undefined ? undefined : { file: raise.file, old: raise.old, now: raise.now } };
}

/** One task's promotion: what `_promote_one` leaves in its globals, for `--json`. */
class Promotion {
  url = "";
  alreadyOpen = false;
  tested = "";
  inBase = false;
  /** The forge's side: the merge, and what the run learned of its own push. */
  readonly m: PromotionMerge;

  private readonly run: PromoteRun;
  private readonly ctx: JigCtx;
  private readonly forge: Forge;
  private readonly out: Out;

  constructor(run: PromoteRun) {
    this.run = run;
    this.ctx = run.ctx;
    this.forge = run.forge;
    this.out = run.out;
    this.m = new PromotionMerge(run.forge, run.out, run.err);
  }

  /** `_promote_one <id> <commit> <title> <body-file>`: 0 (open, or in the base already) or 3 (a person is needed). */
  async one(id: string, commitArg: string, title0: string, bodyFile: string): Promise<number> {
    try {
      await this.steps(id, commitArg, title0, bodyFile);
      return 0;
    } catch (e) {
      if (e instanceof NeedsPerson) return 3;
      throw e;
    }
  }

  private async steps(id: string, commitArg: string, title0: string, bodyFile: string): Promise<void> {
    const { ctx, forge, out, run, m } = this;
    const who = WHO;
    if (!validTaskId(id)) throw refuse("usage", `invalid task id: ${id}`);

    // 1. The flow.
    const { flow, base, staging } = await promoteFlow(ctx);

    // 2 and 3. The task and its rights.
    const { haveWs, branch, runner, level } = await promoteRights(run, id, base);

    // 4. History deep enough to tell what a commit contains.
    await fullHistory(ctx);

    // 5. Fresh refs, refused when one cannot be had, and the flow the base branch names.
    await promoteFetch(run, [base, staging]);
    const gone = await fetchTaskBranch(run, branch);
    const noEpics = await fetchEpics(forge);
    if (noEpics !== "") {
      throw refuse("failed", `${who}: could not fetch the epic branches from origin, so whether ${id} belongs to one cannot be told. Nothing was pushed and no pull request opened; fix the fetch and run again.\n${noEpics}`);
    }
    await flowAgrees(ctx, base, flow, staging, who, false);

    // 6. The tested commit.
    const { csha, baseSha } = await testedCommit(ctx, commitArg, base, staging);
    this.tested = csha;
    if (gone !== undefined) {
      if (!(await goneIsInBase(run, { id, branch, base, staging, baseSha }))) throw gone;
      out(`${who}: ${branch} is already in ${base}; nothing to promote\n`);
      this.inBase = true;
      return;
    }
    const sh = await short(ctx, csha);
    out(`${who}: tested commit ${sh} of ${staging}\n`);

    // 7 to 10. The task's branch against it.
    const j = await judgePromotion(run, m, { id, branch, base, staging, haveWs, csha, baseSha });
    if (j.kind === "in-base") {
      this.inBase = true;
      return;
    }
    if (j.kind === "conflict") {
      if (j.said !== "") out(j.said);
      throw needsPerson(run, "base-conflict", j.message);
    }

    // 11 and 12. Send.
    const sent = await sendPromotion(run, m, { id, branch, base, staging, haveWs, runner, level, baseSha, sh, tip: j.tip, push: j.push, osha: j.osha, warnings: j.warnings, epics: j.epics, title: title0, bodyFile });
    this.url = sent.url;
    this.alreadyOpen = sent.alreadyOpen;

    // 13. The merge, by git.promote_merge.
    await m.merge(sent.url, j.tip, base, sent.pm, sent.may, level, sent.draft, sent.release);
  }
}


/** A task branch of origin under `--all`: its task, its name and its tip. */
interface Head {
  readonly id: string;
  readonly name: string;
  readonly sha: string;
}

/**
 * `_promote_branch_ids`: the ids of `--all` — every branch on origin git.branch_template names a task branch, whose tip
 * the tested commit contains and the base does not, in origin's order. Where a squash or a rebase merge made new commits,
 * "in the tested commit" is told by content, which at worst takes a task too many, and "in the base" by the forge's merged
 * pull requests alone: content is wrong in the other direction there and would leave work behind. A task an epic holds is
 * left to the epic.
 */
export async function branchIds(run: PromoteRun, base: string, staging: string, csha: string, baseSha: string): Promise<string[]> {
  const { ctx } = run;
  const t = branchTemplate(ctx);
  if (t.pre === "") {
    throw refuse("usage", `${WHO}: --all cannot tell a task branch by git.branch_template ${t.raw}, which has nothing before {id}; name the tasks instead`);
  }
  const r = await run.forge.gitOrigin(["ls-remote", "--heads", "origin"]);
  const heads = chomp(`${r.stdout}${r.stderr}`);
  if (r.code !== 0) throw refuse("failed", `${WHO}: could not list the branches on origin, so --all cannot tell which tasks the tested commit holds.\n${heads}`);
  const cand: Head[] = [];
  const here = async (sha: string): Promise<boolean> => (await git(ctx, ctx.root, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
  const absent: Head[] = [];
  for (const line of heads.split("\n")) {
    const [sha = "", ref = ""] = readTabs(line, 2);
    if (!ref.startsWith("refs/heads/")) continue;
    const name = ref.slice(11);
    if (!(name.length >= t.pre.length + t.suf.length && name.startsWith(t.pre) && name.endsWith(t.suf))) continue;
    let id = name.slice(t.pre.length);
    if (t.suf !== "" && id.endsWith(t.suf)) id = id.slice(0, id.length - t.suf.length);
    if (id === "" || !validTaskId(id)) continue;
    const head: Head = { id, name, sha };
    cand.push(head);
    if (!(await here(sha))) absent.push(head);
  }
  // A tip this clone does not have may still be work the tested commit has, squashed there.
  if (absent.length > 0) {
    const f = await run.forge.gitOrigin(["fetch", "--quiet", "origin", ...absent.map((c) => `+refs/heads/${c.name}:refs/remotes/origin/${c.name}`)], { LC_ALL: "C" });
    const still: string[] = [];
    for (const c of absent) {
      if (await here(c.sha)) continue;
      still.push(c.id);
      cand.splice(cand.indexOf(c), 1);
    }
    if (still.length > 0) run.out(`${WHO}: not judged, their branches could not be fetched: ${still.join(", ")}${f.code === 0 ? "" : ` (${firstLine(chomp(`${f.stderr}${f.stdout}`))})`}\n`);
  }
  const left: Head[] = [];
  for (const c of cand) if (!(await ancestor(ctx, c.sha, baseSha))) left.push(c);
  const outside: Head[] = [];
  for (const c of left) if (!(await ancestor(ctx, c.sha, csha))) outside.push(c);
  const walk = await stagingWalk(ctx, csha, outside.map((c) => ({ id: c.id, branch: c.name, base, tip: c.sha })));
  const ids: Head[] = [];
  for (const c of left) {
    if (outside.includes(c)) {
      const covered = walk.covered.get(c.id) ?? new Set<string>();
      const n = await gitOut(ctx, ["rev-list", "--count", c.sha, `^${baseSha}`]);
      const own = n.ok ? Number(chomp(n.text)) : 0;
      const untested = (await untestedCount(ctx, c.sha, baseSha, csha, covered)) ?? own;
      if (untested > 0) {
        const rc = await gitOut(ctx, ["rev-list", c.sha, `^${baseSha}`, `^${csha}`]);
        const raw = rc.ok ? nonEmpty(rc.text).filter((x) => !covered.has(x)).length : own;
        if (raw < own) run.out(`${WHO}: skipped ${c.id}: it has commits the tested commit ${await short(ctx, csha)} does not have; promote it after they are tested\n`);
        continue;
      }
    }
    ids.push(c);
  }
  const merged = await mergedIntoBase(ctx, run.forge, base, baseSha, ids);
  for (const u of merged.unanswered) run.out(`${WHO}: ${u}\n`);
  for (const [id, url] of merged.urls) run.out(`${WHO}: skipped ${id}: ${url} brought it to ${base}\n`);
  return (await leaveToEpics(run, base, baseSha, staging, ids.filter((c) => !merged.urls.has(c.id)))).map((c) => c.id);
}

/**
 * A task an epic brings to the base is promoted with the epic, not on its own: `--all` leaves out the tasks whose work is in
 * an epic branch of origin, those the forge has a pull request of into one, and those whose workspace here records another
 * base than the project's. The task that finishes an epic is the one that brings it. Said, not refused.
 */
async function leaveToEpics(run: PromoteRun, base: string, baseSha: string, staging: string, taken: readonly Head[]): Promise<Head[]> {
  const { ctx } = run;
  const why = new Map<string, string>();
  const heldBy = (e: string): string => `it carries work of ${e}, which reaches ${base} with that branch`;
  // The tasks whose workspace here records their base.
  const here = new Set<string>();
  for (const c of taken) {
    if (!isFile(paths.join(workspaceDir(ctx, c.id), "state"))) continue;
    if (stateGet(ctx, c.id, "base_branch") !== "") here.add(c.id);
    const tbase = taskBase(ctx, c.id);
    if (tbase !== base) why.set(c.id, heldBy(tbase));
  }
  const finishing = new Set<string>();
  if (taken.length > 0) {
    const failed = await fetchEpics(run.forge);
    if (failed !== "") {
      throw refuse(
        "failed",
        `${WHO}: could not fetch the epic branches from origin, so --all cannot tell which tasks they hold. Nothing was pushed and no pull request opened; fix the fetch and run again.\n${failed}`,
      );
    }
    const open = await openEpics(ctx, baseSha);
    if (open.length > 0) {
      for (const c of taken) {
        if (why.has(c.id)) continue;
        const carried = await epicsCarried(ctx, [c.sha], baseSha, undefined, open);
        const bad = carried.find((e) => e.how !== "finishes");
        if (bad?.how === "moved") why.set(c.id, unfinishedText(c.name, bad, base, staging));
        else if (bad !== undefined) why.set(c.id, heldBy(bad.name));
        else if (carried.length > 0) finishing.add(c.id);
      }
    }
    if (open.some((e) => e.spec)) {
      for (const c of taken) {
        if (why.has(c.id) || finishing.has(c.id) || here.has(c.id)) continue;
        // No answer leaves the task in: its own promotion asks again, and refuses by name.
        const into = await epicByPullRequest(run.forge, c.name);
        if (into === "") run.noEpic.add(c.id);
        else if (into !== undefined) why.set(c.id, `its pull request goes into ${into}, which reaches ${base} with its finishing task`);
      }
    }
    for (const e of open) {
      const rows = taken.filter((c) => !why.has(c.id) && !finishing.has(c.id)).map((c) => ({ id: c.id, branch: c.name, base, tip: c.sha }));
      const walk = await stagingWalk(ctx, e.tip, rows, false, true);
      // Commits of the epic's on the branch, or the whole of its work by content: one equal change alone says nothing.
      for (const r of rows) if (walk.merged.has(r.id) || walk.covered.get(r.id)?.has(r.tip) === true) why.set(r.id, `${heldBy(e.name)}; name the task to promote it alone${e.spec ? "" : `, if ${base} does not have it already`}`);
    }
  }
  const left: Head[] = [];
  for (const c of taken) {
    const w = why.get(c.id);
    if (w === undefined) left.push(c);
    else run.out(`${WHO}: skipped ${c.id}: ${w}\n`);
  }
  return left;
}

/**
 * The loop of `_promote_many`: each id promoted on its own by `one` (0 promoted, 3 needs a person, else refused; a `JigError`
 * is a refusal said as `jig: error:`), the tally, and the exit status: 1 over 3 over 0. `--all` with no id left says so
 * (`o.sh`, the tested commit short; `o.base`, `o.staging`) and exits 0.
 */
export async function promoteEach(
  run: Pick<PromoteRun, "out" | "err">,
  ids: readonly string[],
  o: { all: boolean; sh: string; base: string; staging: string },
  one: (id: string) => Promise<number>,
): Promise<number> {
  if (o.all && ids.length === 0) {
    run.out(`${WHO}: no task branch on origin is in the tested commit ${o.sh} of ${o.staging} and not yet in ${o.base}; nothing to promote\n`);
    return 0;
  }
  let promoted = 0;
  let refused = 0;
  let person = 0;
  for (const id of ids) {
    if (id === "") continue;
    run.out(`${WHO}: promoting ${id}\n`);
    let rc: number;
    try {
      rc = await one(id);
    } catch (e) {
      if (!(e instanceof JigError)) throw e;
      run.err(`jig: error: ${e.message}\n`);
      rc = 1;
    }
    if (rc === 0) {
      promoted++;
      run.out(`${WHO}: ${id}: promoted\n`);
    } else if (rc === 3) {
      person++;
      run.out(`${WHO}: ${id}: needs a person\n`);
    } else {
      refused++;
      run.out(`${WHO}: ${id}: refused\n`);
    }
  }
  run.out(`${WHO}: ${promoted} promoted, ${refused} refused, ${person} need a person (tested commit ${o.sh} of ${o.staging})\n`);
  if (refused > 0) return 1;
  if (person > 0) return 3;
  return 0;
}

/** `_promote_many <commit> <all> <id>...`: several tasks against one tested commit, each on its own. */
async function promoteMany(run: PromoteRun, commit: string, all: boolean, ids0: readonly string[]): Promise<number> {
  const { ctx } = run;
  const { base, staging } = await promoteFlow(ctx);
  await fullHistory(ctx);
  await promoteFetch(run, [base, staging]);
  const { csha, baseSha } = await testedCommit(ctx, commit, base, staging);
  const sh = await short(ctx, csha);
  const ids = all ? await branchIds(run, base, staging, csha, baseSha) : [...new Set(ids0)];
  return promoteEach(run, ids, { all, sh, base, staging }, (id) => new Promotion({ ...run, forge: new Forge(ctx, { at: undefined }, run.err) }).one(id, csha, "", ""));
}

/**
 * What `jig task promote --json` puts in the envelope's data: the task's own JSON (`task`, "null" for none) and what the
 * promotion did.
 */
export function promoteData(task: string, p: { url: string; alreadyOpen: boolean; pushed: boolean; tested: string; inBase: boolean; mergeOutcome: string; mergeReason: string }): string {
  const merge = p.mergeOutcome !== "" ? `{"outcome":${jsonQuote(p.mergeOutcome)},"reason":${jsonStrOrNull(p.mergeReason)}}` : "null";
  const promote = `{"pull_request":${jsonStrOrNull(p.url)},"already_open":${p.alreadyOpen},"pushed":${p.pushed},"tested_commit":${jsonStrOrNull(p.tested)},"in_base":${p.inBase},"merge":${merge}}`;
  return `{"task":${task},"promote":${promote}}\n`;
}

/** What `jig task promote` answers: its exit status, and under `--json` the envelope's data. */
export interface PromoteAnswer {
  readonly rc: number;
  readonly data: string;
}

/**
 * `jig task promote <id> [--commit <sha>] [--title <t>] [--body-file <file>]`, a person's `--by human [--revision <n>]
 * [--json]`, several ids or `--commit <sha> --all` (`_task_promote_body`). One task exits 0 when the pull request is open
 * or the task is in the base already, 3 when a person is needed; several exit 1 when any was refused, else 3 when any
 * needs a person. Under `--json` the lines a person reads go to `err`.
 */
export async function taskPromote(ctx: JigCtx, args0: readonly string[], asJson: boolean, cwd: string, out: Out, err: Say): Promise<PromoteAnswer> {
  const { ids, commit, title, bodyPath, all, by, rev, revGiven, many } = promoteArgs(args0, asJson, cwd);
  // A person's promotion asks the actions table's own guard first.
  const first = ids[0] ?? "";
  if (by === "human" && validTaskId(first) && isFile(paths.join(workspaceDir(ctx, first), "state"))) {
    const refusal = await promoteCommandRefusal(ctx, first);
    if (refusal !== "") {
      if (refusal.includes("is not on the staging flow") || refusal.includes("is cut from ")) throw new JigError("wrong-flow", refusal);
      if (refusal.includes("runs on autopilot")) throw new JigError("autopilot-running", refusal);
      throw die(refusal);
    }
  }
  let expected = "";
  if (asJson) expected = revGiven ? rev : String(revisionRead(ctx.root));
  else if (revGiven) expected = rev;
  const forge = new Forge(ctx, { at: undefined }, err);
  const run: PromoteRun = { ctx, forge, out: asJson ? err : out, err, byHuman: by === "human", json: asJson, expected, noEpic: new Set() };
  if (many) return { rc: await promoteMany(run, commit, all, ids), data: "" };
  const p = new Promotion(run);
  const rc = await p.one(first, commit, title, bodyPath);
  if (rc !== 0 || !asJson) return { rc, data: "" };
  const task = isFile(paths.join(workspaceDir(ctx, first), "state")) ? await taskJsonOne(ctx, first) : "null";
  return { rc: 0, data: promoteData(task, { url: p.url, alreadyOpen: p.alreadyOpen, pushed: p.m.pushed, tested: p.tested, inBase: p.inBase, mergeOutcome: p.m.mergeOutcome, mergeReason: p.m.mergeReason }) };
}
