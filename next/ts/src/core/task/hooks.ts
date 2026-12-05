// The project's own scripts at two completion gates of `jig task set` (adr-20261113-a-project-script-can-refuse-a-completion-gate):
// `hooks.ready` (`status ready`) and `hooks.consolidate` (`knowledge_consolidated true`, and a bare triage task's close).
// Ported from scripts/lib/task.sh: `_task_gate_hook_paths`, `_task_gate_hook_problem`, `_task_gate_hook_tree_v`,
// `_task_gate_hooks`, `_task_gate_hook_run`, `_task_gate_hook_tree_print` and `_task_waiver_reason`.
//
// The exit code decides: 0 passes, and what the script printed is shown as a warning; anything else refuses the gate with
// the script's name and output. Each hook is bounded by `hooks.timeout`: one still running at the limit is stopped with its
// whole process tree and refuses like a failing exit. A waiver (`jig task waive`) sets aside one hook's refusal at one gate,
// never the check that a hook changed no file git can see. The keys are project keys only, so a clone cannot switch a
// team's hook off. `hooks.ship` is `task ship`'s (ship.ts), asked after Jig's own gates and the branch.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, runGateHook } from "../exec.ts";
import { baseRef, currentBranch } from "../git/read.ts";
import { durationSeconds } from "../housekeeping/housekeeping.ts";
import { taskWorktrees, worktreeFor } from "../housekeeping/worktree.ts";
import { cfg, cfgList } from "../storage/config.ts";
import { isFile, readText } from "../storage/taskwrite.ts";
import { taskBase } from "./current.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { warn } from "./write.ts";
import type { Say } from "./write.ts";

export type HookGate = "ready" | "consolidate" | "ship";

/** `_task_gate_hook_problem <root> <path>`: why the hook cannot be run from the tree, or "". */
function hookProblem(root: string, p: string): string {
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return "is absolute";
  if (p === ".." || p.startsWith("../") || p.endsWith("/..") || p.includes("/../")) return "leaves the project";
  return isFile(`${root}/${p}`) ? "" : "does not exist";
}

/** `_task_waiver_reason <id> <gate> <path>`: the reason of the waiver of that hook at that gate, or "". */
export function waiverReason(ctx: JigCtx, id: string, gate: string, p: string): string {
  const text = readText(`${workspaceDir(ctx, id)}/waivers`);
  if (text === undefined) return "";
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f[0] === gate && f[1] === p) return f[3] ?? "";
  }
  return "";
}

/**
 * `_task_gate_hook_tree_v`: the tree a hook of the task runs in — this checkout when the task's branch is out here (or the
 * task has no branch), else the worktree that has it out, else "".
 */
async function hookTree(ctx: JigCtx, id: string): Promise<string> {
  const branch = stateGet(ctx, id, "branch");
  if (branch === "" || ((await currentBranch(ctx)) ?? "detached") === branch) return ctx.root;
  return worktreeFor(branch, await taskWorktrees(ctx));
}

/** `_task_gate_hook_tree_print`: what git sees in the tree — HEAD, the status lines and the diff against HEAD. */
async function treePrint(ctx: JigCtx, tree: string): Promise<string> {
  const parts: string[] = [];
  for (const args of [["rev-parse", "HEAD"], ["status", "--porcelain"], ["diff", "HEAD", "--binary"]]) {
    const r = await git(ctx, tree, args);
    parts.push(r.stdout.toString("latin1"));
  }
  return parts.join("\u0000");
}

/** `$(cat file)`: the output without its trailing newlines. */
function chomped(b: Buffer): string {
  return b.toString("utf8").replace(/\n+$/, "");
}

/**
 * `_task_gate_hooks <id> <gate> <command>`: run every hook `hooks.<gate>` names for the task, in the order listed, and
 * refuse as <command> when any refused: each refusal listed with its output, so one run shows them all.
 */
export async function gateHooks(ctx: JigCtx, id: string, gate: HookGate, cmd: string, err: Say): Promise<void> {
  const list = cfgList(ctx, ctx.keys, `hooks.${gate}`).filter((p) => p !== "");
  if (list.length === 0) return;
  const tree = await hookTree(ctx, id);
  if (tree === "") {
    throw die(`${cmd}: hooks.${gate} cannot run: ${stateGet(ctx, id, "branch")} is not checked out in any tree of this repository; check it out, or run from its worktree`);
  }
  const dir = workspaceDir(ctx, id);
  let base = taskBase(ctx, id);
  const ref = await baseRef(ctx, base);
  if (ref !== "") base = ref;
  let limit = cfg(ctx, ctx.keys, "hooks.timeout", "5m");
  let secs: number;
  try {
    secs = durationSeconds(limit);
  } catch {
    warn(err, `${cmd}: hooks.timeout ${limit} is not a duration; using 5m`);
    limit = "5m";
    secs = 300;
  }
  const tmpDir = ctx.env["TMPDIR"] !== undefined && ctx.env["TMPDIR"] !== "" ? ctx.env["TMPDIR"] : "/tmp";
  const before = await treePrint(ctx, tree);
  let refused = "";
  let timedOut = false;
  for (const p of list) {
    const problem = hookProblem(tree, p);
    if (problem !== "") {
      // A path that cannot run is a refusal like a failing exit, and is waived the same way.
      const reason = waiverReason(ctx, id, gate, p);
      if (reason !== "") warn(err, `${cmd}: hook ${p} ${problem} in ${tree}, waived for ${id}: ${reason}`);
      else refused += `\n- hook ${p} ${problem} in ${tree}`;
      continue;
    }
    const r = await runGateHook(p, { cwd: tree, env: { JIG_TASK_ID: id, JIG_TASK_DIR: dir, JIG_GATE: gate, JIG_BASE: base }, tmpDir, timeoutSecs: secs });
    const out = chomped(r.output);
    if (r.code === "timeout") {
      const reason = waiverReason(ctx, id, gate, p);
      if (reason !== "") {
        warn(err, `${cmd}: hook ${p} (hooks.${gate}) did not finish in ${limit} and was stopped, waived for ${id}: ${reason}${out !== "" ? `:\n${out}` : ""}`);
      } else {
        timedOut = true;
        refused += `\n- hook ${p} did not finish in ${limit} and was stopped`;
        if (out !== "") refused += `:\n${out}`;
      }
      continue;
    }
    if (r.code !== 0) {
      // A waived hook has still run, so its output stays in the trace; only its verdict is set aside.
      const reason = waiverReason(ctx, id, gate, p);
      if (reason !== "") {
        warn(err, `${cmd}: hook ${p} (hooks.${gate}) exited ${r.code}, waived for ${id}: ${reason}${out !== "" ? `:\n${out}` : ""}`);
      } else {
        refused += `\n- hook ${p} exited ${r.code}`;
        if (out !== "") refused += `:\n${out}`;
      }
    } else if (out !== "") {
      warn(err, `${cmd}: hook ${p} (hooks.${gate}) passed with output:\n${out}`);
    }
  }
  if (refused !== "" && timedOut) {
    refused += `\na hook that did not finish ran into hooks.timeout (${limit}), which is the hook's limit and not the task's code: fix the hook, or raise hooks.timeout in .ai/config.yaml`;
  }
  if (refused !== "") {
    throw die(`${cmd}: the project's hooks.${gate} refused ${id}:${refused}\na person can waive one for this task, with a reason: jig task waive ${id} ${gate} <path> --reason <text>`);
  }
  // A hook checks; it never writes. What it changed that git can see would reach the commit unreviewed.
  if ((await treePrint(ctx, tree)) !== before) {
    throw die(`${cmd}: the project's hooks.${gate} changed files git can see in ${tree}; a hook only checks: undo its change or keep it as the task's own (and have it reviewed), then retry`);
  }
}
