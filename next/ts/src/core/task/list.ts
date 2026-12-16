// `jig task list` as text (`_task_list_run`, `_task_list_select` of scripts/lib/task.sh): one line per task with its
// class, status, branch and the worktree it is checked out in, its base where it is not the project's, a pause, where it
// waits at the staging branch, its archive and merge links, and with `--goals` its goal. The `--json` form is json.ts.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { inOrder } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { readText } from "../storage/taskfiles.ts";
import { cfg } from "../storage/config.ts";
import { sortBytes } from "../storage/bytes.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { taskGoal } from "../queue/facts.ts";
import { parkedRead } from "../staging/parked.ts";
import { uncommitted, worktrees } from "../status/world.ts";
import { stateGet, validStatus, workspaceDir } from "./read.ts";

interface ListArgs {
  readonly all: boolean;
  readonly status: string;
  readonly goals: boolean;
}

export function parseList(args: readonly string[]): ListArgs {
  let all = false;
  let status = "";
  let goals = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--all") all = true;
    else if (a === "--goals") goals = true;
    else if (a === "--status") {
      if (i + 1 >= args.length) throw new JigError("usage", "task list: --status requires a value");
      const v = args[i + 1] as string;
      if (!validStatus(v)) throw new JigError("usage", `task list: invalid status: ${v}`);
      status = v;
      i++;
    } else throw new JigError("usage", `task list: unknown argument: ${a}`);
  }
  return { all, status, goals };
}

/** `_task_list_select`: the ids shown, how many finished or archived tasks were left out, and how many of those were archived. */
export function selectTasks(ctx: JigCtx, all: boolean, want: string): { ids: string[]; hidden: number; archived: number } {
  const ids: string[] = [];
  let hidden = 0;
  let archived = 0;
  for (const id of taskIdsWithState(ctx)) {
    const status = stateGet(ctx, id, "status");
    if (want !== "") {
      if (status !== want) continue;
    } else if (!all && status !== "active" && status !== "ready") {
      hidden++;
      if (status === "archived") archived++;
      continue;
    }
    ids.push(id);
  }
  return { ids, hidden, archived };
}

/** `jig task list [--all] [--status <status>] [--goals]`, the text form. */
export async function taskList(ctx: JigCtx, args: readonly string[]): Promise<string> {
  const p = parseList(args);
  const sel = selectTasks(ctx, p.all, p.status);
  const parked = await parkedRead(ctx, sel.ids);
  const hidden = sel.hidden - sel.archived;
  const archived = sel.archived;
  const wts = await worktrees(ctx);
  const defaultBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const rows: string[] = [];
  // Each task's worktree is asked of git side by side for its uncommitted count; the rows are built in the order of the ids.
  const where = await inOrder(sel.ids, async (id) => {
    const branch = stateGet(ctx, id, "branch");
    const wt = branch === "" ? "" : (wts.get(branch) ?? "");
    return { wt, dirty: wt === "" ? 0 : await uncommitted(ctx, wt) };
  });
  for (const [at, id] of sel.ids.entries()) {
    const g = (k: string): string => stateGet(ctx, id, k);
    const cls = g("class") === "" ? "-" : g("class");
    const status = g("status");
    let line = `${id} class=${cls} status=${status}`;
    if (g("issue") !== "") line += ` issue=${g("issue")}`;
    const branch = g("branch");
    if (branch !== "") {
      line += ` branch=${branch}`;
      const w = where[at];
      if (w !== undefined && w.wt !== "") line += ` worktree=${w.wt} uncommitted=${w.dirty}`;
    } else line += " not-started";
    const base = g("base_branch");
    if (base !== "" && base !== defaultBase) line += ` base=${base}`;
    if (g("paused") === "true") line += " paused";
    const pk = parked.get(id);
    if (pk !== undefined) line += ` parked=${pk.reason}${pk.hint === "landing" ? ",landing" : ""}`;
    if (status === "archived") line += ` archived_at=${g("archived_at")} archived_reason=${g("archived_reason")}`;
    for (const key of ["absorbed_into", "absorbs", "absorbs_partly", "partly_in"]) {
      if (g(key) !== "") line += ` ${key}=${g(key)}`;
    }
    if (p.goals) line += `\u001fgoal: ${taskGoal(readText(paths.join(workspaceDir(ctx, id), "task.md")))}`;
    rows.push(line);
  }
  let out = "";
  if (rows.length === 0) {
    if (hidden > 0) out += `no live tasks (${hidden} finished; jig task list --all)\n`;
    else if (archived === 0) out += "no tasks\n";
    else out += "no live tasks\n";
    if (archived > 0) out += `archived: ${archived} (jig task list --status archived)\n`;
    return out;
  }
  for (const row of sortBytes(rows)) {
    const f = row.split("\u001f");
    out += `${f[0] as string}\n`;
    if (f.length > 1) out += `  ${f[1] as string}\n`;
  }
  if (hidden > 0) out += `(${hidden} finished; jig task list --all)\n`;
  if (archived > 0) out += `archived: ${archived} (jig task list --status archived)\n`;
  return out;
}
