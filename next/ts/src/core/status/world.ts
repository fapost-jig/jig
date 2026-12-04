// What `jig status` reads about the tasks of a checkout (`_status_task_rows`, `_status_live_collect`, `_status_rec`,
// `_status_current_task` of scripts/lib/status.sh), and the refusal of what the port does not draw yet.
//
// The port covers the plain report and the status page of a checkout whose tasks are worked by hand on the direct
// flow. A world that holds anything it cannot draw yet — an autopilot run, a review receipt, the staging flow, a
// housekeeping result, the forge cache — is refused by name ("not ported to TypeScript yet"); a redraw of the page then
// leaves the page as it is, never draws a wrong one.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { git } from "../exec.ts";
import { outputLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDir, readText, physicalDir } from "../storage/status.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { currentTask } from "../task/current.ts";

/** The refusal of a part of `jig status` the port does not do yet. */
export function notPorted(what: string): JigError {
  return new JigError("failed", `status: ${what} is not ported to TypeScript yet; run it with the bash jig`);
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
  /** T3/T4 only, and only when the page asked: the task has a design. */
  readonly design: boolean;
}

export interface Live {
  readonly tasks: readonly LiveTask[];
  readonly finished: number;
  readonly archived: readonly string[];
  readonly defaultBase: string;
}

/** The task states of the checkout's workspace, in the shell's glob order (bytes). */
function stateDirs(root: string): string[] {
  const dir = paths.join(root, ".ai", "workspace", "tasks");
  const names = readDir(dir) ?? [];
  return names
    .filter((n) => isFile(paths.join(dir, n, "state")))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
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

/** `_cfg_route_depth`. */
function depthWord(v: string): boolean {
  return v === "full" || v === "lean";
}

/**
 * `_status_live_collect [page]`. A live task the port cannot draw is refused: an autopilot run, a review receipt; with
 * `page`, a pull request jig opened (its attention item reads the forge cache).
 */
export async function collectLive(ctx: JigCtx, page: boolean): Promise<Live> {
  const tasks: LiveTask[] = [];
  let finished = 0;
  const archived: string[] = [];
  const wts = await worktrees(ctx);
  const defaultBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const setting = cfg(ctx, ctx.keys, "route.depth", "");
  const tasksDir = paths.join(ctx.root, ".ai", "workspace", "tasks");
  for (const dir of stateDirs(ctx.root)) {
    const v = stateKeys(readText(paths.join(tasksDir, dir, "state")) ?? "");
    const g = (k: string): string => v.get(k) ?? "";
    const id = g("task_id");
    const status = g("status");
    if (status === "archived") {
      archived.push(id);
      continue;
    }
    if (status !== "active" && status !== "ready") {
      finished++;
      continue;
    }
    if (g("autopilot") !== "") throw notPorted("a task with an autopilot run");
    const wsDir = paths.join(tasksDir, id);
    if (validTaskId(id) && isFile(paths.join(wsDir, "receipt"))) throw notPorted("a task's review receipt");
    if (page && g("pr_url") !== "") throw notPorted("a pull request jig opened, on the status page");
    const cls = g("class");
    const design = (cls === "T3" || cls === "T4") && validTaskId(id) && isFile(paths.join(wsDir, "design.md"));
    if (page && design) throw notPorted("a design at its gate, on the status page");
    const branch = g("branch");
    const wt = branch === "" ? "" : (wts.get(branch) ?? "");
    const own = g("route_depth");
    const depth = depthWord(own) ? own : depthWord(setting) ? setting : "full";
    tasks.push({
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
      receipt: cls === "T4" ? "receipt: none (required for T4)" : "receipt: none",
      depth,
      lowered: g("class_lowered_from"),
      issue: g("issue"),
      setup: g("setup"),
      ooo: g("out_of_order_over"),
      oooReason: g("out_of_order_reason"),
      design,
    });
  }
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

/** `_task_blocking_findings`: the P0 and P1 findings still open or fixed, `<id> <severity> <state> <location>` each. */
export function blockingFindings(ctx: JigCtx, id: string): string[] {
  if (!validTaskId(id)) return [];
  const text = readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "findings"));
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
