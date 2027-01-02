// The one place a file of a task's workspace is changed (adr-20270101-a-task-file-is-changed-under-an-operating-system-lock):
// under a lock of the operating system on the task's `.write.lock` the file is read again, changed and put in place, so the
// second of two commands writes over what the first wrote, not over what it read before. Nothing under the lock starts git,
// asks the network or waits: the entry is synchronous. Journals are appended to instead (storage/tasks.ts).
//
// A lock held longer than two seconds: a command that has done nothing yet names itself (`refuse`) and is refused
// `write-busy`; any other writes all the same and says so, as it does where the file cannot be locked at all.

import type { Ctx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { isFile, readTextIfThere, replaceFile } from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { lockFile } from "./sqlite.ts";
import type { FileLock } from "./sqlite.ts";
import { taskDir } from "./state-read.ts";

export const LOCK_FILE = ".write.lock";
const WAIT_MS = 2000;

export interface TaskEntry {
  /** A file of the task's workspace as it is now; undefined when there is none. */
  read(name: string): string | undefined;
  /** Replace a file of the workspace whole. `beforeReplace` runs once the new text is on disk; what it throws keeps the file. */
  put(name: string, data: string | Uint8Array, beforeReplace?: () => void): void;
}

export interface EntryOpts {
  /** The command's name, when it has done nothing it could not repeat: a busy lock refuses it instead of warning. */
  readonly refuse?: string | undefined;
  /** Where a warning's text goes, without `jig: warning: `. */
  readonly warn: (text: string) => void;
}

/** `opts.warn` of a command whose messages go to standard error. */
export const warnTo =
  (err: (line: string) => void) =>
  (text: string): void =>
    err(`jig: warning: ${text}\n`);

const entered = new Set<string>();

/** Why a write goes on without the lock, in the words of the warning. */
function without(lock: Exclude<FileLock, { state: "taken" }>, file: string): string {
  if (lock.state === "busy") return `another jig command has held ${file} for 2 seconds`;
  if (lock.why === "read-only") return `${file} is not writable: make it writable`;
  if (lock.why === "damaged") return `${file} is damaged: empty it while no jig command runs, do not delete it`;
  return lock.message;
}

export function changeTask<T>(ctx: Pick<Ctx, "root" | "lockWaitMs">, id: string, opts: EntryOpts, change: (entry: TaskEntry) => T): T {
  const dir = taskDir(ctx, id);
  if (entered.has(dir)) throw new Error(`nested write of task ${id}`);
  const file = paths.join(dir, LOCK_FILE);
  const lock = lockFile(file, ctx.lockWaitMs ?? WAIT_MS);
  if (lock.state === "busy" && opts.refuse !== undefined) {
    throw new JigError(
      "write-busy",
      `${opts.refuse}: another jig command has been writing to task ${id} for 2 seconds; this write was not made. Run the command again; if it goes on, end the stopped jig process that holds ${file} (lsof ${file} names it)`,
    );
  }
  let wrote = false;
  entered.add(dir);
  try {
    return change({
      read: (name) => {
        const p = paths.join(dir, name);
        // A file that is there and cannot be read is a throw: taken for empty, the next write would replace it.
        if (!isFile(p)) return undefined;
        try {
          return readTextIfThere(p) ?? "";
        } catch (e) {
          throw die(`cannot read ${p}: ${(e as Error).message}`);
        }
      },
      put: (name, data, beforeReplace) => {
        const p = paths.join(dir, name);
        replaceFile(p, data, `${p}.tmp.${process.pid}`, beforeReplace);
        wrote = true;
      },
    });
  } finally {
    entered.delete(dir);
    if (lock.state === "taken") lock.release();
    else if (wrote) opts.warn(`wrote task ${id} without its lock (${without(lock, file)}): if another jig command was writing it just then, one of the two writes may be lost`);
  }
}
