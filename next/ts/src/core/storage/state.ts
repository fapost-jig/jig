// A task's `state` file: `.ai/workspace/tasks/<id>/state`, flat `key: value` lines.
//
// Reading is bash's `jig_task_state_var`; writing is bash's `_task_state_set_into`, line for line,
// so a file written here is read by bash exactly as intended (the invariant test holds that).
// Only keys of schemas/state.md are written, only values bash reads back as written, and the file
// is replaced atomically (a temporary file in the same directory, then rename).

import { makeDirs, replaceFile } from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { today } from "../clock.ts";
import type { Ctx } from "../context.ts";
import { JigError } from "../errors.ts";
import { TaskState, TASK_STATE_KEYS, isTaskStateKey } from "../../schemas/task-state.ts";
import type { TaskStateKey } from "../../schemas/task-state.ts";
import { lines, trimStart } from "./flat.ts";
import { revisionBump } from "./revision.ts";
import { readStateText, stateFile, taskDir, validTaskId } from "./state-read.ts";
import { readText } from "./state-read.ts";
import type { RevisionRaise } from "./revision.ts";
import { pageDirty } from "../status/dirty.ts";

export { readStateText, readStateValue, stateFile, taskDir, validTaskId } from "./state-read.ts";

/**
 * Every known key of a task's state, validated; undefined when the task has no state file.
 * A key bash can read as a variable name (`[A-Za-z][A-Za-z0-9_]*`) counts once, its first line winning.
 */
export function readTaskState(ctx: Pick<Ctx, "root">, id: string): TaskState | undefined {
  const text = readStateText(ctx, id);
  if (text === undefined) return undefined;
  const seen: Record<string, string> = {};
  for (const line of lines(text)) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || key in seen) continue;
    seen[key] = trimStart(line.slice(colon + 1));
  }
  const known: Record<string, string> = {};
  for (const k of TASK_STATE_KEYS) {
    const v = seen[k];
    if (v !== undefined) known[k] = v;
  }
  const parsed = TaskState.safeParse(known);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new JigError("failed", `task ${id}: invalid state: ${issue?.path.join(".") ?? "?"}: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data;
}

function checkEntry(key: string, value: string): asserts key is TaskStateKey {
  if (!isTaskStateKey(key)) throw new JigError("unknown-key", `state: ${key} is not a key of a task's state`);
  // A line break would split the value into a second key; a NUL cannot be in a bash variable;
  // and bash drops the blanks after the colon when it reads, so a value that starts with one
  // would come back different from what was written.
  if (/[\n\r\0]/.test(value)) throw new JigError("invalid-value", `state: ${key}: a value cannot contain a line break or NUL`);
  if (/^[ \t\v\f]/.test(value)) throw new JigError("invalid-value", `state: ${key}: a value cannot start with a blank`);
  const parsed = TaskState.shape[key].safeParse(value);
  if (!parsed.success) throw new JigError("invalid-value", `state: ${key}: invalid value: ${value}`);
}

/**
 * `_task_state_set_into`, the awk program of scripts/lib/task.sh:
 * every line of an existing key is rewritten in place; a key that is not there goes before the
 * first `created_at:` line, or last when there is none; `updated_at` is refreshed.
 */
export function setStateLine(text: string, key: string, value: string, day: string): string {
  const out: string[] = [];
  let done = false;
  for (const line of lines(text)) {
    if (line.startsWith(`${key}:`)) {
      out.push(`${key}: ${value}`);
      done = true;
    } else if (!done && line.startsWith("created_at:")) {
      out.push(`${key}: ${value}`);
      out.push(line);
      done = true;
    } else if (line.startsWith("updated_at:")) {
      out.push(`updated_at: ${day}`);
    } else {
      out.push(line);
    }
  }
  if (!done) out.push(`${key}: ${value}`);
  return out.map((l) => `${l}\n`).join("");
}

function writeAtomic(file: string, content: string): void {
  replaceFile(file, content, `${file}.tmp.${process.pid}`);
}

/**
 * What a state write answers. The write has landed whatever this says: `revisionRaised: false` (with
 * bash's warning) means only that the clone's revision could not be raised, so a `--json` reader may
 * miss the change. Like bash's `_task_rewrite_state`, which calls jig_record_changed after the write,
 * a failed raise is a warning and never a failed write. bash's jig_task_state_forget (an in-process
 * cache of the state read) has no counterpart here, and neither has the status-page redraw of
 * jig_record_changed: the port has no status page.
 */
export interface StateWrite {
  readonly revisionRaised: boolean;
  readonly warning?: string;
}

function written(r: RevisionRaise): StateWrite {
  return r.warning === undefined ? { revisionRaised: r.raised } : { revisionRaised: r.raised, warning: r.warning };
}

/**
 * Set keys of an existing task's state, in order, as one write. Each key is written as bash's
 * `jig task set` would write it alone (so `updated_at` is refreshed to today's local date).
 * The clone's revision is raised right after the write lands.
 */
export function writeTaskState(ctx: Pick<Ctx, "root" | "clock">, id: string, updates: Partial<Record<TaskStateKey, string>>): StateWrite {
  const file = stateFile(ctx, id);
  const entries = Object.entries(updates).filter((e): e is [string, string] => e[1] !== undefined);
  for (const [k, v] of entries) checkEntry(k, v);
  let text = readText(file);
  if (text === undefined) throw new JigError("not-found", `state: unknown task: ${id}`);
  const day = today(ctx.clock);
  for (const [k, v] of entries) text = setStateLine(text, k, v, day);
  writeAtomic(file, text);
  pageDirty();
  return written(revisionBump(ctx.root, ctx.clock));
}

/**
 * File a task's state from scratch, keys in the given order. Refuses to replace an existing one.
 * The clone's revision is raised right after the write lands.
 */
export function createTaskState(ctx: Pick<Ctx, "root" | "clock">, id: string, entries: ReadonlyArray<readonly [TaskStateKey, string]>): StateWrite {
  const dir = taskDir(ctx, id);
  const file = paths.join(dir, "state");
  for (const [k, v] of entries) checkEntry(k, v);
  if (readText(file) !== undefined) throw new JigError("already-exists", `state: task already exists: ${id}`);
  makeDirs(dir);
  writeAtomic(file, entries.map(([k, v]) => `${k}: ${v}\n`).join(""));
  pageDirty();
  return written(revisionBump(ctx.root, ctx.clock));
}

/**
 * `_task_state_drop_key <dir> <key>...`: the lines of every key left out, `updated_at` refreshed, as one write; a key that
 * is not there changes nothing else. The clone's revision is raised right after the write lands.
 */
export function dropTaskStateKeys(ctx: Pick<Ctx, "root" | "clock">, id: string, keys: readonly TaskStateKey[]): StateWrite {
  const file = stateFile(ctx, id);
  const text = readText(file);
  if (text === undefined) throw new JigError("not-found", `state: unknown task: ${id}`);
  const day = today(ctx.clock);
  const out: string[] = [];
  for (const line of lines(text)) {
    const colon = line.indexOf(":");
    if (colon >= 0 && (keys as readonly string[]).includes(line.slice(0, colon))) continue;
    out.push(line.startsWith("updated_at:") ? `updated_at: ${day}` : line);
  }
  writeAtomic(file, out.map((l) => `${l}\n`).join(""));
  pageDirty();
  return written(revisionBump(ctx.root, ctx.clock));
}
