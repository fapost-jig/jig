// The git level a task's ship uses, and the key it comes from (`_task_ship_git_v`, `_task_ships_to_staging` and
// `_task_git_level_rank_v` of scripts/lib/task.sh; adr-20261114-landing-on-staging-has-its-own-git-level): what the
// status report's git-step card asks. A pull request into the staging branch answers to `agent.git_staging` when this
// clone sets it.

import type { JigCtx } from "../context.ts";
import { agentGitLevel } from "../config/validate.ts";
import { cfg } from "../storage/config.ts";
import { readStateValue } from "../storage/state-read.ts";
import { modeOf } from "../task/autopilot.ts";
import { taskBase } from "../task/current.ts";
import { stagingInUse } from "./parked.ts";

/**
 * `_task_ships_to_staging <id>`: 0 when the task's pull request goes into the staging branch as far as local reads can
 * tell, 1 when it does not, 2 for a pull request of an older Jig whose base nobody recorded.
 */
export async function shipsToStaging(ctx: JigCtx, id: string): Promise<0 | 1 | 2> {
  if (cfg(ctx, ctx.keys, "git.flow", "direct") !== "staging") return 1;
  const staging = await stagingInUse(ctx);
  if (staging === undefined) return 1;
  if (taskBase(ctx, id) !== cfg(ctx, ctx.keys, "git.base_branch", "main")) return 1;
  const into = readStateValue(ctx, id, "pr_into") ?? "";
  if (into === "") return (readStateValue(ctx, id, "pr_url") ?? "") !== "" ? 2 : 0;
  return into === staging ? 0 : 1;
}

/** `_task_git_level_rank_v`. */
function rank(level: string): number {
  return ["none", "commit", "push", "pr"].indexOf(level) >= 0 ? ["none", "commit", "push", "pr"].indexOf(level) : 4;
}

/**
 * `_task_ship_git_v <var> <id>`: the level `task ship` uses for the task and its key, or undefined where bash exits 1
 * (an invalid level).
 */
export async function shipGitLevel(ctx: JigCtx, id: string): Promise<{ level: string; key: string } | undefined> {
  const run = readStateValue(ctx, id, "autopilot") ?? "";
  const auto = run === "on" || (run === "stopped" && modeOf(ctx, id) === "unattended");
  const pick = (level: string, key: string): { level: string; key: string } | undefined => (agentGitLevel(level) ? { level, key } : undefined);
  if (auto) {
    const ap = cfg(ctx, ctx.keys, "autopilot.git", "");
    if (ap !== "") return pick(ap, "autopilot.git");
  }
  const gs = cfg(ctx, ctx.keys, "agent.git_staging", "");
  if (gs !== "") {
    const into = await shipsToStaging(ctx, id);
    if (into === 0) return pick(gs, "agent.git_staging");
    if (into === 2) {
      const g = cfg(ctx, ctx.keys, "agent.git", "none");
      if (!agentGitLevel(gs) || !agentGitLevel(g)) return undefined;
      return rank(g) < rank(gs) ? { level: g, key: "agent.git" } : { level: gs, key: "agent.git_staging" };
    }
  }
  return pick(cfg(ctx, ctx.keys, "agent.git", "none"), "agent.git");
}
