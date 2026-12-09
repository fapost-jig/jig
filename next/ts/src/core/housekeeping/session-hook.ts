// The cheap housekeeping trigger (domains/housekeeping): scripts/jig-session-hook starts this at the start of an agent
// session, detached and with its output discarded, through the hidden word SESSION_HOOK; never typed by a person. Ported
// from the bash hook's own body, which read the cadence through scripts/lib/config.sh and is gone.
//
// When nothing is due the whole cost, in the background, is starting Node, reading the settings and one stat: no git,
// no network, nothing written, and no checkout recorded, because a session starting is not work going on in the checkout.
// When housekeeping is due it runs here, as `jig housekeeping` would: the checkout recorded for it, its report and its
// errors appended to `.ai/runtime/housekeeping.log`, where the bash hook sent them. The hook has already returned to the
// session by then.

import type { Ctx, JigCtx } from "../context.ts";
import type { LocalKeyLists } from "../storage/framework.ts";
import { recordCheckout } from "../checkout/record.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { appendText, fileAgeDays, isFile, mkdirsOk } from "../storage/housekeeping.ts";
import { isInitialised, projectRoot } from "../storage/project.ts";
import { housekeeping } from "./housekeeping.ts";

/** The hidden word scripts/jig-session-hook runs the port with (through scripts/jig); never typed by a person. */
export const SESSION_HOOK = "__session-hook";

/** `housekeeping.cadence` in whole days, as the hook read it: `<n>d` or `<n>`; anything else is 1. */
export function cadenceDays(raw: string): number {
  const days = raw.endsWith("d") ? raw.slice(0, -1) : raw;
  return /^[0-9]+$/.test(days) ? Number(days) : 1;
}

/**
 * Whether housekeeping is due in the project at `root`: it never ran there (no `.ai/runtime/last-housekeeping`), or its
 * last run is at least the cadence old, in whole days against the file's mtime by the real clock. Reads files only.
 */
export function housekeepingDue(ctx: Pick<JigCtx, "root" | "keys" | "env">, nowMs: number = Date.now()): boolean {
  const stamp = paths.join(ctx.root, ".ai", "runtime", "last-housekeeping");
  if (!isFile(stamp)) return true;
  return fileAgeDays(stamp, nowMs) >= cadenceDays(cfg(ctx, ctx.keys, "housekeeping.cadence", "1d"));
}

/**
 * The hook's run, in the project the hook entered first: `base.root` is that directory, logically named. The idle path
 * reads the settings and one stat there, and starts no git (ADR-0038); only when housekeeping is due is the repository
 * asked for its root, as `jig housekeeping` asks. Prints nothing; housekeeping's output goes to its log. Never throws.
 */
export async function sessionHook(base: Ctx, keys: LocalKeyLists, lib: string | undefined): Promise<void> {
  try {
    if (!isInitialised(base.root)) return;
    if (!housekeepingDue({ root: base.root, keys, env: base.env })) return;
    const root = await projectRoot(base, base.root);
    if (root === undefined || !isInitialised(root)) return;
    const ctx: JigCtx = { ...base, root, keys, lib };
    const runtime = paths.join(root, ".ai", "runtime");
    if (!mkdirsOk(runtime)) return;
    const log = paths.join(runtime, "housekeeping.log");
    const write = (t: string): void => {
      try {
        appendText(log, t);
      } catch {
        // A log that cannot be written loses the report, never the run.
      }
    };
    await recordCheckout(ctx, ["housekeeping"]);
    try {
      await housekeeping(ctx, [], { out: write, err: write });
    } catch (e) {
      write(`jig: error: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  } catch {
    // A hook that fails is a hook that can break the session it is attached to.
  }
}
