// Shared by the queue-cmd-*.test.ts files, which move the scenarios of the v0.51.2 tests/queue.t.sh up to the
// next-task section: the command runs in-process on a project of files with a fake git (context-helpers.ts), so a
// scenario costs no process. A scenario that needs git itself builds a real repository (task-helpers.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import { revisionRead } from "../src/core/storage/revision.ts";
import { fakeGit, knowledgeProject, task, write } from "./context-helpers.ts";
import type { Result } from "./context-helpers.ts";
import { packageRoot } from "./helpers.ts";

export const NOW = 1795788180; // 2026-11-27T14:03:00Z
export const AT = "2026-11-27T14:03:00Z";
export const HEAD = "# jig queue 1 — written by `jig queue` only; do not edit by hand\n";

/** `jig queue <args>` in-process in `cwd` (a project of files, a fake git), the clock pinned to NOW. */
export function jigQueue(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<Result> {
  let out = "";
  let err = "";
  return run({
    argv: ["queue", ...args],
    env: { HOME: cwd, JIG_NOW: String(NOW), ...env },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec: fakeGit(cwd).exec,
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  }).then((code) => ({ code, out, err }));
}

export const item = (ref: string, level: string, pos: number, pri: string): string => `item\t${ref}\t${level}\t${pos}\t${pri}\n`;
export const dep = (sub: string, on: string, reason: string): string => `dep\t${sub}\t${on}\t${reason}\n`;

export type Ctx = { after(fn: () => void): void };

/** A project with tasks `ids` active (`_q_setup`) and, when given, a queue. */
export function project(t: Ctx, ids: readonly string[], queue?: string): string {
  const dir = knowledgeProject(t);
  for (const id of ids) task(dir, id, { status: "active" });
  if (queue !== undefined) write(dir, ".ai/runtime/queue", queue);
  return dir;
}

/** `_q_epic`: a spec whose roadmap declares an open epic, and active tasks linked to it by their Spec: line. */
export function epic(dir: string, spec: string, ...ids: string[]): void {
  write(dir, `.ai/specs/${spec}/spec.md`, `# ${spec}\n`);
  write(dir, `.ai/specs/${spec}/roadmap.md`, `# Roadmap\n\nEpic: epic/${spec}\n\n## Phase 1 — One\n`);
  for (const id of ids) {
    task(dir, id, { status: "active" });
    write(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n\nSpec: .ai/specs/${spec}/ — Phase 1\n`);
  }
}

export const queueFile = (dir: string): string => path.join(dir, ".ai/runtime/queue");
export const queueText = (dir: string): string => fs.readFileSync(queueFile(dir), "utf8");
export const queueExists = (dir: string): boolean => fs.existsSync(queueFile(dir));
export const rev = (dir: string): number => revisionRead(dir);

/** `_q_items`: the item lines of the queue file as `<ref> <level> <position> <priority>`. */
export const items = (dir: string): string[] =>
  queueText(dir)
    .split("\n")
    .filter((l) => l.startsWith("item\t"))
    .map((l) => l.split("\t").slice(1).join(" "));

/** A command that must succeed, quietly; its stdout. */
export async function ok(dir: string, args: readonly string[]): Promise<string> {
  const r = await jigQueue(dir, args);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  return r.out;
}

/** The error code of the envelope a `--json` run printed, and the run's exit status 1. */
export async function jsonCode(dir: string, args: readonly string[]): Promise<string> {
  const r = await jigQueue(dir, [...args, "--json"]);
  assert.equal(r.code, 1, r.out);
  return (JSON.parse(r.out) as { error: { code: string } }).error.code;
}

/** The envelope a `--json` run printed. */
export interface Envelope {
  schema: number;
  revision: number;
  generated_at: string;
  data?: unknown;
  error?: { code: string; message: string };
}

export async function envelope(dir: string, args: readonly string[]): Promise<{ r: Result; env: Envelope }> {
  const r = await jigQueue(dir, [...args, "--json"]);
  return { r, env: JSON.parse(r.out) as Envelope };
}
