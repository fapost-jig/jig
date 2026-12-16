// The memory of slow checks of the edit hook: a check that was stopped at its limit is skipped for a day, so that a slow
// project-wide check (tsc of a large project) does not cost its limit on every edit. One small flat file in the checkout's
// gitignored `.ai/runtime/`: a line per check, `<seconds since the epoch>\t<check>\t<directory>`.

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { runtimeDir } from "../storage/checkout.ts";
import * as vfs from "../storage/verify-files.ts";

/** How long a check that was stopped at its limit is left alone: a day. */
export const SLOW_HOLD_SECONDS = 24 * 3600;

/** The file the memory is in. */
export function memoryFile(ctx: Pick<Ctx, "root">): string {
  return paths.join(runtimeDir(ctx), "check-on-edit");
}

/** The line a check is kept under, without its time. */
function keyOf(id: string, dir: string): string {
  return `${id}\t${dir}`;
}

/** The entries that still hold at `now`, as `[time, key]`; none when the file is missing or unreadable. */
function live(ctx: Pick<Ctx, "root">, now: number): Array<readonly [number, string]> {
  const out: Array<readonly [number, string]> = [];
  for (const line of (vfs.readText(memoryFile(ctx)) ?? "").split("\n")) {
    const tab = line.indexOf("\t");
    const at = Number(line.slice(0, tab));
    if (tab <= 0 || !Number.isInteger(at) || now - at >= SLOW_HOLD_SECONDS) continue;
    out.push([at, line.slice(tab + 1)]);
  }
  return out;
}

/** Whether the check `id` of the project in `dir` was stopped at its limit within the last day. */
export function isSlow(ctx: Pick<Ctx, "root">, id: string, dir: string, now: number): boolean {
  const key = keyOf(id, dir);
  return live(ctx, now).some(([, k]) => k === key);
}

/** Remember that the check `id` of the project in `dir` was stopped at its limit at `now`; entries a day old are dropped. */
export function rememberSlow(ctx: Pick<Ctx, "root">, id: string, dir: string, now: number): void {
  const key = keyOf(id, dir);
  const kept = live(ctx, now).filter(([, k]) => k !== key);
  kept.push([now, key]);
  vfs.makeDirs(runtimeDir(ctx));
  vfs.writeText(memoryFile(ctx), kept.map(([at, k]) => `${at}\t${k}\n`).join(""));
}
