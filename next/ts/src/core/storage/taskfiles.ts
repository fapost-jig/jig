// Files beside a task's state that `jig queue next` reads: the brief, the autopilot journal, a spec's roadmap and the
// housekeeping log. Text only; what they mean is the readers' (queue/facts.ts).

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { readText } from "./files.ts";
import { copyFileOlder, makeTempFile, removeForce, replaceFile } from "../os/files.ts";
import { taskDir } from "./state-read.ts";
import { validTaskId } from "./state-read.ts";

/** `<task>/task.md`, or undefined when there is none. */
export function readTaskMd(ctx: Pick<Ctx, "root">, id: string): string | undefined {
  return validTaskId(id) ? readText(paths.join(taskDir(ctx, id), "task.md")) : undefined;
}

/** `<task>/autopilot`, the run's journal, or undefined when there is none. */
export function readAutopilotJournal(ctx: Pick<Ctx, "root">, id: string): string | undefined {
  return validTaskId(id) ? readText(paths.join(taskDir(ctx, id), "autopilot")) : undefined;
}

/** `.ai/specs/<id>/roadmap.md`, or undefined when there is none or it cannot be read. */
export function readRoadmap(ctx: Pick<Ctx, "root">, spec: string): string | undefined {
  return validTaskId(spec) ? readText(paths.join(ctx.root, ".ai", "specs", spec, "roadmap.md")) : undefined;
}

/** `.ai/runtime/housekeeping.log` of this checkout, or undefined when housekeeping never logged. */
export function readHousekeepingLog(ctx: Pick<Ctx, "root">): string | undefined {
  return readText(paths.join(ctx.root, ".ai", "runtime", "housekeeping.log"));
}

// What the reads of `jig task` (core/task) ask of the file system: a workspace's files and where its links lead.
export { exists, fileSize, isFile, isReadableFile, isSymlink, mtimeMs, physicalDir, readBytes, readLink, readText, readTextIfThere } from "../os/files.ts";

/**
 * The writers of `jig task` (core/task) replace a workspace file whole: `<file>.tmp.<pid>` beside it, then a rename, as
 * bash's `tmp` + `mv`; the temporary is removed when the write fails, and the error is thrown.
 */
export function replaceTaskFile(file: string, data: string | Uint8Array): void {
  replaceFile(file, data, `${file}.tmp.${process.pid}`);
}

/**
 * A path under `tmpdir` no file holds: `mktemp` made and removed at once, as `_task_review_tree` gets the name of a
 * throwaway git index (a missing index file reads as an empty one); undefined when none could be made.
 */
export function freeTempPath(tmpdir: string, name: string): string | undefined {
  const made = makeTempFile(paths.join(tmpdir, `${name}.`));
  if (made === undefined) return undefined;
  removeForce(made);
  return made;
}

/** `rm -f`, quiet: a temporary that may never have been made. */
export function removeQuiet(file: string): void {
  try {
    removeForce(file);
  } catch {
    // Nothing to do: the file was a temporary.
  }
}

/** `copyFileOlder`: whether the copy was made and dated; a failure leaves nothing for the caller to trust. */
export function copyOlder(src: string, dest: string): boolean {
  try {
    copyFileOlder(src, dest);
    return true;
  } catch {
    return false;
  }
}
