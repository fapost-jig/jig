// The task workspaces under `.ai/workspace/tasks`: which ids there are, and the files inside them.

import type { Ctx } from "../context.ts";
import { appendText, fileSize, isFile, readDir, readFrom, statIfThere } from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { sortBytes } from "./bytes.ts";
import { revisionBump } from "./revision.ts";
import { stateFile, taskDir, validTaskId } from "./state-read.ts";
import { pageDirty } from "../status/dirty.ts";

export function tasksDir(ctx: Pick<Ctx, "root">): string {
  return paths.join(ctx.root, ".ai", "workspace", "tasks");
}

/** `[ -f <tasks>/<id>/state ]`. The id must be valid: no path is built from one that is not. */
export function hasState(ctx: Pick<Ctx, "root">, id: string): boolean {
  if (!validTaskId(id)) return false;
  return isFile(stateFile(ctx, id));
}

/**
 * The directories of the tasks directory, as a shell glob over its subdirectories lists them (hidden names are not
 * matched, order is by bytes), that hold a `state` file and whose name is a valid task id.
 */
export function taskIdsWithState(ctx: Pick<Ctx, "root">): string[] {
  const names = readDir(tasksDir(ctx));
  if (names === undefined) return [];
  return sortBytes(names.filter((n) => !n.startsWith(".") && validTaskId(n) && hasState(ctx, n)));
}

/** `taskIdsWithState` that throws for a tasks directory, or a task's state, it cannot see, instead of leaving it out. */
export function mustReadTaskIds(ctx: Pick<Ctx, "root">): string[] {
  const dir = tasksDir(ctx);
  if (statIfThere(dir) === undefined) return [];
  const names = readDir(dir);
  if (names === undefined) throw new Error(`cannot list ${dir}`);
  return sortBytes(names.filter((n) => !n.startsWith(".") && validTaskId(n) && statIfThere(stateFile(ctx, n)) !== undefined));
}

/** `[ -f <root>/<rel> ]` for a path inside a task's workspace directory (relative to the project root). */
export function workspaceFileExists(ctx: Pick<Ctx, "root">, rel: string): boolean {
  return isFile(paths.join(ctx.root, rel));
}

/**
 * Append `text` to a journal of a task's workspace: a true append, so a line another process adds meanwhile stays, and on a
 * line of its own where the file was left without its newline. No lock: a journal only grows. Throws when it cannot.
 */
export function appendJournal(file: string, text: string): void {
  const size = fileSize(file) ?? 0;
  const torn = size > 0 && readFrom(file, size - 1, 1)?.[0] !== 0x0a;
  try {
    appendText(file, torn ? `\n${text}` : text);
  } catch {
    throw new Error(`cannot write ${file}`);
  }
}

/** `appendJournal` on the task's file `name` (the autopilot journal's `_task_autopilot_log`), then the clone's revision raised. */
export function appendTaskFile(ctx: Pick<Ctx, "root" | "clock">, id: string, name: string, text: string): void {
  appendJournal(paths.join(taskDir(ctx, id), name), text);
  revisionBump(ctx.root, ctx.clock);
  pageDirty();
}
