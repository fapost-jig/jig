// `jig measure` (cmd_measure in scripts/lib/measure.sh): knowledge quality, process weight and the size of the change each
// class produced. Every number is derived from what already outlives a task — knowledge frontmatter, task state, git
// history and the purge lines of the housekeeping log — and nothing is stored (ADR-0027). The three knowledge numbers are
// read off the summary lines of `knowledge check`, `stale` and `paths`, never recomputed, so the two commands cannot disagree.

import type { JigCtx, Output } from "../context.ts";
import { JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { knowledgeCheck } from "../knowledge/check.ts";
import { knowledgePaths } from "../knowledge/paths.ts";
import { knowledgeStale } from "../knowledge/stale.ts";
import { proposedCount } from "../status/counts.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { readHousekeepingLog } from "../storage/taskfiles.ts";
import { changeSize } from "./change.ts";
import { lowerMedian } from "./stats.ts";

/**
 * `_measure_num <text> <prefix> <n>`: the n-th number of the lines of `text` that start with `prefix` (the prefix taken
 * off), counted across them all as `tr -cs '0-9' ' '` joins them; 0 when there is none.
 */
export function measureNum(textIn: string, prefix: string, n: number): number {
  const rest = textIn
    .split("\n")
    .filter((l) => l.startsWith(prefix))
    .map((l) => l.slice(prefix.length));
  const nums = rest.join("\n").match(/[0-9]+/g) ?? [];
  const v = nums[n - 1];
  return v === undefined ? 0 : Number(v);
}

export { lowerMedian };

/** `_measure_floor_days`: whole days, rounded towards minus infinity. */
export function floorDays(seconds: number): number {
  return Math.floor(seconds / 86400);
}

/** One output of a knowledge report: stdout kept, stderr passed on, a refusal printed as bash's `$(...)` would show it. */
async function captured(err: (t: string) => void, run: (out: Output) => Promise<unknown>): Promise<string> {
  let kept = "";
  const out: Output = { out: (t) => (kept += t), err };
  try {
    await run(out);
  } catch (e) {
    const message = e instanceof JigError || e instanceof Error ? e.message : String(e);
    err(`jig: error: ${message}\n`);
  }
  return kept;
}

/** `_measure_knowledge`. */
async function knowledgeLines(ctx: JigCtx, err: (t: string) => void): Promise<string[]> {
  const check = await captured(err, (o) => knowledgeCheck(ctx, [], o));
  const stale = await captured(err, (o) => knowledgeStale(ctx, false, o));
  const paths = await captured(err, (o) => knowledgePaths(ctx, { task: "", filesArg: "", haveFiles: false, filesStdin: false }, () => Promise.resolve(""), o));
  const c = (i: number): number => measureNum(check, "knowledge check: ", i);
  const s = (i: number): number => measureNum(stale, "knowledge stale: ", i);
  const p = (i: number): number => measureNum(paths, "knowledge paths: ", i);
  const proposals = await proposedCount(ctx);
  return [
    `knowledge:  ${c(1)} documents, ${c(2)} invalid, ${c(3)} warnings`,
    `            ${s(1)} with paths, ${s(2)} stale, ${s(3)} unreviewed, ${s(4)} orphaned, ${s(5)} planned`,
    `            ${p(1)} uncovered directories, ${p(2)} unmatched globs, ${proposals} proposals awaiting decision`,
  ];
}

interface TaskRow {
  readonly id: string;
  readonly cls: string;
  readonly status: string;
  readonly origin: "live" | "purged";
}

/** `_measure_collect_tasks`: every live workspace, and every purge record of an id no live workspace holds. */
function collectTasks(ctx: JigCtx): TaskRow[] {
  const rows: TaskRow[] = [];
  const live = new Set<string>();
  for (const id of taskIdsWithState(ctx)) {
    live.add(id);
    rows.push({
      id,
      cls: readStateValue(ctx, id, "class") || "unclassified",
      status: readStateValue(ctx, id, "status") || "unknown",
      origin: "live",
    });
  }
  const log = readHousekeepingLog(ctx);
  if (log !== undefined) {
    for (const line of log.split("\n")) {
      if (!/(^| )action=purge( |$)/.test(line)) continue;
      let id = "";
      let cls = "unclassified";
      let status = "unknown";
      for (const f of line.split(/[ \t]+/)) {
        if (f.startsWith("task=")) id = f.slice(5);
        else if (f.startsWith("class=")) cls = f.slice(6);
        else if (f.startsWith("status=")) status = f.slice(7);
      }
      if (id !== "" && !live.has(id)) rows.push({ id, cls, status, origin: "purged" });
    }
  }
  return rows;
}

/** `_measure_process`. */
function processLines(rows: readonly TaskRow[]): string[] {
  if (rows.length === 0) return ["process:    no task workspaces and no purge records"];
  const count = (f: (r: TaskRow) => boolean): number => rows.filter(f).length;
  const cls = (c: string): number => count((r) => r.cls === c);
  const st = (s: string): number => count((r) => r.status === s);
  const known = ["active", "ready", "consolidated", "abandoned", "archived"].reduce((a, s) => a + st(s), 0);
  return [
    `process:    ${rows.length} tasks (${count((r) => r.origin === "live")} live, ${count((r) => r.origin === "purged")} recorded at purge)`,
    `            class: T0 ${cls("T0")}, T1 ${cls("T1")}, T2 ${cls("T2")}, T3 ${cls("T3")}, T4 ${cls("T4")}, unclassified ${cls("unclassified")}`,
    `            outcome: consolidated ${st("consolidated")}, abandoned ${st("abandoned")}, archived ${st("archived")}, active ${st("active")}, ready ${st("ready")}, other ${rows.length - known}`,
  ];
}

interface Size {
  readonly cls: string;
  readonly commits: number;
  readonly files: number;
  readonly lines: number;
  readonly days: number;
}

async function gitOut(ctx: JigCtx, args: readonly string[]): Promise<{ ok: boolean; out: string }> {
  const r = await git(ctx, ctx.root, args);
  return { ok: r.code === 0, out: text(r.stdout) };
}

/** `_measure_change`: the size of the change of every live task with a fork point and a branch that still exists. */
async function changeLines(ctx: JigCtx, total: number): Promise<string[]> {
  const sizes: Size[] = [];
  for (const id of taskIdsWithState(ctx)) {
    const base = readStateValue(ctx, id, "base_commit") ?? "";
    const branch = readStateValue(ctx, id, "branch") ?? "";
    const size = await changeSize(ctx, base, branch);
    if (size === undefined) continue;
    const cls = readStateValue(ctx, id, "class") || "unclassified";
    const tip = `refs/heads/${branch}`;
    const lines = size.added + size.deleted;
    const { commits, files } = size;
    const fork = Number((await gitOut(ctx, ["log", "-1", "--format=%ct", base])).out.trim() || "0");
    const at = Number((await gitOut(ctx, ["log", "-1", "--format=%ct", tip])).out.trim() || "0");
    sizes.push({ cls, commits, files, lines, days: floorDays(at - fork) });
  }
  const out = [`change:     measurable for ${sizes.length} of ${total} tasks (needs base_commit and a live branch)`];
  for (const cls of ["T0", "T1", "T2", "T3", "T4", "unclassified"]) {
    const sub = sizes.filter((s) => s.cls === cls);
    if (sub.length === 0) continue;
    const m = (f: (s: Size) => number): number => lowerMedian(sub.map(f));
    out.push(
      `            ${cls}: ${sub.length} task(s), median ${m((s) => s.commits)} commits, ${m((s) => s.files)} files, ${m((s) => s.lines)} lines, ${m((s) => s.days)}d fork to tip`,
    );
  }
  return out;
}

/** `jig measure`: the report's lines, stderr of the knowledge reports passed to `err`. */
export async function measure(ctx: JigCtx, err: (t: string) => void): Promise<string> {
  const lines = await knowledgeLines(ctx, err);
  const rows = collectTasks(ctx);
  lines.push(...processLines(rows));
  lines.push(...(await changeLines(ctx, rows.length)));
  lines.push("blind spots: stage timing, sessions and token cost are in jig metrics, in Claude Code only (tokens also for autopilot runs in Codex, unpriced); outside an autopilot run, plan and design have no stage mark of their own and count in the stage before them");
  return `${lines.join("\n")}\n`;
}
