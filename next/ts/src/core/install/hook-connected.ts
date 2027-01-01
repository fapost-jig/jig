// Whether a hook is connected, decided in one place for the planner of `jig init` / `jig upgrade`, the hints of `jig status` and
// `jig doctor`, and the refusal of a file Jig will not edit (adr-20261221-jig-connects-its-hooks-into-the-runtime-config): a file of
// `connectedIn` that names the hook's script, read at the run's root and at the clone's main checkout. A runtime's local settings
// file (`.claude/settings.local.json`) is gitignored, so Jig's own tree and a task's worktree never hold it: the main checkout does.

import * as fsi from "../storage/install.ts";
import { cloneRoot } from "../storage/revision.ts";
import type { HookEntry } from "./hook-entries.ts";

/** The roots a file is looked for in: the project the run is in, and the main checkout of its clone when that is another. */
function roots(project: string): string[] {
  const main = cloneRoot(project);
  return main === project ? [project] : [project, main];
}

function names(rootsOf: readonly string[], file: string, marker: string): boolean {
  return rootsOf.some((r) => fsi.isFile(`${r}/${file}`) && (fsi.readText(`${r}/${file}`) ?? "").includes(marker));
}

/**
 * The first file the runtime reads for this hook that names its script. The file Jig writes is the run's own copy's, tracked or
 * hidden by the project (a hidden one is in each copy apart), so only that copy counts; the runtime's local settings are read at
 * the main checkout too.
 */
export function connectedAt(project: string, e: HookEntry): string | undefined {
  return e.connectedIn.find((f) => names(f === e.file ? [project] : roots(project), f, e.marker));
}

/** Any file the runtime reads for this hook names its script. */
export function hookConnected(project: string, e: HookEntry): boolean {
  return connectedAt(project, e) !== undefined;
}

/** A file other than the one Jig writes names the script: the hook is the person's own, connected there. */
export function connectedElsewhere(project: string, e: HookEntry): boolean {
  return e.connectedIn.some((f) => f !== e.file && names(roots(project), f, e.marker));
}
