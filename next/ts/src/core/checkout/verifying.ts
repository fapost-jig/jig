// Whether a `jig verify` runs in a checkout, asked by every command that would move its HEAD or change Jig's files in it
// (adr-20261227-a-pause-frees-the-checkout): the holder of the clone's record, or a run that skipped the queue and holds nothing but
// the mark on its step (core/runsteps.ts). Both are believed for `verify.busy_ttl`; `verify.busy_ttl: 0` turns both off.

import type { JigCtx } from "../context.ts";
import { busyHolder } from "../owntree/lock.ts";
import { markedIn } from "../runsteps.ts";
import { physicalDir } from "../storage/owntree.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot } from "../storage/revision.ts";
import { busyTtl } from "../verify/busy.ts";

export interface Verifying {
  /** Seconds the run has gone on. */
  readonly age: number;
  readonly checkout: string;
}

export function verifyRunningIn(ctx: JigCtx, folder: string): Verifying | undefined {
  const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
  if (ttl <= 0) return undefined;
  const holder = busyHolder(`${cloneRoot(ctx.root)}/.ai/runtime/verify`, ttl);
  if (holder !== undefined) {
    const space = holder.indexOf(" ");
    const checkout = holder.slice(space + 1);
    if ((physicalDir(checkout) ?? checkout) === (physicalDir(folder) ?? folder)) return { age: Number(holder.slice(0, space)), checkout: folder };
  }
  const marked = markedIn(folder, ttl);
  return marked === undefined ? undefined : { age: marked.age, checkout: folder };
}
