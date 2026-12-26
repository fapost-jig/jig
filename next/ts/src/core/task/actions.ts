// What a person may do next on a task (adr-20261015-one-table-of-what-a-person-may-do): one table of the moves a person
// makes, each a Jig command, and whether this task's state lets it through (`_task_actions_v` of scripts/lib/task.sh).
// `task list --json` reports it per task. The rule is one-way — an action offered is one its command accepts on this
// task's state — and it holds because each row asks the command's own guard, whose text is the reason a row is withheld.
// The table may withhold more than the command refuses; what a command refuses by the checkout, the network or a value a
// person types is the command's when it runs, never the table's. Local reads only: the forge cache, never the forge.
//
// The guards of the pull-request commands (`ship`, `land`, `request-review`, `merge-pr`, `promote`) are ported here as
// the table asks them (`_task_ship_*_refusal`, `_task_land_refusal`, `_task_request_review_refusal`,
// `_task_merge_pr_refusal`, `_task_promote_refusal`, `_task_pr_busy_refusal_v`); `task ship` (ship.ts) asks the level,
// the gates and the branch through the same functions, and the others take theirs over when they are ported.

import { leaveRefusal, movedWords } from "../checkout/leave.ts";
import { realNow } from "../forge/net.ts";
import type { JigCtx } from "../context.ts";
import { pidAlive } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { pauseStateRefusal } from "../queue/change.ts";
import { queueAhead } from "../queue/next.ts";
import { pauseRequest } from "../queue/read.ts";
import { dropRefusalAll } from "../spec/drop.ts";
import { cfg } from "../storage/config.ts";
import { readQueueLines } from "../storage/queue.ts";
import { cloneRoot } from "../storage/revision.ts";
import { readText } from "../storage/taskfiles.ts";
import { blockingFindings } from "../status/world.ts";
import { cacheEntryUrl } from "../staging/forgecache.ts";
import { parkedRead, stagingInUse } from "../staging/parked.ts";
import { busyValue } from "../verify/busy.ts";
import { handoverRefusal, modeOf, resumeRefusal } from "./autopilot.ts";
import { closeRefusalCached } from "./close.ts";
import { taskBase } from "./current.ts";
import { gateCheck, runUnattended } from "./gate.ts";
import type { Listing } from "./listing.ts";
import { pauseRefusal, taskResumeRefusal } from "./pause.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { receiptGateMessage } from "./receipt.ts";
import { shipGit } from "./route.ts";
import { specIdOf } from "./set.ts";
import { gateState } from "./show.ts";
import { blockingMessage, routeEvidenceMissing } from "./signoff.ts";
import { goalRefusal, startRefusal, started } from "./start.ts";

/** The rows, in their order; the ids are a contract (`_TASK_ACTIONS`). */
export const TASK_ACTIONS = [
  "start",
  "pause",
  "resume",
  "request-pause",
  "cancel-pause-request",
  "approve-gate",
  "answer-gate",
  "answer-stop",
  "handover",
  "set-class",
  "ship",
  "land",
  "request-review",
  "merge",
  "promote",
  "pr-status",
  "close",
  "abandon",
  "archive",
  "unarchive",
  "reopen",
  "drop-item",
  "switch-to-base",
] as const;

/** One row: the command a person runs, and why it is withheld ("" when it is offered). */
export interface ActionRow {
  readonly id: string;
  readonly command: string;
  readonly reason: string;
}

/** What the reader of the table knows of the task's pull requests, from the forge cache (`_task_actions_v`'s arguments). */
export interface PrFacts {
  /** The state of the pull request from the task's branch into its base, with a recorded `pr_url`; `ship` and `land` read it. */
  readonly state: string;
  readonly ci: string;
  readonly mergeable: string;
  /** The state of the pull request `pr_url` names; `close` reads it. */
  readonly urlState: string;
  /** The state of a pull request from the branch into the base (`merged` too when housekeeping found the work there). */
  readonly baseState: string;
}

/** `_task_actions_withheld_v`: the reason a row is withheld when its guard could not decide. */
function withheld(id: string, action: string): string {
  return `jig could not check whether ${id} may ${action} now`;
}

// --- the shipping record --------------------------------------------------------------------------------------------

/**
 * `jig_shipping_since_v <id>`: when a `jig task ship` of this task began waiting for CI, while its process lives and its
 * deadline (all digits) has not passed; else "". The record is the clone root's, so a ship in a worktree is seen here.
 */
export function shippingSince(ctx: JigCtx, id: string): string {
  const file = paths.join(cloneRoot(ctx.root), ".ai", "runtime", "shipping", id);
  const pid = busyValue(file, "pid") ?? "";
  if (!/^[0-9]+$/.test(pid) || !pidAlive(Number(pid))) return "";
  const deadline = busyValue(file, "deadline") ?? "";
  if (!/^[0-9]+$/.test(deadline)) return "";
  // real clock: the deadline is a wait
  if (realNow() > Number(deadline)) return "";
  return busyValue(file, "since") ?? "";
}

// --- the guards of the lifecycle writes -----------------------------------------------------------------------------

/** `_task_staging_sound_v`: the staging branch when the project is on a sound staging flow; in a listing, the listing's word. */
async function stagingSound(ctx: JigCtx, listing: Listing): Promise<string | undefined> {
  if (listing.staging !== undefined) return listing.staging.on ? cfg(ctx, ctx.keys, "git.staging_branch", "") : undefined;
  return stagingInUse(ctx);
}

/** `_task_ship_level_refusal <id>`. */
export async function shipLevelRefusal(ctx: JigCtx, id: string): Promise<string> {
  const g = await shipGit(ctx, id);
  if (!g.ok) return `task ship: invalid ${g.key}: ${g.level} (expected none|commit|push|pr|merge)`;
  if (g.level === "none") return `task ship: ${g.key} is none in this clone; the human commits`;
  return "";
}

/** `_task_ship_gates_v <id> <draft>`: the completion gates of a ship, in its order; a draft is asked none. */
export async function shipGates(ctx: JigCtx, id: string, draft = false): Promise<string> {
  if (draft) return "";
  if (stateGet(ctx, id, "knowledge_consolidated") !== "true") {
    return `task ship: requires knowledge_consolidated true; record the knowledge decision first: jig task set ${id} knowledge_consolidated true`;
  }
  const blocking = blockingFindings(ctx, id);
  if (blocking.length > 0) return `task ship: ${blockingMessage(id, blocking)}`;
  const receipt = await receiptGateMessage(ctx, id);
  if (receipt !== "") return `task ship: ${receipt}`;
  if (stateGet(ctx, id, "route_evidence") === "required") {
    const missing = (await routeEvidenceMissing(ctx, id, "consolidate")).join("; ");
    if (missing !== "") return `task ship: the route of ${id} (${stateGet(ctx, id, "class")}) is missing: ${missing}`;
  }
  return "";
}

/** `_task_ship_branch_refusal <id>`. */
export function shipBranchRefusal(ctx: JigCtx, id: string): string {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "") return `task ship: ${id} has not been started (no branch); run \`jig task start ${id}\` first`;
  const base = taskBase(ctx, id);
  return branch === base ? `task ship: ${id}'s branch is its own base (${base}); nothing task-specific to ship` : "";
}

/** `_task_pr_into_v <id>` as the table reads it: `pr_into`, else the base of the cache's line for `pr_url`. */
function prInto(ctx: JigCtx, id: string, listing: Listing): string {
  const into = stateGet(ctx, id, "pr_into");
  if (into !== "") return into;
  const url = stateGet(ctx, id, "pr_url");
  return url === "" ? "" : cacheEntryUrl(listing.tableCache, url).base;
}

/** The last non-empty line of the autopilot journal, as `read -r` (default IFS) reads it: trimmed of blanks at both ends. */
function lastJournalLine(ctx: JigCtx, id: string): string {
  const text = readText(paths.join(workspaceDir(ctx, id), "autopilot"));
  let last = "";
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
    if (line !== "") last = line;
  }
  return last;
}

/** `_task_pr_busy_refusal_v <who> <id> <what>`: the agent is on the task's pull request, or "". */
function prBusyRefusal(ctx: JigCtx, who: string, id: string, what: string): string {
  if (stateGet(ctx, id, "autopilot") === "on") {
    const last = lastJournalLine(ctx, id);
    let at = "";
    let ev = "";
    if (last !== "") {
      const tab = last.indexOf("\t");
      at = tab < 0 ? last : last.slice(0, tab);
      const rest = tab < 0 ? last : last.slice(tab + 1);
      const tab2 = rest.indexOf("\t");
      ev = tab2 < 0 ? rest : rest.slice(0, tab2);
    }
    let out = `${who}: ${id} runs on autopilot; the agent is on it, wait for it to stop`;
    if (ev !== "" && ev !== last) out += `; its last event: ${ev} at ${at}`;
    return `${out}; if no agent is on it any more: jig task autopilot ${id} stop --reason <why>`;
  }
  if (what === "") return "";
  const since = shippingSince(ctx, id);
  return since === "" ? "" : `${who}: a jig task ship of ${id} has been waiting for CI since ${since} and ${what} the pull request itself`;
}

/** `_task_pr_state_refusal_v <who> <id> <pr> <pr-state>`. */
function prStateRefusal(who: string, id: string, pr: string, state: string): string {
  if (state === "merged") return `${who}: the pull request of ${id} is merged (${pr})`;
  if (state === "closed") return `${who}: the pull request of ${id} is closed (${pr}); ship ${id} again to open a new one`;
  return "";
}

/**
 * The setting that lets the agent land this task at the person's word once it is `pr`: a run's own level while it answers,
 * `agent.git` where that is what holds a staging level of its own down, else `agent.git_staging`.
 */
export function landKey(ctx: JigCtx, g: { key: string }): string {
  if (g.key === "autopilot.git") return g.key;
  return g.key === "agent.git" && ["pr", "merge"].includes(cfg(ctx, ctx.keys, "agent.git_staging", "")) ? g.key : "agent.git_staging";
}

/**
 * `_task_land_refusal <id> <pr-state> [human]`: the `land` row, a person's landing (`human`), and the command's own guard.
 * Without `human` the git level is read (`merge`, or `pr` when the person asked for this landing: `asked`) and a run on the
 * task does not refuse, but an unattended one refuses the person's word: nobody is there to give it.
 */
async function landRefusal(ctx: JigCtx, id: string, prState: string, listing: Listing, gates: () => Promise<string>, human = true, asked = false): Promise<string> {
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") {
    return `task land: ${id} is not on the staging flow; a task in this project lands with jig task ship`;
  }
  if (!human) {
    const g = await shipGit(ctx, id);
    if (!g.ok) return `task land: invalid ${g.key}: ${g.level} (expected none|commit|push|pr|merge)`;
    // An unattended run refuses the person's word below at any level, so no setting is named here.
    if (g.level !== "merge" && !(asked && (g.level === "pr" || runUnattended(ctx, id)))) {
      const need = g.key === "agent.git_staging" ? "agent.git_staging" : "agent.git";
      const named = cfg(ctx, ctx.keys, "git.staging_branch", "");
      if (asked) return `task land: landing ${id} on ${named !== "" ? named : "the staging branch"} at the person's word needs ${landKey(ctx, g)}: pr or merge (git level ${g.level} (${g.key}))`;
      return `task land: landing ${id} on ${named !== "" ? named : "the staging branch"} needs ${need}: merge (git level ${g.level} (${g.key}))`;
    }
  }
  const staging = await stagingSound(ctx, listing);
  if (staging === undefined) return `task land: ${id} is not on the staging flow; a task in this project lands with jig task ship`;
  const base = taskBase(ctx, id);
  const baseBranch = cfg(ctx, ctx.keys, "git.base_branch", "main");
  if (base !== baseBranch) return `task land: ${id} is cut from ${base}, not ${baseBranch}; the staging flow does not apply to it`;
  if (cfg(ctx, ctx.keys, "git.staging_land", "pr") === "external") {
    return `task land: git.staging_land is external, so CI lands ${id} on ${staging}; Jig merges nothing there`;
  }
  const pr = stateGet(ctx, id, "pr_url");
  if (pr === "") return `task land: ${id} has no pull request into ${staging}; run jig task ship ${id} first`;
  const into = prInto(ctx, id, listing);
  if (into !== "" && into !== staging) {
    let t = `task land: ${pr} goes into ${into}, not ${staging}; landing is for a pull request into the staging branch`;
    if (into === baseBranch) t += `; merge it: jig task merge-pr ${id} --by human`;
    return t;
  }
  if (prState === "merged") return `task land: ${id} is already on ${staging} (${pr} merged)`;
  if (prState === "closed") return `task land: ${pr} is closed; ship ${id} again to open a new pull request into ${staging}`;
  if (human) {
    const busy = prBusyRefusal(ctx, "task land", id, "lands");
    if (busy !== "") return busy;
  }
  if (asked && runUnattended(ctx, id)) {
    return `task land: --asked: nobody answers in an unattended run, so ${pr} waits; the person lands it themselves: jig task land ${id} --by human`;
  }
  const g = await gates();
  return g === "" ? "" : `task land: ${g.replace(/^task ship: /, "")}`;
}

/** `_task_land_refusal <id> "" [human]` as `jig task land` asks it: no listing, the pull request's state not known. */
export async function landCommandRefusal(ctx: JigCtx, id: string, human: boolean, asked = false): Promise<string> {
  const listing: Listing = { worktrees: new Map(), cache: [], tableCache: [], flags: new Map(), staging: undefined };
  return landRefusal(ctx, id, "", listing, () => shipGates(ctx, id, false), human, asked);
}

/** `_task_request_review_refusal <id> <pr-state>`. */
function requestReviewRefusal(ctx: JigCtx, id: string, prState: string): string {
  const pr = stateGet(ctx, id, "pr_url");
  if (pr === "") return `task request-review: ${id} has no pull request; run jig task ship ${id} first`;
  const why = prStateRefusal("task request-review", id, pr, prState);
  if (why !== "") return why;
  return prBusyRefusal(ctx, "task request-review", id, "");
}

/** `_task_request_review_refusal <id> ""` as `jig task request-review` asks it: no listing, the pull request's state not known. */
export function requestReviewCommandRefusal(ctx: JigCtx, id: string): string {
  return requestReviewRefusal(ctx, id, "");
}

/** `_task_merge_pr_refusal <id> ""` as `jig task merge-pr` asks it: no listing, the pull request's state not known. */
export async function mergePrCommandRefusal(ctx: JigCtx, id: string): Promise<string> {
  const listing: Listing = { worktrees: new Map(), cache: [], tableCache: [], flags: new Map(), staging: undefined };
  return mergePrRefusal(ctx, id, "", listing);
}

/** `_task_prdo_refusal_code <text>`: the failure code of a refusal text the guards above printed, for `request-review` or `merge-pr`. */
export function prdoRefusalCode(t: string): string {
  if (t.includes("has no pull request")) return "no-pull-request";
  if (/pull request of .* is closed \(/.test(t) || /pull request of .* is merged \(/.test(t)) return "pull-request-closed";
  if (t.includes("runs on autopilot")) return "autopilot-running";
  if (t.includes("jig task ship of ")) return "ship-running";
  if (t.includes("goes into ")) return "wrong-flow";
  return "failed";
}

/** `_task_merge_pr_refusal <id> <pr-state>`. */
async function mergePrRefusal(ctx: JigCtx, id: string, prState: string, listing: Listing): Promise<string> {
  const status = stateGet(ctx, id, "status");
  if (status === "abandoned" || status === "archived") return `task merge-pr: task ${id} is ${status}`;
  if (cfg(ctx, ctx.keys, "git.flow", "direct") === "staging") {
    const staging = await stagingSound(ctx, listing);
    if (staging !== undefined && taskBase(ctx, id) === cfg(ctx, ctx.keys, "git.base_branch", "main")) {
      const into = prInto(ctx, id, listing);
      const opened = stateGet(ctx, id, "pr_url");
      if (into === staging || (into === "" && opened === "")) {
        return `task merge-pr: the pull request of ${id} goes into ${staging}, which is landed, not merged; land it: jig task land ${id} --by human`;
      }
    }
  }
  const pr = stateGet(ctx, id, "pr_url");
  if (pr === "") return `task merge-pr: ${id} has no pull request; run jig task ship ${id} first`;
  const why = prStateRefusal("task merge-pr", id, pr, prState);
  if (why !== "") return why;
  return prBusyRefusal(ctx, "task merge-pr", id, "merges");
}

/** `_task_promote_refusal <id>`. */
async function promoteRefusal(ctx: JigCtx, id: string, listing: Listing): Promise<string> {
  const baseBranch = cfg(ctx, ctx.keys, "git.base_branch", "main");
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging" || (await stagingSound(ctx, listing)) === undefined) {
    return `task promote: ${id} is not on the staging flow; a task in this project reaches ${baseBranch} with jig task ship`;
  }
  const base = taskBase(ctx, id);
  if (base !== baseBranch) return `task promote: ${id} is cut from ${base}, not ${baseBranch}; the staging flow does not apply to it`;
  if (stateGet(ctx, id, "autopilot") === "on") return `task promote: ${id} runs on autopilot, which never promotes; stop it first`;
  if (listing.staging?.parked.get(id)?.reason !== "signal") return `task promote: ${id} is not waiting at the staging branch for a test signal`;
  return "";
}

/**
 * `_task_parked_read <id>` then `_task_promote_refusal <id>`, as `jig task promote <id> --by human` asks them: the table's
 * own guard, with where the task waits read fresh.
 */
export async function promoteCommandRefusal(ctx: JigCtx, id: string): Promise<string> {
  const staging = await stagingInUse(ctx);
  const parked = await parkedRead(ctx, [id]);
  const listing: Listing = {
    worktrees: new Map(),
    cache: [],
    tableCache: [],
    flags: new Map(),
    staging: { on: staging !== undefined, branch: staging ?? "", states: new Map(), baseRef: "", merged: new Set(), unmerged: new Set(), parked },
  };
  return promoteRefusal(ctx, id, listing);
}

// --- the table ------------------------------------------------------------------------------------------------------

/** The command a row names, before its guard is asked (`_task_actions_v`'s first `case`). */
function commandOf(ctx: JigCtx, id: string, action: string): string {
  switch (action) {
    case "start":
      return `jig task start ${id}`;
    case "pause":
      return `jig task pause ${id}`;
    case "resume":
      return `jig task resume ${id}`;
    case "request-pause":
      return `jig queue request task:${id} pause`;
    case "cancel-pause-request":
      return `jig queue cancel task:${id} pause`;
    case "approve-gate":
      return `jig task gate ${id} approved`;
    case "answer-gate":
      return `jig task gate ${id} answered --answer <text>`;
    case "answer-stop":
      // The `--by human` an unattended run's answer needs, in the command and in the guard alike.
      return `jig task autopilot ${id} answer --answer <text>${modeOf(ctx, id) === "unattended" ? " --by human" : ""}`;
    case "handover":
      return `jig task autopilot ${id} handover --by human --answer <text>`;
    case "set-class":
      return `jig task set ${id} class <Tn>`;
    case "ship":
      return `jig task ship ${id} --message-file <file>`;
    case "land":
      return `jig task land ${id} --by human`;
    case "request-review":
      return `jig task request-review ${id} --reviewer <login> --by human`;
    case "merge":
      return `jig task merge-pr ${id} --by human`;
    case "promote":
      return `jig task promote ${id} --by human`;
    case "pr-status":
      return `jig task pr-status ${id} --json`;
    case "close":
      return `jig task set ${id} status consolidated`;
    case "abandon":
      // A spec-linked task is refused without a reason; the placeholder tells a reader of the table to ask for one.
      return `jig task abandon ${id}${specIdOf(ctx, id) !== "" ? " --reason <text>" : ""}`;
    case "archive":
      return `jig task archive ${id}`;
    case "unarchive":
      return `jig task unarchive ${id}`;
    case "reopen":
      return `jig task set ${id} status active`;
    case "switch-to-base":
      return `jig checkout base --from ${stateGet(ctx, id, "branch") || "<branch>"}`;
    default:
      return `jig spec drop ${id} --json`;
  }
}

/**
 * `_task_actions_v <id> <pr-state> <ci> <mergeable> <pr-url-state> <base-state>`: every row of the table. A guard that
 * fails withholds its row rather than ending the listing.
 */
export async function actionsTable(ctx: JigCtx, id: string, pr: PrFacts, listing: Listing): Promise<ActionRow[]> {
  const status = stateGet(ctx, id, "status");
  // The ship gates are asked by two rows; read once.
  let gatesMemo: Promise<string> | undefined;
  const gates = (): Promise<string> => (gatesMemo ??= shipGates(ctx, id));
  const rows: ActionRow[] = [];
  for (const action of TASK_ACTIONS) {
    let command = commandOf(ctx, id, action);
    let reason = "";
    try {
      reason = await rowReason(ctx, id, action, status, pr, listing, gates);
      if (action === "start" && reason === "" && (await queueAhead(ctx, id)) !== undefined) {
        // Offered, but with the way the command takes when the queue puts another task first.
        command += " --out-of-order --reason <text>";
      }
    } catch {
      reason = withheld(id, action);
    }
    rows.push({ id: action, command, reason: reason.replace(/\n+$/, "") });
  }
  return rows;
}

/** One row's reason, by the task's status and the row (`_task_actions_v`'s second `case`, in its order). */
async function rowReason(
  ctx: JigCtx,
  id: string,
  action: string,
  status: string,
  pr: PrFacts,
  listing: Listing,
  gates: () => Promise<string>,
): Promise<string> {
  if (status === "abandoned" && action === "reopen") return "";
  if (action === "drop-item") return (await dropRefusalAll(ctx, id))?.msg ?? "";
  // Asked before a finished task is, because a finished task's branch is the one that may still be checked out here.
  if (action === "switch-to-base") return switchRefusal(ctx, id, listing);
  if (action === "archive") {
    if (status === "active" || status === "ready" || status === "abandoned") return "";
    if (status === "consolidated") return `task archive: task ${id} is consolidated; only an unfinished task is archived`;
    if (status === "archived") return `task archive: task ${id} is already archived`;
  }
  if (action === "unarchive") return status === "archived" ? "" : `task unarchive: task ${id} is not archived`;
  const finished = status === "consolidated" || status === "abandoned" || status === "archived";
  // A request left on a finished task can still be taken back.
  if (finished && action === "cancel-pause-request") return cancelRefusal(ctx, id);
  if (finished) return `task ${id} is ${status}`;
  switch (action) {
    case "reopen":
      return `task ${id} is ${status}, not abandoned`;
    case "start": {
      const r = startRefusal(ctx, id);
      return r !== "" ? r : goalRefusal(ctx, id);
    }
    case "pause":
      return pauseRefusal(ctx, id);
    case "resume":
      return taskResumeRefusal(ctx, id, listing.staging?.parked.get(id) !== undefined);
    case "request-pause": {
      const state = pauseStateRefusal(ctx, id);
      if (state !== "") return state;
      const asked = pauseRequest(readQueueLines(ctx), id);
      if (asked !== undefined) return `queue request: a pause of task:${id} is already requested, at ${asked.at}`;
      if (!started(ctx, id)) return `task ${id} is not started: no stage will take a pause request; pause it directly: jig task pause ${id}`;
      return "";
    }
    case "cancel-pause-request":
      return cancelRefusal(ctx, id);
    case "approve-gate":
    case "answer-gate": {
      const r = await gateCheck(ctx, id, "human", action === "answer-gate" ? "answered" : "approved");
      if (r !== undefined) return r.message;
      return (await gateState(ctx, id)) === "approved" ? `task gate: ${id}'s design is approved; nothing waits at its gate` : "";
    }
    case "answer-stop":
      return resumeRefusal(ctx, id, modeOf(ctx, id) === "unattended" ? "human" : "", "answer");
    case "handover":
      return handoverRefusal(ctx, id);
    case "ship": {
      if (pr.state === "merged") return `task ship: ${id}'s pull request is merged`;
      // In the command's order: the level, the gates, the branch.
      let r = await shipLevelRefusal(ctx, id);
      if (r === "") {
        try {
          r = await gates();
        } catch {
          r = withheld(id, action);
        }
      }
      return r !== "" ? r : shipBranchRefusal(ctx, id);
    }
    case "land":
      return landRefusal(ctx, id, pr.state, listing, gates);
    case "request-review":
      return requestReviewRefusal(ctx, id, pr.state);
    case "merge": {
      const r = await mergePrRefusal(ctx, id, pr.state, listing);
      if (r !== "") return r;
      // What only the table withholds: the forge cache's word on the checks and on conflicts.
      if (pr.ci === "red" || pr.ci === "pending") {
        return `task merge-pr: the forge cache says the checks of ${id}'s pull request are ${pr.ci}; the table withholds the merge until they are green (the command itself looks at the forge now)`;
      }
      if (pr.mergeable === "conflicting") {
        return `task merge-pr: the forge cache says ${id}'s pull request conflicts with its base; the table withholds the merge (the command itself looks at the forge now)`;
      }
      return "";
    }
    case "promote":
      return promoteRefusal(ctx, id, listing);
    case "pr-status":
      return stateGet(ctx, id, "pr_url") === "" ? `task pr-status: ${id} has no pull request; run jig task ship ${id} first` : "";
    case "close":
      return closeRefusalCached(ctx, id, pr.urlState === "" ? "unknown" : pr.urlState, pr.baseState, listing);
    default:
      // set-class and abandon: nothing in a live task's state refuses them.
      return "";
  }
}

/** What `jig checkout base` says of this checkout, asked once for a listing: it does not depend on the task. */
const leaveMemo = new WeakMap<Listing, ReturnType<typeof leaveRefusal>>();

/** The `switch-to-base` row: the task's branch is what this checkout stands on, and the command's own guard lets it go. */
async function switchRefusal(ctx: JigCtx, id: string, listing: Listing): Promise<string> {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "") return `task ${id} is not started: it has no branch to leave`;
  let asked = leaveMemo.get(listing);
  if (asked === undefined) {
    asked = leaveRefusal(ctx);
    leaveMemo.set(listing, asked);
  }
  const { refusal, leave } = await asked;
  if (leave.branch !== branch) return `checkout base: ${movedWords(leave, branch)}`;
  return refusal?.message ?? "";
}

/** `jig_pause_cancel_refusal <id>`. */
function cancelRefusal(ctx: JigCtx, id: string): string {
  return pauseRequest(readQueueLines(ctx), id) === undefined ? `queue cancel: no pause of task:${id} is requested` : "";
}
