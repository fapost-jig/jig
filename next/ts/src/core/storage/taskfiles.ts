// Files beside a task's state that `jig queue next` reads: the brief, the autopilot journal, a spec's roadmap and the
// housekeeping log. Text only; what they mean is the readers' (queue/facts.ts).

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { readText } from "./files.ts";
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
export { exists, fileSize, isFile, isReadableFile, isSymlink, mtimeMs, physicalDir, readBytes, readLink, readText } from "../os/files.ts";
