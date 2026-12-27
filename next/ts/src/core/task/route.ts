// `jig task route <id>` (`task_route` of scripts/lib/task.sh): the task's class, depth and route for the skills to name,
// with the git level its autopilot ships at, the executors and delegates its stages go to, and a lowered class.

import type { JigCtx } from "../context.ts";
import { cfg } from "../storage/config.ts";
import { stagingInUse } from "../staging/parked.ts";
import { isAdopted } from "./adopted.ts";
import { taskBase } from "./current.ts";
import { executorSetting, gitLevel, requireTask, routeDepth, stateGet, usageError, validClass } from "./read.ts";
import { taskUsage } from "./usage.ts";

/** `_task_route_stages`: the one table of routes the scripts hold. */
export function routeStages(cls: string, depth: string): string {
  // The hotfix route stops at T2: it drops the plan and the review; a T3/T4 keeps its full route.
  if (depth === "hotfix" && cls === "T2") return "analyze, implement, verify, consolidate";
  switch (cls) {
    case "T0":
      return "implement, verify, consolidate";
    case "T1":
      return "analyze, implement, verify, consolidate";
    case "T2":
      return depth === "lean" ? "analyze, implement, review, verify, consolidate" : "analyze, plan, implement, review, verify, consolidate";
    case "T3":
      return "discover, design, human gate, implement, architecture review, verify, consolidate";
    case "T4":
      return "discover, specify, alternatives, design, human gate, implement, independent review, verify, consolidate";
    default:
      return "";
  }
}

/** `_task_route_lean_note`. */
export function leanNote(cls: string): string {
  switch (cls) {
    case "T0":
      return "nothing to trim at T0";
    case "T1":
      return "the analysis is a few lines in task.md, not a document of its own";
    case "T2":
      return "the plan is part of the analysis; one review round: a P0/P1 is fixed and re-reviewed; a P2 is fixed in the same pass only when cheap, else deferred; a P3 is always deferred";
    default:
      return "the gate, the architecture review and verify are unchanged; one review round: a P0/P1 is fixed and re-reviewed; a P2 is fixed in the same pass only when cheap, else deferred; a P3 is always deferred";
  }
}

/** The `hotfix:` line of `jig task route`: what the hotfix route drops and what it keeps. */
export function hotfixNote(): string {
  return "no plan and no review; the bug's test is named in a \"What can break\" table and need not be seen red, only passing under jig verify --files; CI before a merge is never skipped; autopilot starts no other task while it is live";
}

/**
 * `_task_ships_to_staging`: 0 when the task's pull request goes into the staging branch as far as local reads tell, 2
 * when it is not known (a `pr_url` an older Jig recorded without `pr_into`), 1 when it does not.
 */
async function shipsToStaging(ctx: JigCtx, id: string): Promise<0 | 1 | 2> {
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return 1;
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return 1;
  // A round on an existing branch ships into the pull request that branch has: staging only when it was recorded to go there.
  if (isAdopted(ctx, id)) return stateGet(ctx, id, "pr_into") === staging ? 0 : 1;
  if (taskBase(ctx, id) !== cfg(ctx, ctx.keys, "git.base_branch", "main")) return 1;
  const into = stateGet(ctx, id, "pr_into");
  if (into === "") return stateGet(ctx, id, "pr_url") === "" ? 0 : 2;
  return into === staging ? 0 : 1;
}

/** `_task_git_level_rank_v`. */
function rank(level: string): number {
  const i = ["none", "commit", "push", "pr"].indexOf(level);
  return i < 0 ? 4 : i;
}

/** `_task_ship_git_v`'s key: which setting the git level of a ship of this task comes from; <runOver>: once its run has ended. */
async function shipGitKey(ctx: JigCtx, id: string, scope: "task" | "base" = "task", runOver = false): Promise<string> {
  const run = runOver ? "" : stateGet(ctx, id, "autopilot");
  const auto = run === "on" || (run === "stopped" && stateGet(ctx, id, "autopilot_mode") === "unattended");
  if (auto && cfg(ctx, ctx.keys, "autopilot.git", "") !== "") return "autopilot.git";
  const value = cfg(ctx, ctx.keys, "agent.git_staging", "");
  // A pull request into the base branch (`base`, `task merge-pr`) is agent.git's, whatever the staging level says.
  if (value !== "" && scope !== "base") {
    const into = await shipsToStaging(ctx, id);
    if (into === 0) return "agent.git_staging";
    if (into === 2) {
      const g = cfg(ctx, ctx.keys, "agent.git", "none");
      if (!gitLevel(value)) return "agent.git_staging";
      if (!gitLevel(g)) return "agent.git";
      return rank(g) < rank(value) ? "agent.git" : "agent.git_staging";
    }
  }
  return "agent.git";
}

/**
 * `_task_ship_git_v <id>`: the git level a ship of this task runs at and the setting it comes from; `ok` false when the
 * level is not one of none|commit|push|pr|merge (an invalid `agent.git_staging` never falls back to `agent.git`).
 * <runOver>: the level that answers once the task's autopilot run has ended.
 */
export async function shipGit(ctx: JigCtx, id: string, scope: "task" | "base" = "task", runOver = false): Promise<{ level: string; key: string; ok: boolean }> {
  const key = await shipGitKey(ctx, id, scope, runOver);
  const level = cfg(ctx, ctx.keys, key, key === "agent.git" ? "none" : "");
  return { level, key, ok: gitLevel(level) };
}

/** `_task_autopilot_git_line <id>`: the level an autopilot run ships at, and on the staging flow the level it lands there at. */
export async function autopilotGitLines(ctx: JigCtx, id: string): Promise<string> {
  const own = cfg(ctx, ctx.keys, "autopilot.git", "");
  const [level, key] = own !== "" ? [own, "autopilot.git"] : [cfg(ctx, ctx.keys, "agent.git", "none"), "agent.git"];
  let out = gitLevel(level) ? `autopilot git: ${level} (${key})\n` : `autopilot git: invalid ${key} ${level} (expected none|commit|push|pr|merge)\n`;
  if (key === "autopilot.git") return out;
  const value = cfg(ctx, ctx.keys, "agent.git_staging", "");
  if (value === "") return out;
  const to = await shipsToStaging(ctx, id);
  if (to === 1) return out;
  if (to === 2 && (await shipGitKey(ctx, id)) !== "agent.git_staging") return out;
  const staging = cfg(ctx, ctx.keys, "git.staging_branch", "");
  out += gitLevel(value)
    ? `autopilot git on ${staging}: ${value} (agent.git_staging)\n`
    : `autopilot git on ${staging}: invalid agent.git_staging ${value} (expected none|commit|push|pr|merge)\n`;
  return out;
}

/** One stage's executor and its model (`_task_route_delegates`): frozen in the task at start, else the clone's setting. */
function executorLines(ctx: JigCtx, id: string, stage: "implement" | "review"): string {
  let out = "";
  const runtime = executorSetting(ctx, id, `${stage}_runtime`);
  if (runtime.value !== "") {
    out += `executor: ${stage} -> ${runtime.value} (executor.${stage}_runtime; ${runtime.source})\n`;
    const model = executorSetting(ctx, id, `${stage}_model`);
    if (model.value !== "") out += `executor model: ${stage} -> ${model.value} (executor.${stage}_model; ${model.source})\n`;
  }
  for (const rt of ["claude", "codex"]) {
    const model = cfg(ctx, ctx.keys, `${rt}.${stage}_model`, "");
    if (model !== "") out += `delegate: ${stage} -> ${model} (${rt}.${stage}_model)\n`;
  }
  return out;
}

/** `jig task route <id>`. */
export async function taskRoute(ctx: JigCtx, args: readonly string[], err: (t: string) => void): Promise<string> {
  if (args.length !== 1) throw usageError(taskUsage("route") as string);
  const id = args[0] as string;
  requireTask(ctx, id, "task route", err);
  const cls = stateGet(ctx, id, "class");
  const { depth, source } = routeDepth(ctx, id);
  let out = `class: ${cls === "" ? "-" : cls}\n`;
  out += `depth: ${depth} (${source})\n`;
  const setup = stateGet(ctx, id, "setup");
  if (setup !== "" && setup !== "ok") {
    out += `setup: ${setup} — the worktree is not finished; fix worktree.setup and run jig task bootstrap ${id}\n`;
  }
  if (!validClass(cls)) return `${out}route: none until the task is classified (jig task set ${id} class Tn)\n`;
  out += `route: ${routeStages(cls, depth)}\n`;
  if (depth === "lean") out += `lean: ${leanNote(cls)}\n`;
  if (depth === "hotfix") out += `hotfix: ${hotfixNote()}\n`;
  out += `never trimmed: tests on changed files, CI before a merge, consolidation${depth === "hotfix" ? ", the bug's test" : ""}\n`;
  out += await autopilotGitLines(ctx, id);
  out += executorLines(ctx, id, "implement");
  // A T2 hotfix has no review stage to hand to anyone.
  if ((cls === "T2" && depth !== "hotfix") || cls === "T3" || cls === "T4") out += executorLines(ctx, id, "review");
  const from = stateGet(ctx, id, "class_lowered_from");
  if (from !== "") out += `lowered: from ${from}: ${stateGet(ctx, id, "class_lowered_reason")}\n`;
  return out;
}
