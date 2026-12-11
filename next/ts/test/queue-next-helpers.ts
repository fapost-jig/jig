// Shared by the queue-next-*.test.ts files, which move the scenarios of the v0.51.2 tests/queue.t.sh from the next-task
// section on: `jig queue next` and what moves a task out of, or within, the queue. Two kinds of project: files with a fake
// git (queue-cmd-helpers.ts: a scenario costs no process) and a real git repository (task-helpers.ts: `jig task ...`
// commands and a worktree), where `rjq` runs the queue command with the real git.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { fakeGit } from "./context-helpers.ts";
import type { FakeGitOpts, Result } from "./context-helpers.ts";
import { packageRoot } from "./helpers.ts";
import { NOW, rev } from "./queue-cmd-helpers.ts";
import { jig, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

export { rev };

/** `jig queue <args>` in-process in a project of files, with the fake git given (`git`) and the clock pinned. */
export function fq(dir: string, args: readonly string[], env: Record<string, string> = {}, git?: FakeGitOpts): Promise<Result> {
  let out = "";
  let err = "";
  const exec: ExecFn = fakeGit(dir, git).exec;
  return run({
    argv: ["queue", ...args],
    env: { HOME: dir, JIG_NOW: String(NOW), ...env },
    cwd: dir,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec,
    io: { out: (x) => (out += x), err: (x) => (err += x) },
  }).then((code) => ({ code, out, err }));
}

/** A queue command that must succeed quietly (a project of files); its stdout. */
export async function fok(dir: string, args: readonly string[], env: Record<string, string> = {}, git?: FakeGitOpts): Promise<string> {
  const r = await fq(dir, args, env, git);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.err, "");
  return r.out;
}

/** `jig <args>` in a real-git project that must succeed; stdout and stderr. */
export async function rj(dir: string, args: readonly string[], env: Record<string, string> = {}): Promise<{ out: string; err: string }> {
  const r = await jig(dir, args, { env });
  assert.equal(r.code, 0, `jig ${args.join(" ")}: ${r.err}${r.out}`);
  return { out: r.out, err: r.err };
}

/** A queue write in a real-git project; it must succeed. */
export async function rq(dir: string, ...args: string[]): Promise<void> {
  await rj(dir, ["queue", ...args]);
}

/** `_qn_task <id> <started|new> [status] [key:value...]`: a filed task, started (a branch and a base commit) or not, in the status. */
export function qtask(dir: string, id: string, started: "new" | "started", status = "active", extra: Record<string, string> = {}): void {
  const state: Record<string, string> = { task_id: id };
  if (started === "started") state["branch"] = `task/${id}`;
  state["status"] = status;
  state["knowledge_consolidated"] = status === "consolidated" ? "true" : "false";
  state["created_at"] = "2026-11-27";
  state["updated_at"] = "2026-11-27";
  Object.assign(state, extra);
  if (started === "started" && state["base_commit"] === undefined) state["base_commit"] = "abc123";
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(state).map(([k, v]) => `${k}: ${v}\n`).join(""));
  // a task.md that is there stays (a link to a spec)
  if (!fs.existsSync(path.join(dir, `.ai/workspace/tasks/${id}/task.md`))) writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** `_qn_hk <task> <remote>`: the newest housekeeping run saw the task with that remote; one run for all the calls of a test. */
export function hk(dir: string, id: string, remote: string): void {
  const file = path.join(dir, ".ai/runtime/housekeeping.log");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, "--- run 2026-10-21T10:00:00Z forge=none\n");
  fs.appendFileSync(file, `2026-10-21T10:00:01Z task=${id} status=active remote=${remote} via=ancestry action=preserve\n`);
}

/** `_qb_brief <id> <stub|goal|none>`: task.md with no goal (the heading and the template's comment), with one, or with no `## Goal` heading. */
export function brief(dir: string, id: string, kind: "stub" | "goal" | "none"): void {
  const text =
    kind === "stub"
      ? `# ${id}\n\n## Goal\n\n<!-- One paragraph: what must be true when this task is done. -->\n\n## Scope\n`
      : kind === "goal"
        ? `# ${id}\n\n## Goal\n\nDo the thing.\n\n## Scope\n`
        : `# ${id}\n\nNotes without a goal heading.\n`;
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, text);
}

/** `_qr_run`: a started task whose autopilot run is stopped and was answered at `ans`; queued with `pri` unless `-`; its journal ends with a stop at `stop` unless `-`. */
export async function answeredRun(dir: string, id: string, pri: string, stop: string, ans = "2026-11-14T11:00:00Z", fake = true, runner?: (args: string[]) => Promise<void>): Promise<void> {
  qtask(dir, id, "started", "active", { autopilot: "stopped", autopilot_answered: ans });
  if (stop !== "-") writeFile(dir, `.ai/workspace/tasks/${id}/autopilot`, `2026-11-14T05:00:00Z\tstart\tgo\n${stop}\tstop\tneeds a person\n`);
  if (pri !== "-") {
    if (fake) await fok(dir, ["set", id, "--priority", pri]);
    else await runner?.(["set", id, "--priority", pri]);
  }
}

/** The text of `jig queue next` (a project of files); it must succeed. */
export async function nextText(dir: string, env: Record<string, string> = {}, git?: FakeGitOpts): Promise<string> {
  const r = await fq(dir, ["next"], env, git);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  return r.out;
}

/** The text of `jig queue next` in a real-git project. */
export async function rnext(dir: string, env: Record<string, string> = {}): Promise<string> {
  return (await rj(dir, ["queue", "next"], env)).out;
}

/** The raw answer of `jig queue next --json`, its generated_at blanked. */
export async function nextJson(dir: string, env: Record<string, string> = {}, git?: FakeGitOpts): Promise<string> {
  const r = await fq(dir, ["next", "--json"], env, git);
  assert.equal(r.code, 0, r.err);
  return r.out.replace(/"generated_at":"[^"]*"/, '"generated_at":"T"');
}

export async function rnextJson(dir: string, env: Record<string, string> = {}): Promise<string> {
  return (await rj(dir, ["queue", "next", "--json"], env)).out.replace(/"generated_at":"[^"]*"/, '"generated_at":"T"');
}

/** `assert_contains`. */
export function has(text: string, part: string): void {
  assert.ok(text.includes(part), `expected to contain ${JSON.stringify(part)} in:\n${text}`);
}

/** `assert_not_contains`. */
export function lacks(text: string, part: string): void {
  assert.ok(!text.includes(part), `expected not to contain ${JSON.stringify(part)} in:\n${text}`);
}

/** The dep lines of the queue file as `<ref> <on>`, sorted (`_qm_deps`). */
export function deps(dir: string): string[] {
  const file = path.join(dir, ".ai/runtime/queue");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("dep\t"))
    .map((l) => l.split("\t").slice(1, 3).join(" "))
    .sort();
}

/** A real-git project with the tasks `ids` filed (`_q_setup` of the bash tests: branch task/<id>, no base commit). */
export function realProject(t: TestCtx, ...ids: string[]): string {
  const dir = taskProject(t);
  for (const id of ids) qtask(dir, id, "new", "active", { branch: `task/${id}` });
  return dir;
}

/** The real-git runner of the queue command, for `answeredRun`. */
export const realQueue = (dir: string) => async (args: string[]): Promise<void> => rq(dir, ...args);
