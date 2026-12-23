// What the tests of the project's spend share (metrics-spend.test.ts, metrics-spend-sessions.test.ts): the project, a context at a
// time, synthetic transcripts in a throwaway configuration directory, and the recorded days.

import fs from "node:fs";
import path from "node:path";
import { fixedClock } from "../src/core/clock.ts";
import { readEvents } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";
import type { CoreCtx, TestCtx } from "./kit.ts";

const epoch = (iso: string): number => Date.parse(iso) / 1000;

/** A project with one commit, for `repoOnce`. */
export function buildProject(t: TestCtx): string {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  commitAll(dir, "config");
  return dir;
}

/** A context of one run at the time `now`. */
export function ctxOf(dir: string, now: string, env: Record<string, string> = {}): CoreCtx {
  return { ...coreCtx(dir, { env }), clock: fixedClock(epoch(now)) };
}

/** An assistant line at a timestamp; the usage is what the price of the model is worked out from. */
export function msg(id: string, ts: string, o: { input?: number; output?: number; model?: string; cwd?: string } = {}): string {
  const usage = { input_tokens: o.input ?? 0, output_tokens: o.output ?? 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  return JSON.stringify({ type: "assistant", cwd: o.cwd, timestamp: ts, message: { id, model: o.model ?? "claude-sonnet-5-5", role: "assistant", content: [], usage } });
}

/**
 * A transcript in the project folder `folder` of the configuration directory, last written at the latest time of its lines, so that
 * what Claude Code would still keep does not depend on the clock of the machine.
 */
export function transcript(config: string, folder: string, rel: string, lines: readonly string[]): string {
  const file = path.join(config, "projects", folder, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  const times = lines.map((l) => Date.parse((/"timestamp":"([^"]+)"/.exec(l) ?? [])[1] ?? "")).filter((t) => !Number.isNaN(t));
  if (times.length > 0) fs.utimesSync(file, Math.max(...times) / 1000, Math.max(...times) / 1000);
  return file;
}

/** A second worktree of the project, on a branch of its own, gone with the test along with the task worktree directories. */
export function extraWorktree(t: TestCtx, dir: string): string {
  const extra = `${dir}.wt-extra`;
  git(dir, "worktree", "add", "-q", "-b", "extra", extra);
  t.after(() => {
    for (const d of [extra, `${dir}.worktrees`, `${extra}.worktrees`]) fs.rmSync(d, { recursive: true, force: true });
  });
  return extra;
}

/** A live task's workspace, as filing it leaves it. */
export function addTask(dir: string, id: string): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nstatus: active\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

export const days = (ctx: CoreCtx): Array<Record<string, unknown>> => readEvents(ctx, "spend_day").map((e) => e.data);
export const totalOf = (rows: unknown): number => (rows as Array<{ input: number; output: number }>).reduce((n, r) => n + r.input + r.output, 0);
