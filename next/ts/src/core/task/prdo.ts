// A person's actions on a task's pull request (scripts/lib/prdo.sh;
// adr-20261114-a-persons-pull-request-action-does-not-read-agent-git): `jig task request-review`, which asks the forge
// for reviewers, and `jig task merge-pr`, the direct flow's counterpart of `jig task land`, which merges the pull request
// into its base and closes the task when its knowledge decision is recorded. Without `--by human` it leaves to a person what
// `jig task ship` would: a release's merge, by the same rule (core/task/release.ts), and an epic's final pull request.
// `jig task pr-status` is core/prdo/status.ts.
//
// A write claims the clone's revision after every local and forge check and before the first thing it sends, so a
// `stale-revision` means nothing was sent. `--by human` marks a person's action: the git level, which limits the agent,
// is not read. The lines a person reads go to `say`: stdout, or stderr under `--json`.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { asFailureCode, die, JigError } from "../errors.ts";
import { git, waitSeconds } from "../exec.ts";
import { jsonQuote } from "../json.ts";
import { glabHold, MERGE_WAIT } from "../forge/forge.ts";
import type { Forge, MergeWait } from "../forge/forge.ts";
import { ForgeUnasked, prUsernames, Reviewers } from "../pr/reviewers.ts";
import { ForgeFailed, glabMr, PrdoForge, prdoRun } from "../prdo/read.ts";
import { cacheEntryUrl, forgeCacheNote, readForgeCache } from "../staging/forgecache.ts";
import type { CacheEntry } from "../staging/forgecache.ts";
import { stagingInUse } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { revisionClaim, revisionDir, revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { mergePrCommandRefusal, prdoRefusalCode, requestReviewCommandRefusal } from "./actions.ts";
import { EPIC_FINAL_WORDS, epicFinal, epicsUnfetched, isAdopted } from "./adopted.ts";
import { isOrWasBase, mergeIsHumans, promotionWords } from "./basebranch.ts";
import { closeBuild, closeDone, closeRefusalCached } from "./close.ts";
import { taskBase } from "./current.ts";
import { taskJsonOne } from "./json.ts";
import { listWords } from "./land.ts";
import type { Listing } from "./listing.ts";
import { stagingRead } from "./listing.ts";
import { stateGet } from "./read.ts";
import { notesRefusal, releaseFork, releaseHold, releaseRaise } from "./release.ts";
import type { Raise } from "./release.ts";
import { shipGit } from "./route.ts";
import { nobodyAnswers } from "./set.ts";
import { taskUsage } from "./usage.ts";
import { guard, info, landState, validRevision } from "./write.ts";
import type { Say } from "./write.ts";

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** The usage line of <sub>, without its newline. */
function usage(sub: string): string {
  return chomp(taskUsage(sub) as string);
}

/** `_prdo_revision_valid <who> <revision>`. */
function revisionValid(who: string, rev: string): void {
  if (rev === "") throw new JigError("usage", `${who}: --revision is empty`);
  if (!validRevision(rev)) throw new JigError("usage", `${who}: --revision is not a revision: ${rev}`);
}

/** `_prdo_claim <who> <expected>`: claim the revision the action was asked against, right before the forge is written. */
function claim(ctx: JigCtx, who: string, expected: string): void {
  const c = revisionClaim(ctx.root, ctx.clock, Number(expected));
  if (c === "stale") throw new JigError("stale-revision", `${who}: the clone changed since revision ${expected}; read again and retry`);
  if (c === "unwritable") throw die(`${who}: cannot claim the clone revision in ${revisionDir(ctx.root)}`);
}

/**
 * `_prdo_git_level <who> <id> <by> <scope> <levels...>`: without `--by human`, the agent's git level must be one of
 * <levels>. <scope> `task`: the level of the task's own ship; `base`: a pull request into the base branch (agent.git).
 */
async function gitLevel(ctx: JigCtx, who: string, id: string, human: boolean, scope: "task" | "base", levels: readonly string[]): Promise<void> {
  if (human) return;
  const g = await shipGit(ctx, id, scope);
  if (!g.ok) throw new JigError("git-level", `${who}: invalid ${g.key}: ${g.level} (expected none|commit|push|pr|merge)`);
  if (levels.includes(g.level)) return;
  throw new JigError("git-level", `${who}: this needs ${g.key}: ${levels.join(" or ")} (git level ${g.level} (${g.key})); the person does it, not the agent`);
}

/** The options both commands take, read after the task id: `--by human` and `--revision <n>`, and `--reviewer` where asked. */
interface Parsed {
  readonly id: string;
  readonly human: boolean;
  readonly expected: string;
  readonly reviewers: readonly string[];
}

function parse(ctx: JigCtx, sub: "request-review" | "merge-pr", args: readonly string[]): Parsed {
  const who = `task ${sub}`;
  if (args.length < 1) throw new JigError("usage", usage(sub));
  const id = args[0] as string;
  let human = false;
  let rev = "";
  let revGiven = false;
  const reviewers: string[] = [];
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `${who}: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    if (a === "--reviewer" && sub === "request-review") reviewers.push(value());
    else if (a === "--by") {
      const v = value();
      if (v !== "human") throw new JigError("usage", `${who}: --by takes human, not ${v}`);
      human = true;
    } else if (a === "--revision") {
      rev = value();
      revGiven = true;
    } else throw new JigError("usage", `${who}: unknown argument: ${a} (${usage(sub)})`);
  }
  if (sub === "request-review" && reviewers.length === 0) throw new JigError("usage", `${who}: --reviewer is required: ${usage(sub)}`);
  if (revGiven) revisionValid(who, rev);
  const expected = rev !== "" ? rev : String(revisionRead(ctx.root));
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  if (!hasState(ctx, id)) throw new JigError("not-found", `${who}: unknown task: ${id}`);
  return { id, human, expected, reviewers };
}

/** Who a request reached: `asked` wait to be answered; `already` were reviewers of the GitLab merge request before it. */
export interface ReviewAsked {
  readonly asked: readonly string[];
  readonly already: readonly string[];
}

/**
 * Ask the people <logins> (resolved) to review the open pull request <url>, and note it in the forge cache: what `jig task
 * request-review` and a ship of a pull request already open both do. The forge adds, never replaces. On GitHub this asks
 * somebody who already reviewed again (`gh pr edit --help`: "Add or re-request reviewers"), and the pull request waits for
 * them whatever they answered before. On GitLab `mr update` sets the list of reviewers, so for one already on it nothing
 * changes: they are `already`, and nothing is claimed of them. <was> is the cache's line of the pull request before this
 * command. Refuses (`JigError`) when the forge does.
 */
export async function askReviewers(
  ctx: JigCtx,
  who: string,
  forge: Forge,
  o: { url: string; logins: readonly string[]; was: CacheEntry; head: string; into: string },
): Promise<ReviewAsked> {
  const { url, logins, was } = o;
  let already: string[] = [];
  try {
    if ((await forge.forgeKind()) === "github") await prdoRun(() => forge.gh(["pr", "edit", url, "--add-reviewer", logins.join(",")], true));
    else {
      const iid = glabMr(url);
      if (iid === "") throw new JigError("forge-unavailable", `${who}: no merge request number in ${url}`);
      const view = await prdoRun(() => forge.glab(["mr", "view", iid, "--output", "json"]));
      const on = prUsernames(view.replace(/[ \n]/g, ""), "reviewers");
      already = logins.filter((l) => on.includes(l));
      // `+` adds to the list; without it glab replaces it.
      await prdoRun(() => forge.glab(["mr", "update", iid, ...logins.flatMap((r) => ["--reviewer", `+${r}`])]));
    }
  } catch (e) {
    if (!(e instanceof ForgeFailed)) throw e;
    throw new JigError("forge-refused", `${who}: the forge refused: ${e.message}`);
  }
  const asked = logins.filter((l) => !already.includes(l));
  if (asked.length > 0) {
    // The board hears of the request at once; the checks and mergeability of the line are kept as they were.
    // Reviewers already waited for stay waited for, and changes requested stay the review: the forge adds, never replaces.
    const waitingFor = [...new Set([...(was.review === "waiting" ? was.waiting.split(",").filter((w) => w !== "") : []), ...asked])].join(",");
    const review = was.review === "changes" ? { review: "changes" } : { review: "waiting", waiting: waitingFor };
    await forgeCacheNote(ctx, { state: "open", url, ...review, ...(o.into !== "" ? { head: o.head, base: o.into } : {}) });
  }
  return { asked, already };
}

/** What a person does about reviewers GitLab may not have asked again; "" for none. */
export function askedBefore(who: string, url: string, already: readonly string[]): string {
  if (already.length === 0) return "";
  return `${who}: already on the merge request as reviewers: ${already.join(", ")}; GitLab does not ask them again. Ask on ${url}: "Re-request a review" beside the name, or the comment /request_review ${already.map((l) => `@${l}`).join(" ")}\n`;
}

/**
 * `jig task request-review <id> --reviewer <login|name>... [--by human] [--revision <n>] [--json]`: ask the forge to add
 * the named people as reviewers of the task's open pull request (adds; never takes one off), leaving out its author, the
 * clone's own account. Answers the envelope's data under `--json`, else "".
 */
export async function taskRequestReview(ctx: JigCtx, args0: readonly string[], asJson: boolean, say: Say, err: Say): Promise<string> {
  const who = "task request-review";
  const p = parse(ctx, "request-review", args0.filter((a) => a !== "--json"));
  const { id } = p;
  await guard(ctx, id, who);
  await gitLevel(ctx, who, id, p.human, "task", ["pr", "merge"]);

  // The table's own guard, in its words.
  const refusal = requestReviewCommandRefusal(ctx, id);
  if (refusal !== "") throw new JigError(asFailureCode(prdoRefusalCode(refusal)), refusal);
  const url = stateGet(ctx, id, "pr_url");

  // The live state of the pull request: reviewers are asked of an open one.
  const prdo = new PrdoForge(ctx, err);
  await prdo.prepare(who);
  const { state, why } = await prdo.forge.prStateWhy(url);
  if (state === "merged" || state === "closed") throw new JigError("pull-request-closed", `${who}: the pull request of ${id} is ${state} (${url}); nobody is asked to review it`);
  if (state !== "open") throw new JigError("forge-unavailable", `${who}: the forge could not say whether ${url} is open: ${why !== "" ? why : "no answer"}`);

  // The names, as `task ship --reviewer` resolves them.
  const rv = new Reviewers(ctx, ctx.root, err, prdo.forge);
  let self: string;
  try {
    self = await rv.self();
  } catch (e) {
    if (!(e instanceof ForgeUnasked)) throw e;
    throw new JigError("forge-unavailable", `${who}: the forge could not say which account asks for the review: ${e.message}`);
  }
  let leftOut = false;
  const requested: string[] = [];
  for (const arg of p.reviewers) {
    const login = await rv.resolve(who, arg, self);
    if (login === self) {
      info(ctx, err, `${who}: --reviewer ${arg}: ${login} opens the pull request, and its author is not asked to review it`);
      leftOut = true;
      continue;
    }
    if (requested.includes(login)) continue;
    if (arg !== login && arg !== `@${login}`) info(ctx, err, `${who}: --reviewer ${arg}: ${login}`);
    requested.push(login);
  }
  if (requested.length === 0) throw new JigError("usage", `${who}: nobody is left to ask: every --reviewer is ${self}, the author of the pull request`);

  claim(ctx, who, p.expected);
  const was = cacheEntryUrl(await readForgeCache(ctx), url);
  const { asked, already } = await askReviewers(ctx, who, prdo.forge, { url, logins: requested, was, head: stateGet(ctx, id, "branch"), into: stateGet(ctx, id, "pr_into") });
  for (const r of asked) say(`requested review of ${url} from ${r}\n`);
  err(askedBefore(who, url, already));
  if (!asJson) return "";
  const task = await taskJsonOne(ctx, id);
  const list = requested.map((r) => jsonQuote(r)).join(",");
  return `{"task":${task},"review_request":{"pull_request":${jsonQuote(url)},"requested":[${list}],"author_left_out":${leftOut}}}\n`;
}

/**
 * `jig task merge-pr <id> [--by human] [--revision <n>] [--json]`: merge the task's pull request into its base on the
 * forge as a person, then close the task when its knowledge decision is recorded. Never leaves the branch, never touches
 * the checkout, never overrides the forge. Answers the envelope's data under `--json`, else "".
 */
export async function taskMergePr(ctx: JigCtx, args0: readonly string[], asJson: boolean, say: Say, err: Say, wait: MergeWait = MERGE_WAIT): Promise<string> {
  const who = "task merge-pr";
  const p = parse(ctx, "merge-pr", args0.filter((a) => a !== "--json"));
  const { id } = p;
  await guard(ctx, id, who);
  await gitLevel(ctx, who, id, p.human, "base", ["merge"]);

  // 1. Locally: the table's own guard, in its words.
  const refusal = await mergePrCommandRefusal(ctx, id);
  if (refusal !== "") throw new JigError(asFailureCode(prdoRefusalCode(refusal)), refusal);
  const url = stateGet(ctx, id, "pr_url");

  // 2. The forge, one look at each thing, so a refusal names its reason.
  const prdo = new PrdoForge(ctx, err);
  await prdo.prepare(who);
  let v;
  try {
    v = await prdo.view(url);
    // GitLab works mergeability out only once asked, and just after a push still shows the old head: the whole view is
    // read again before anything is taken from it.
    for (let i = 0; i < wait.tries && prdo.kind === "gitlab" && v.state === "open" && v.mergeable === "unknown"; i++) {
      await waitSeconds(wait.step);
      v = await prdo.view(url);
    }
  } catch (e) {
    if (e instanceof ForgeFailed) throw new JigError("forge-unavailable", `${who}: the forge could not be asked about ${url}: ${e.message}`);
    throw e;
  }
  let outcome = "merged";
  if (v.state === "merged") outcome = "already-merged";
  else if (v.state === "closed") throw new JigError("pull-request-closed", `${who}: the pull request of ${id} is closed (${url}); ship ${id} again to open a new one`);
  // The local guard trusts `pr_into`; the forge is the last word: a pull request into the staging branch is landed, not merged.
  if (cfg(ctx, ctx.keys, "git.flow", "direct") === "staging") {
    const staging = await stagingInUse(ctx);
    if (staging !== undefined && v.base === staging) {
      throw new JigError("wrong-flow", `${who}: the pull request of ${id} goes into ${staging}, which is landed, not merged; land it: jig task land ${id} --by human`);
    }
  }
  const sha = v.head;
  if (outcome === "merged" && !p.human && v.base !== "" && (await mergeIsHumans(ctx, v.base, sha, stateGet(ctx, id, "base_commit")))) {
    throw new JigError("wrong-flow", `${who}: ${promotionWords(v.base)}: jig task merge-pr ${id} --by human`);
  }
  if (outcome === "merged") {
    const lastCheck = await mergeChecks(ctx, prdo, who, id, url, sha, p.human, v);
    // 3. The revision, right before the forge is written.
    claim(ctx, who, p.expected);
    await mergeSend(prdo, who, url, sha, lastCheck);
    await forgeCacheNote(ctx, { state: "merged", url, head: stateGet(ctx, id, "branch"), ...(v.base !== "" ? { base: v.base } : {}) });
    say(`merged ${url}\n`);
  } else say(`${url} is already merged\n`);

  // 5. The close, under the claim the merge was made under; a task already closed has nothing to write.
  let closed = false;
  let blocked = "null";
  if (stateGet(ctx, id, "status") === "consolidated") closed = true;
  else {
    // A pull request into the task's own base puts its work there now: say so, as the forge cache would (`merged`), so
    // the staging flow's wait for the base does not refuse a close this merge just made true.
    const intoBase = v.base !== "" && v.base === taskBase(ctx, id) ? "merged" : "";
    // `_task_close_refusal <id> merged <into-base>` outside a listing: the staging flow read now, no forge cache.
    const listing: Listing = { worktrees: new Map(), cache: [], tableCache: [], flags: new Map(), staging: await stagingRead(ctx, [id]) };
    const closeWhy = closeRefusalCached(ctx, id, "merged", intoBase, listing);
    if (closeWhy !== "") {
      say(`${id} stays open: ${closeWhy}\n`);
      // The code by the refusal's opening words, never by a copy of its condition; a test pins each.
      if (closeWhy.startsWith("task set: status consolidated requires knowledge_consolidated true")) blocked = '"knowledge-not-recorded"';
      else if (closeWhy.startsWith(`task set: ${id} is on `) && / and not in .* yet: /.test(closeWhy.slice(`task set: ${id} is on `.length))) blocked = '"not-in-base"';
      else throw die(`${who}: merged, but no close_blocked code for this refusal: ${closeWhy}`);
    } else {
      if (outcome === "already-merged") claim(ctx, who, p.expected);
      const day = today(ctx.clock);
      landState(ctx, id, (t) => closeBuild(undefined, t, day), err);
      await closeDone(ctx, id, who, err);
      closed = true;
      say(`closed ${id}\n`);
    }
  }
  if (!asJson) return "";
  const task = await taskJsonOne(ctx, id);
  return `{"task":${task},"merge":{"pull_request":${jsonQuote(url)},"outcome":${jsonQuote(outcome)},"closed":${closed},"close_blocked":${blocked}}}\n`;
}

/**
 * `_prdo_merge_checks <who> <id> <url> <sha>`: what the forge says now (the view) and one look at review and checks, each a
 * refusal with its own code, nothing sent. Without `--by human` it also refuses what `ship` leaves to a person: an epic's
 * final pull request and a release's merge, and it refuses where it cannot tell. Answers the last check a release's merge
 * asks again, or undefined.
 */
async function mergeChecks(
  ctx: JigCtx,
  prdo: PrdoForge,
  who: string,
  id: string,
  url: string,
  sha: string,
  human: boolean,
  v: { draft: string; mergeable: string; base: string; mstate: string },
): Promise<(() => Promise<string>) | undefined> {
  if (v.draft !== "false") throw new JigError("draft", `${who}: ${url} is a draft; a draft is never merged`);
  const base = v.base !== "" ? v.base : "its base";
  if (v.mergeable === "conflict") throw new JigError("conflict", `${who}: ${url} conflicts with ${base}; resolve the conflict, then merge`);
  if (v.mergeable === "unknown") throw new JigError("mergeable-unknown", `${who}: the forge could not say whether ${url} merges cleanly into ${base}; try again in a moment`);
  const a = await prdo.approval(url);
  if (a.state === "changes") throw new JigError("not-approved", `${who}: ${url} is not approved: changes requested`);
  if (a.state === "waiting") {
    const why = a.pending.length > 0 ? `waiting for ${listWords(a.pending)}` : "waiting for more approvals";
    throw new JigError("not-approved", `${who}: ${url} is not approved: ${why}`);
  }
  if (a.state === "unknown") throw new JigError("forge-unavailable", `${who}: the forge could not say whether ${url} is approved`);
  // CI, one look (a timeout of 0 is no wait).
  const state = prdo.kind === "github" ? await prdo.forge.ciOnce("github", url, sha) : await prdo.forge.ciOnce("gitlab", glabMr(url), sha);
  if (state === "red") throw new JigError("ci-red", `${who}: a check of ${url} failed`);
  if (state === "none") throw new JigError("ci-none", `${who}: no check ran on ${url}, so CI checked nothing`);
  if (state !== "green") throw new JigError("ci-pending", `${who}: the checks of ${url} have not finished`);
  const held = prdo.kind === "gitlab" ? glabHold(v.mstate) : undefined;
  if (held !== undefined) throw new JigError(held.code, `${who}: ${url} cannot be merged now: ${held.why}`);
  // A release's notes must still describe the base's tip. The head is the pull request's, since this runs wherever the
  // person is, not on the branch.
  const baseBranch = v.base;
  // Whether a merge is a release's is a question the agent may not leave open; a person's merge goes on.
  const untold = (why: string): JigError => new JigError("forge-unavailable", `${who}: ${why}, so whether ${url} is a release cannot be told; nothing was merged`);
  if (baseBranch === "") {
    if (!human) throw untold("the forge did not name the branch the pull request goes into");
    return undefined;
  }
  const branch = stateGet(ctx, id, "branch");
  const round = !human && isAdopted(ctx, id);
  // `ship` holds a `finish/` branch into any branch.
  if (round && branch.startsWith("finish/")) throw personsMerge(who, id, `${url}: ${EPIC_FINAL_WORDS}`);
  if (!human) {
    // The base as origin has it: a stale one would take a release already out for this task's own, and one this clone has
    // never seen (renamed on the forge) names itself the base only in its own config.
    if ((await prdo.forge.fetchFresh([baseBranch])) !== "") throw untold(`this clone cannot get ${baseBranch} from origin`);
  }
  if (!(await isOrWasBase(ctx, baseBranch, stateGet(ctx, id, "base_commit"), sha))) return undefined;
  const here = async (): Promise<boolean> => (await git(ctx, ctx.root, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
  // The head must be here to tell whether the merge raises the version: a head this clone lacks is fetched from origin's
  // branch, and one still missing refuses rather than merging a release unchecked.
  if (!(await here())) {
    if (branch !== "") await prdo.forge.fetchFresh([branch]);
  }
  if (!(await here())) {
    throw new JigError(
      "forge-unavailable",
      `${who}: the head ${sha} of ${url} is not on origin's branch here, so whether it raises the version cannot be checked; nothing was merged. Run jig refresh and try again`,
    );
  }
  if (!human) {
    if ((await releaseFork(ctx, baseBranch, sha, true)) === "") throw untold(`this clone has no common commit of ${baseBranch} and the head`);
    if (round) {
      const epic = await epicFinal(ctx, prdo.forge, branch, baseBranch, sha);
      if (epic === "unfetched") throw new JigError("forge-unavailable", `${who}: ${epicsUnfetched(branch)}; nothing was merged`);
      if (epic === "final") throw personsMerge(who, id, `${url}: ${EPIC_FINAL_WORDS}`);
    }
  }
  const raise = await releaseRaise(ctx, baseBranch, sha, !human);
  if (raise === undefined) return undefined;
  const check = (): Promise<string> => notesRefusal(ctx, prdo.forge, who, baseBranch, sha);
  const why = chomp(await check());
  if (why !== "") throw new JigError("notes-stale", `${who}: ${url} raises the version, and ${why}`);
  if (!human) releaseRefusal(ctx, who, id, url, raise);
  return check;
}

/** A merge that is a person's: <what> says which and why; the refusal names the person's command. */
function personsMerge(who: string, id: string, what: string): JigError {
  return new JigError("persons-merge", `${who}: ${what}. Nothing was merged; the person merges it: jig task merge-pr ${id} --by human`);
}

/** Refuse the agent's merge of a release `ship` would leave to a person, by the same rule (`releaseHold`). */
function releaseRefusal(ctx: JigCtx, who: string, id: string, url: string, raise: Raise): void {
  const h = releaseHold({ raise, level: "merge", draft: false, nobodyAnswers: nobodyAnswers(ctx, id), releaseMerge: cfg(ctx, ctx.keys, "release.merge", "agent") });
  if (h.hold !== "") throw personsMerge(who, id, `${url} raises the version in ${raise.file}: ${raise.old} -> ${raise.now}; ${h.reason}`);
}

/**
 * `_prdo_merge_send <who> <id> <url> <sha>`: the forge merges the pull request at <sha>, as `task ship` merges it (any
 * method the repository allows), looking at CI once. Its refusal, with the code it came with, is the command's. Nothing
 * here moves the checkout or deletes a branch.
 */
async function mergeSend(prdo: PrdoForge, who: string, url: string, sha: string, lastCheck: (() => Promise<string>) | undefined): Promise<void> {
  const forge = prdo.forge;
  forge.ciTimeoutOverride = "0";
  forge.shipSends = "no commit: merging a pull request that was shipped";
  let said = "";
  const answer = await forge.shipMerge(who, url, sha, "any", (t) => {
    said += t;
  }, lastCheck);
  if (answer.merged) return;
  const lines = chomp(said).split("\n");
  let why = "";
  for (const line of lines) {
    if (line.startsWith("not merged: ")) {
      why = line.slice("not merged: ".length);
      break;
    }
  }
  if (why === "") why = lines[0] ?? "";
  throw new JigError(asFailureCode(answer.code !== "" ? answer.code : "forge-refused"), `${who}: ${url} was not merged: ${why !== "" ? why : "no reason given"}`);
}
