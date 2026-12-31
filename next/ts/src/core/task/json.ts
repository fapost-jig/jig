// A task as data: `jig task list --json` and the task a lifecycle write answers with under `--json`
// (`_task_list_json`, `_task_list_json_task_v`, `_task_json_one` of scripts/lib/task.sh), in the shape schemas/json.md
// pins. Every value comes from the producer that already answers it for the text listing, the status page or the gates;
// nothing here decides what they do not. Local reads only: no fetch, no forge — the pull requests are what housekeeping
// last heard from the forge (the forge cache).

import type { JigCtx } from "../context.ts";
import { inOrder } from "../exec.ts";
import { lastRun } from "../housekeeping/flagged.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { taskGoal } from "../queue/facts.ts";
import { pauseRequest } from "../queue/read.ts";
import { specEpic } from "../queue/facts.ts";
import { sharedIssueOrNone } from "../spec/issue.ts";
import { specTitle } from "../spec/roadmap.ts";
import { sortBytes } from "../storage/bytes.ts";
import { cfg } from "../storage/config.ts";
import { readQueueLines } from "../storage/queue.ts";
import { readText } from "../storage/taskfiles.ts";
import { NO_ENTRY, cacheEntry, cacheEntryUrl } from "../staging/forgecache.ts";
import type { CacheEntry } from "../staging/forgecache.ts";
import { uncommitted, waivers } from "../status/world.ts";
import { actionsTable, shippingSince } from "./actions.ts";
import { modeOf, repairsOf } from "./autopilot.ts";
import { taskBase } from "./current.ts";
import { filedListing, listingRead } from "./listing.ts";
import type { Listing } from "./listing.ts";
import { parseList, selectTasks } from "./list.ts";
import { issueFromId } from "./new.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { routeJson } from "./routejson.ts";
import { gateAnswer, gateState, readTabFields } from "./show.ts";

/** `_task_json_ids <list>`: a comma-separated list as a JSON array of strings. */
function idsJson(list: string): string {
  return `[${list
    .split(",")
    .filter((x) => x !== "")
    .map(jsonQuote)
    .join(",")}]`;
}

/** `_task_review_json_v <review> <waiting>`: `{"state","waiting_for"}`, or null for a review the cache cannot say. */
export function reviewJson(review: string, waiting: string): string {
  if (!["approved", "changes", "waiting", "none"].includes(review)) return "null";
  return `{"state":"${review}","waiting_for":${idsJson(waiting === "-" ? "" : waiting)}}`;
}

const SPACE = "[ \\t\\n\\v\\f\\r]";
const SPEC_LINK = new RegExp(`^Spec: \\.ai/specs/([A-Za-z0-9._-]+)/(${SPACE}+(—|-|--)${SPACE}+Phase${SPACE}+([0-9]+))?${SPACE}*$`);

/** `jig_spec_link_v` with `_JIG_SPEC_PHASE`: the spec a brief links to and the phase of its first link, or undefined. */
function specLinkPhase(md: string | undefined): { id: string; phase: string } | undefined {
  if (md === undefined) return undefined;
  let found: { id: string; phase: string } | undefined;
  const all = md.split("\n");
  if (all[all.length - 1] === "") all.pop();
  for (const line of all) {
    if (!line.startsWith("Spec: ")) continue;
    const m = SPEC_LINK.exec(line);
    if (m === null) continue;
    const id = m[1] as string;
    if (id.startsWith(".") || id.startsWith("-")) continue;
    if (found === undefined) found = { id, phase: m[4] ?? "" };
    else if (found.id !== id) return undefined;
  }
  return found;
}

/**
 * `_task_spec_json_v <task.md>`: `{"id","title","phase","epic","issue"}`, or null without a link (or with two). `issue` is
 * the tracker issue the spec's roadmap declares its items share, null without the line, without the spec in this
 * checkout, or when the line is not a whole issue by `task.issue_pattern`.
 */
function specJson(ctx: JigCtx, id: string): string {
  const link = specLinkPhase(readText(paths.join(workspaceDir(ctx, id), "task.md")));
  if (link === undefined) return "null";
  const dir = paths.join(ctx.root, ".ai", "specs", link.id);
  const title = specTitle(readText(paths.join(dir, "spec.md")) ?? "");
  const roadmap = readText(paths.join(dir, "roadmap.md"));
  const epic = specEpic(roadmap);
  const issue = sharedIssueOrNone(roadmap, (v) => issueFromId(ctx, v));
  return (
    `{"id":${jsonQuote(link.id)},"title":${jsonStrOrNull(title)},"phase":${jsonIntOrNull(link.phase)},` +
    `"epic":${jsonStrOrNull(epic.kind === "epic" ? epic.branch : "")},"issue":${jsonStrOrNull(issue)}}`
  );
}

/**
 * `_task_gate_questions_v`: the questions of design.md's `## Gate questions` section, `[]` for a section with none, null
 * for a design without one. `### ` opens a question, `- ` is an option, `Recommended: ` the recommendation, any other line
 * context; a line in a fenced code block is none of them.
 */
export function gateQuestions(ctx: JigCtx, id: string): string {
  const text = readText(paths.join(workspaceDir(ctx, id), "design.md"));
  if (text === undefined || !text.includes("## Gate questions")) return "null";
  const all: string[] = [];
  let found = false;
  let inside = false;
  let fence = false;
  let open = false;
  let q = "";
  let context = "";
  let opts: string[] = [];
  let rec = "";
  const flush = (): void => {
    if (!open) return;
    all.push(`{"question":${jsonQuote(q)},"context":${jsonStrOrNull(context)},"options":[${opts.join(",")}],"recommendation":${jsonStrOrNull(rec)}}`);
  };
  const lines = `${text}\n`.split("\n");
  lines.pop();
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "").replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, "");
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    if (!inside) {
      if (line === "## Gate questions") {
        inside = true;
        found = true;
      }
      continue;
    }
    if (line.startsWith("## ") || line === "##") break;
    if (line === "") continue;
    if (line.startsWith("### ")) {
      flush();
      open = true;
      q = line.slice(4);
      context = "";
      opts = [];
      rec = "";
    } else if (line.startsWith("- ")) {
      if (open) opts.push(jsonQuote(line.slice(2)));
    } else if (line.startsWith("Recommended: ")) {
      if (open) rec = line.slice("Recommended: ".length);
    } else if (open) {
      context = context === "" ? line : `${context} ${line}`;
    }
  }
  if (!found) return "null";
  flush();
  return `[${all.join(",")}]`;
}

/** `_task_gate_answer_json_v`: the last answer at the gate as `{"text","at","by","design"}`, or null. */
export function gateAnswerJson(ctx: JigCtx, id: string): string {
  const a = gateAnswer(ctx, id);
  if (a.at + a.design + a.by + a.text === "") return "null";
  return `{"text":${jsonQuote(a.text)},"at":${jsonStrOrNull(a.at)},"by":${jsonStrOrNull(a.by)},"design":${jsonStrOrNull(a.design)}}`;
}

/** `_task_autopilot_facts_v`'s journal walk: the last stage marked since a start or resume, and the last stop. */
function journalFacts(ctx: JigCtx, id: string): { stage: string; stageAt: string; stop: string; stopAt: string } {
  const out = { stage: "", stageAt: "", stop: "", stopAt: "" };
  const text = readText(paths.join(workspaceDir(ctx, id), "autopilot"));
  if (text === undefined) return out;
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const t1 = line.indexOf("\t");
    const at = t1 < 0 ? line : line.slice(0, t1);
    let event = "";
    let txt = "";
    if (t1 >= 0) {
      const rest = line.slice(t1 + 1);
      const t2 = rest.indexOf("\t");
      event = t2 < 0 ? rest : rest.slice(0, t2);
      if (t2 >= 0) {
        const r2 = rest.slice(t2 + 1);
        const t3 = r2.indexOf("\t");
        txt = t3 < 0 ? r2 : r2.slice(0, t3);
      }
    }
    if (event === "start" || event === "resume") {
      out.stage = "";
      out.stageAt = "";
    } else if (event === "stage") {
      out.stage = txt;
      out.stageAt = at;
    } else if (event === "stop") {
      out.stop = txt;
      out.stopAt = at;
    }
  }
  return out;
}

/** The `autopilot` object of a task that ever started a run, or null. */
function autopilotJson(ctx: JigCtx, id: string): string {
  const state = stateGet(ctx, id, "autopilot");
  if (state === "") return "null";
  const j = journalFacts(ctx, id);
  const s = (k: string): string => jsonStrOrNull(stateGet(ctx, id, k));
  return (
    `{"state":${jsonQuote(state)},"mode":${jsonQuote(modeOf(ctx, id))},"repairs":${jsonIntOrNull(String(repairsOf(ctx, id)))},` +
    `"stage":${jsonStrOrNull(j.stage)},"stage_at":${jsonStrOrNull(j.stageAt)},"stop_reason":${jsonStrOrNull(j.stop)},` +
    `"stop_at":${jsonStrOrNull(j.stopAt)},"phase":${s("autopilot_phase")},"handover_at":${s("autopilot_handover")},` +
    `"answered_at":${s("autopilot_answered")}}`
  );
}

/** `_task_list_json_task_v <id>`: one task as a JSON object on one line. */
export async function taskJson(ctx: JigCtx, id: string, listing: Listing): Promise<string> {
  const g = (k: string): string => stateGet(ctx, id, k);
  const branch = g("branch");
  const prUrl = g("pr_url");
  let o = `{"id":${jsonQuote(id)},"class":${jsonStrOrNull(g("class"))},"status":${jsonStrOrNull(g("status"))},"issue":${jsonStrOrNull(g("issue"))}`;
  const goal = taskGoal(readText(paths.join(workspaceDir(ctx, id), "task.md")));
  o += `,"goal":${jsonStrOrNull(goal === "(none)" ? "" : goal)}`;
  o += `,"knowledge_consolidated":${g("knowledge_consolidated") === "true"},"paused":${g("paused") === "true"}`;
  // A pause asked of the task and not yet honoured, with when it was asked.
  const asked = pauseRequest(readQueueLines(ctx), id);
  o += `,"pause_request":${asked === undefined ? "null" : `{"requested_at":${jsonQuote(asked.at)},"reason":${jsonStrOrNull(asked.reason)}}`}`;
  for (const k of ["created_at", "updated_at", "archived_at", "archived_reason", "archived_from", "absorbed_into"]) o += `,"${k}":${jsonStrOrNull(g(k))}`;
  for (const k of ["absorbs", "absorbs_partly", "partly_in"]) o += `,"${k}":${idsJson(g(k))}`;
  o += `,"branch":${jsonStrOrNull(branch)}`;
  const base = taskBase(ctx, id);
  o += `,"base_branch":${jsonQuote(base)}`;
  const staging = listing.staging;
  // Whether the task's work is on the staging branch, and whether it is parked there: only on the staging flow.
  if (staging?.on === true) {
    o += `,"staging":${jsonStrOrNull(staging.states.get(id) ?? "")}`;
    const p = staging.parked.get(id);
    if (p === undefined) o += `,"parked":null`;
    else {
      const rv = p.reason === "review" ? reviewJson(p.review, p.waiting) : "null";
      o += `,"parked":{"reason":${jsonQuote(p.reason)},"hint":${p.hint === "landing" ? '"landing"' : "null"},"review":${rv}}`;
    }
  }
  o += `,"spec":${specJson(ctx, id)}`;

  const wt = branch === "" ? "" : (listing.worktrees.get(branch) ?? "");
  o += wt === "" ? `,"worktree":null` : `,"worktree":{"path":${jsonQuote(wt)},"uncommitted":${await uncommitted(ctx, wt)}}`;

  const gate = await gateState(ctx, id);
  if (gate === "") o += `,"gate":null`;
  else {
    // Who approved: nobody while it waits; an approval recorded before `gate_by` existed is read as `human`.
    const by = gate === "waiting" || gate === "answered" ? "null" : jsonQuote(g("gate_by") === "" ? "human" : g("gate_by"));
    o += `,"gate":{"state":${jsonQuote(gate)},"by":${by},"questions":${gateQuestions(ctx, id)},"answer":${gateAnswerJson(ctx, id)}}`;
  }
  o += `,"autopilot":${autopilotJson(ctx, id)}`;
  o += `,"route":${routeJson(ctx, id, gate)}`;

  // The task's own pull request as housekeeping last heard of it: the one `pr_url` names, found by its address; failing
  // that, or with none recorded, the newest from the task's branch into where its pull request goes.
  const defbase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const into = staging?.on === true && staging.branch !== "" && base === defbase ? staging.branch : base;
  const cache = listing.cache;
  let own: CacheEntry = NO_ENTRY;
  if (prUrl !== "") own = cacheEntry(cache, branch, base);
  let e: CacheEntry;
  let found = false;
  let url: string;
  if (prUrl !== "") {
    e = cacheEntryUrl(cache, prUrl);
    if (e.head !== "") found = true;
    else {
      e = cacheEntry(cache, branch, into);
      // Another pull request of the same branch never lends its state to the one the task recorded.
      if (e.url !== "" && e.url !== prUrl) e = NO_ENTRY;
      if (e.head !== "") found = true;
    }
    url = prUrl;
  } else {
    e = cacheEntry(cache, branch, into);
    if (e.head !== "") found = true;
    url = e.url;
  }
  const urlState = prUrl !== "" ? e.state : "";
  if (prUrl !== "" || found) {
    o +=
      `,"pull_request":{"url":${jsonStrOrNull(url)},"state":${jsonStrOrNull(e.state)},"ci":${jsonStrOrNull(e.ci)},` +
      `"fetched_at":${jsonStrOrNull(e.at)},"base":${jsonQuote(found ? e.base : into)},"mergeable":${jsonStrOrNull(e.mergeable)},` +
      `"review":${reviewJson(e.review, e.waiting)}}`;
  } else o += `,"pull_request":null`;

  // The promotion on the staging flow: from the task's branch into the default base, else what `task promote` recorded.
  if (staging?.on === true) {
    let promote = g("promote_url");
    let pe: CacheEntry = NO_ENTRY;
    let pfound = false;
    if (base === defbase) {
      pe = cacheEntry(cache, branch, base);
      pfound = pe.head !== "";
    } else promote = "";
    if (pfound || promote !== "") {
      o +=
        `,"promotion":{"url":${jsonStrOrNull(pe.url !== "" ? pe.url : promote)},"state":${jsonStrOrNull(pe.state)},` +
        `"ci":${jsonStrOrNull(pe.ci)},"mergeable":${jsonStrOrNull(pe.mergeable)},"fetched_at":${jsonStrOrNull(pe.at)}}`;
    } else o += `,"promotion":null`;
  }

  // A `jig task ship` of this task waiting for CI right now: since when.
  const since = shippingSince(ctx, id);
  o += `,"shipping":${since === "" ? "null" : `{"since":${jsonQuote(since)}}`}`;

  const flags = listing.flags.get(id) ?? [];
  o += `,"housekeeping_flags":[${flags.map(jsonQuote).join(",")}]`;

  // The hooks a person waived for this task, as the file holds them.
  const ws: string[] = [];
  for (const line of waivers(ctx, id).split("\n")) {
    const [gt = "", path = "", date = "", reason = ""] = readTabFields(line, 4);
    if (gt === "") continue;
    ws.push(`{"gate":${jsonQuote(gt)},"path":${jsonQuote(path)},"date":${jsonQuote(date)},"reason":${jsonQuote(reason)}}`);
  }
  o += `,"waivers":[${ws.join(",")}]`;

  // What a person may do next, with the pull request's state as the forge cache holds it. The close reads a pull request
  // from the branch into the task's base for every task with a branch, and the needs-consolidation flag as a merge.
  let baseState = branch === "" ? "" : cacheEntry(listing.cache, branch, base).state;
  if (flags.includes("needs-consolidation")) baseState = "merged";
  const rows = await actionsTable(ctx, id, { state: own.state, ci: own.ci, mergeable: own.mergeable, urlState, baseState }, listing);
  const actions = rows.map((r) => `{"id":${jsonQuote(r.id)},"command":${jsonQuote(r.command)},"offered":${r.reason === ""},"reason":${jsonStrOrNull(r.reason)}}`);
  return `${o},"actions":[${actions.join(",")}]}`;
}

/** `_task_json_one <id>`: one task as `task list --json` lists it, for a write that answers with the task it wrote. */
export async function taskJsonOne(ctx: JigCtx, id: string): Promise<string> {
  return taskJson(ctx, id, await listingRead(ctx, [id]));
}

/** The task `task new --json` answers with: as listed, with nothing read that a task just filed cannot have. */
export async function taskJsonFiled(ctx: JigCtx, id: string): Promise<string> {
  return taskJson(ctx, id, await filedListing(ctx));
}

/** `jig task list [--all] [--status <status>] [--goals] --json`: the envelope's data. */
export async function taskListJson(ctx: JigCtx, args: readonly string[]): Promise<string> {
  const p = parseList(args.filter((a) => a !== "--json"));
  const sel = selectTasks(ctx, p.all, p.status);
  const listing = await listingRead(ctx, sel.ids);
  const rows: string[] = [];
  for (const [i, json] of (await inOrder(sel.ids, (id) => taskJson(ctx, id, listing))).entries()) rows.push(`${sel.ids[i] as string}\t${json}`);
  const sorted = sortBytes(rows).map((r) => r.slice(r.indexOf("\t") + 1));
  const run = lastRun(ctx);
  const hk = run === undefined ? "null" : `{"ran_at":${jsonQuote(run.at)},"forge":${jsonStrOrNull(run.forge === "-" ? "" : run.forge)}}`;
  return `{"tasks":[${sorted.join(",")}],"hidden":${sel.hidden},"archived":${sel.archived},"housekeeping":${hk}}\n`;
}
