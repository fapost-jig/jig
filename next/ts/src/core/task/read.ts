// The readers at the head of scripts/lib/task.sh that the read commands of `jig task` share: the validators, the path of
// a task's workspace with bash's refusals, and the route depth (`_task_route_depth`).

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { cfg } from "../storage/config.ts";
import { isFile } from "../storage/taskfiles.ts";
import { paths } from "../os/paths.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";

/** `_task_valid_class`. */
export function validClass(v: string): boolean {
  return v === "T0" || v === "T1" || v === "T2" || v === "T3" || v === "T4";
}

/** `_task_valid_status`. */
export function validStatus(v: string): boolean {
  return ["active", "ready", "consolidated", "abandoned", "archived"].includes(v);
}

/** `task_dir_v` without the refusal: the path of a task's workspace, for an id already known to be valid. */
export function workspaceDir(ctx: Pick<JigCtx, "root">, id: string): string {
  return paths.join(ctx.root, ".ai", "workspace", "tasks", id);
}

/**
 * `[ -f "$(task_dir "$id")/state" ] || jig_die "<cmd>: unknown task: <id>"`. An invalid id is refused by `task_dir`; where
 * bash asks inside a test (`changes`, `route`), the refusal ends only the command substitution, so the
 * unknown-task refusal follows it on stderr; where it assigns the path (`show`, `findings`), the refusal ends the command.
 */
export function requireTask(ctx: Pick<JigCtx, "root">, id: string, cmd: string, err?: (t: string) => void): string {
  if (!validTaskId(id)) {
    if (err === undefined) throw die(`invalid task id: ${id}`);
    err(`jig: error: invalid task id: ${id}\n`);
    throw die(`${cmd}: unknown task: ${id}`);
  }
  const dir = workspaceDir(ctx, id);
  if (!isFile(paths.join(dir, "state"))) throw die(`${cmd}: unknown task: ${id}`);
  return dir;
}

/** `task_state_get`: the value of `key`, empty when the task or the key has none. */
export function stateGet(ctx: Pick<JigCtx, "root">, id: string, key: string): string {
  return readStateValue(ctx, id, key) ?? "";
}

/**
 * One `executor.*` setting of a task, and where it came from: frozen in the task at start (`executor_<field>`, its source
 * `executor_<field>_source`, else `task`), and for an empty value of a source `task` the clone's setting. `jig task route`, the
 * check of who signed a review and the metrics read it here, so they cannot differ.
 */
export function executorSetting(ctx: JigCtx, id: string, field: "implement_runtime" | "review_runtime" | "implement_model" | "review_model"): { value: string; source: string } {
  let value = stateGet(ctx, id, `executor_${field}`);
  let source = stateGet(ctx, id, `executor_${field}_source`);
  if (source === "") source = "task";
  if (value === "" && source === "task") {
    value = cfg(ctx, ctx.keys, `executor.${field}`, "");
    source = "local config";
  }
  return { value, source };
}

/** `_cfg_route_depth`. */
function depthWord(v: string): boolean {
  return v === "full" || v === "lean";
}

/** `_task_route_depth <id>`: the depth and where it came from, `task` or `route.depth`; an invalid value reads as `full`. */
export function routeDepth(ctx: JigCtx, id: string): { depth: string; source: string } {
  const setting = cfg(ctx, ctx.keys, "route.depth", "full");
  const own = stateGet(ctx, id, "route_depth");
  if (own === "hotfix") {
    // The hotfix route stops at T2: a hand-edited T3/T4 task reads as full, as an invalid depth does.
    const cls = stateGet(ctx, id, "class");
    return { depth: cls === "T3" || cls === "T4" ? "full" : "hotfix", source: "task" };
  }
  if (depthWord(own)) return { depth: own, source: "task" };
  if (depthWord(setting)) return { depth: setting, source: "route.depth" };
  return { depth: "full", source: "route.depth" };
}

/** `_cfg_agent_git_level`. */
export function gitLevel(v: string): boolean {
  return ["none", "commit", "push", "pr", "merge"].includes(v);
}

/** A usage refusal as `jig_die "$(_task_usage <sub>)"` prints it: the usage text without its trailing newline. */
export function usageError(text: string): JigError {
  return die(text.replace(/\n+$/, ""));
}
