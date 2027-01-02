// What `jig status` reads about the tasks of a checkout (`_status_task_rows`, `_status_live_collect`, `_status_rec`,
// `_status_current_task` of scripts/lib/status.sh), and the refusal of a report that cannot be drawn.
//
// The port covers the plain report, the status page and `--json` of a checkout on either flow: tasks worked by hand or
// on autopilot, their review receipts and their designs at the gate, what the last housekeeping run flagged, what the
// forge cache says of their pull requests, and on the staging flow where each task stands on the staging branch, which
// are parked there and the staging drift report (staging.ts). A report that fails while it is drawn (the installed files
// cannot be hashed) refuses as `ReportRefused`, and every mode refuses alike: nothing on standard output, what git said on
// standard error and then the refusal, exit 1, and a status page that exists is left as it was (none is made). Bash printed
// the lines drawn before the refusal in the plain form and drew `--html` from them; a half report is no report, so the port does not.
// At a terminal the plain report is read back into sections (terminal.ts).

import { unreadLedger } from "../metrics/ledger.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { git, inOrder } from "../exec.ts";
import { outputLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDir, readText, readTextIfThere, physicalDir } from "../storage/status.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { currentTask } from "../task/current.ts";
import { receiptCheck } from "../task/receipt.ts";
import { repairsOf } from "../task/autopilot.ts";
import { gateState } from "../task/show.ts";
import { routeDepth, stateGet } from "../task/read.ts";

/** A refusal that happens while the report is being drawn: no part of the report is shown, only the refusal. */
export class ReportRefused extends JigError {
  /** What the failing command (git) said on its own standard error, which is let through before the refusal. */
  readonly said: string;
  constructor(message: string, said = "") {
    super("failed", message);
    this.said = said;
  }
}

/** One live task (`active` or `ready`), as `_status_rec` reads a `_STATUS_LIVE` record. */
export interface LiveTask {
  readonly id: string;
  readonly cls: string;
  readonly status: string;
  readonly paused: string;
  /** The pause reason, empty unless `paused` is `true`. */
  readonly reason: string;
  readonly branch: string;
  readonly base: string;
  readonly prUrl: string;
  readonly kc: string;
  /** The worktree its branch is checked out in, physical; empty when none. */
  readonly wt: string;
  /** Files waiting in that worktree, as `git status --porcelain` counts them. */
  readonly uncommitted: number;
  /** `task_receipt_check <id> cheap`'s line. */
  readonly receipt: string;
  /** `full` or `lean`. */
  readonly depth: string;
  readonly lowered: string;
  readonly issue: string;
  readonly setup: string;
  readonly ooo: string;
  readonly oooReason: string;
  /** The run's state key: `on`, `stopped`, `done`, or "" for a task that never ran one. */
  readonly autopilot: string;
  /** `_task_autopilot_facts`' fields, or undefined for a task that never ran one. */
  readonly facts: RunFacts | undefined;
  /** `_task_gate_state`, T3/T4 only and only when the page asked; "" otherwise. */
  readonly gate: string;
}

/**
 * `_task_autopilot_facts_v`: the run as data. Every field is the journal's or the state's value, `-` when empty: the
 * state, the repairs, the last stage and its time since the last start or resume, the last stop and its time, the
 * phase, the handover time and the time of an answer nothing resumed yet.
 */
export interface RunFacts {
  readonly state: string;
  readonly repairs: string;
  readonly stage: string;
  readonly stageAt: string;
  readonly stop: string;
  readonly stopAt: string;
  readonly phase: string;
  readonly handover: string;
  readonly answered: string;
}

/** The journal read as the shell's loop reads it: the time, the event, and the text up to the next tab. */
export function autopilotFacts(ctx: JigCtx, id: string): RunFacts | undefined {
  const state = stateGet(ctx, id, "autopilot");
  if (state === "") return undefined;
  let stage = "";
  let stageAt = "";
  let stop = "";
  let stopAt = "";
  const journal = readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "autopilot"));
  if (journal !== undefined) {
    const rows = journal.split("\n");
    if (rows[rows.length - 1] === "") rows.pop();
    for (const row of rows) {
      const f = row.split("\t");
      const at = f[0] ?? "";
      const event = f.length > 1 ? (f[1] as string) : "";
      const text = f.length > 2 ? (f[2] as string) : "";
      if (event === "start" || event === "resume") {
        stage = "";
        stageAt = "";
      } else if (event === "stage") {
        stage = text;
        stageAt = at;
      } else if (event === "stop") {
        stop = text;
        stopAt = at;
      }
    }
  }
  const d = (v: string): string => (v === "" ? "-" : v);
  return {
    state,
    repairs: String(repairsOf(ctx, id)),
    stage: d(stage),
    stageAt: d(stageAt),
    stop: d(stop),
    stopAt: d(stopAt),
    phase: d(stateGet(ctx, id, "autopilot_phase")),
    handover: d(stateGet(ctx, id, "autopilot_handover")),
    answered: d(stateGet(ctx, id, "autopilot_answered")),
  };
}

/** `_task_autopilot_note`: the task line's word for its run, "" for none. */
export function autopilotNote(ctx: JigCtx, id: string): string {
  const run = stateGet(ctx, id, "autopilot");
  if (run === "on") return "autopilot=on";
  if (run === "stopped") return stateGet(ctx, id, "autopilot_answered") !== "" ? "autopilot=answered" : "autopilot=stopped";
  if (run === "done" && stateGet(ctx, id, "autopilot_handover") !== "") return "autopilot=handed-over";
  return "";
}

export interface Live {
  readonly tasks: readonly LiveTask[];
  readonly finished: number;
  readonly archived: readonly string[];
  readonly defaultBase: string;
}

/** The task states of the checkout's workspace, in the shell's glob order: the glob over every task's `state` file sorts whole paths, so `a-b/state` comes before `a/state`. */
function stateDirs(root: string): string[] {
  const dir = paths.join(root, ".ai", "workspace", "tasks");
  const names = readDir(dir) ?? [];
  return names
    .filter((n) => isFile(paths.join(dir, n, "state")))
    .sort((a, b) => Buffer.compare(Buffer.from(`${a}/state`), Buffer.from(`${b}/state`)));
}

/** A state file's keys, the first line of each key winning (`_status_task_rows`' awk). */
export function stateKeys(text: string): Map<string, string> {
  const v = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^([^:]+):/.exec(line);
    if (m === null) continue;
    const k = m[1] as string;
    if (v.has(k)) continue;
    v.set(k, line.slice(m[0].length).replace(/^[ \t\r\n\v\f]*/, ""));
  }
  return v;
}

/** `_task_worktrees`: `<branch> <physical path>` of every worktree but this one, from git's own list. */
export async function worktrees(ctx: JigCtx): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return out;
  const self = physicalDir(ctx.root);
  if (self === undefined) return out;
  const rows: Array<[string, string]> = [];
  let p = "";
  let b = "";
  for (const line of outputLines(r.stdout)) {
    if (line.startsWith("worktree ")) {
      if (p !== "") rows.push([p, b]);
      p = line.slice(9);
      b = "";
    } else if (line.startsWith("branch refs/heads/")) b = line.slice(18);
  }
  if (p !== "") rows.push([p, b]);
  for (const [path, branch] of rows) {
    if (branch === "") continue;
    const phys = physicalDir(paths.fromOs(path));
    if (phys === undefined || phys === self) continue;
    if (!out.has(branch)) out.set(branch, phys);
  }
  return out;
}

/** `_task_worktree_uncommitted_v`. */
export async function uncommitted(ctx: JigCtx, dir: string): Promise<number> {
  const r = await git(ctx, dir, ["status", "--porcelain"]);
  if (r.code !== 0) return 0;
  return outputLines(r.stdout).filter((l) => l !== "").length;
}

/**
 * `_status_live_collect [page]`. With `page`, also the answers only the page shows: the gate of a T3/T4 design. The
 * run's facts are read for every task with a run, where bash reads them for the page and for a stopped run: the same
 * answers.
 */
export async function collectLive(ctx: JigCtx, page: boolean): Promise<Live> {
  let finished = 0;
  const archived: string[] = [];
  const wts = await worktrees(ctx);
  const defaultBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const tasksDir = paths.join(ctx.root, ".ai", "workspace", "tasks");
  const live: Array<(k: string) => string> = [];
  for (const dir of stateDirs(ctx.root)) {
    const v = stateKeys(readText(paths.join(tasksDir, dir, "state")) ?? "");
    const status = v.get("status") ?? "";
    if (status === "archived") {
      archived.push(v.get("task_id") ?? "");
      continue;
    }
    if (status !== "active" && status !== "ready") {
      finished++;
      continue;
    }
    live.push((k) => v.get(k) ?? "");
  }
  // What each live task asks of git runs side by side (the run's limit bounds it); within one task the questions keep their
  // order, since the receipt's throwaway index starts from a copy of the worktree's own, which `status` may refresh.
  const tasks = await inOrder(live, async (g): Promise<LiveTask> => {
    const id = g("task_id");
    const status = g("status");
    const cls = g("class");
    const autopilot = g("autopilot");
    const branch = g("branch");
    const wt = branch === "" ? "" : (wts.get(branch) ?? "");
    const depth = routeDepth(ctx, id).depth;
    return {
      id,
      cls,
      status,
      paused: g("paused"),
      reason: g("paused") === "true" ? g("paused_reason") : "",
      branch,
      base: g("base_branch"),
      prUrl: g("pr_url"),
      kc: g("knowledge_consolidated"),
      wt,
      uncommitted: wt === "" ? 0 : await uncommitted(ctx, wt),
      receipt: (await receiptCheck(ctx, id, true)).line.replace(/\n+$/, ""),
      depth,
      lowered: g("class_lowered_from"),
      issue: g("issue"),
      setup: g("setup"),
      ooo: g("out_of_order_over"),
      oooReason: g("out_of_order_reason"),
      autopilot,
      facts: autopilot === "" ? undefined : autopilotFacts(ctx, id),
      gate: page && (cls === "T3" || cls === "T4") ? await gateState(ctx, id) : "",
    };
  });
  return { tasks, finished, archived, defaultBase };
}

/** `_status_current_task`: the task whose branch is checked out here, `none`, or `ambiguous (a, b)`. */
export async function currentTaskLine(ctx: JigCtx): Promise<string> {
  const c = await currentTask(ctx);
  if (c.kind === "one") return c.id;
  if (c.kind === "none") return "none";
  const ids = c.listing
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.split(/[ \t]+/)[0] ?? "");
  return `ambiguous (${ids.join(", ")})`;
}

/** What the one entry of `blockingFindings` starts with when the ledger cannot be read. */
export const UNREAD_LEDGER = "unreadable";

/** `_task_blocking_findings`: the P0 and P1 findings still open or fixed, `<id> <severity> <state> <location>` each. */
export function blockingFindings(ctx: JigCtx, id: string): string[] {
  if (!validTaskId(id)) return [];
  let text: string | undefined;
  try {
    text = readTextIfThere(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "findings"));
  } catch (e) {
    // Nobody can say that nothing blocks: the gates that ask refuse, and `jig status` shows it.
    return [`${UNREAD_LEDGER} ${unreadLedger(id, e)}`];
  }
  if (text === undefined) return [];
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const f = line.split("\t");
    const sev = f[1] ?? "";
    const st = f[2] ?? "";
    if ((sev === "P0" || sev === "P1") && (st === "open" || st === "fixed")) out.push(`${f[0] ?? ""} ${sev} ${st} ${f[3] ?? ""}`);
  }
  return out;
}

/** `_task_waivers_v`: the task's waivers file, as it is; empty when there is none. */
export function waivers(ctx: JigCtx, id: string): string {
  if (!validTaskId(id)) return "";
  return readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "waivers")) ?? "";
}
