// The end of a session (`jig_checkout_end` and `_jig_checkout_mark_ended`, once in scripts/lib/checkout.sh and gone with
// the bash hook): the runtime says a session is over, so the records it made stop counting as work in progress
// (adr-20260924-a-checkout-records-what-is-happening-in-it, amendment of 2026-11-16). Called by
// scripts/jig-session-end-hook through the hidden word SESSION_END_HOOK, never by a person.
//
// The records are marked `ended:`, never deleted: RULES.md lets a script delete only what is shaped like a workspace or a
// trash entry, and a record is neither. The mark names a session id and touches only that session's records, so a live
// neighbour is never made to look free; a session that goes on after all (the same id resumed) rewrites its record on its
// next command, and the rewrite carries no mark. Records of a session that never reaches the hook still lapse after
// `checkout.busy_ttl`.
//
// The hook's run records no checkout (it is dispatched before the recorder): a recorded run would take the marks off this
// session's own taken records again (`_jig_checkout_revive`).

import { nowUtc } from "../clock.ts";
import type { JigCtx, LooseProject } from "../context.ts";
import { hookString } from "../hooks.ts";
import { paths } from "../os/paths.ts";
import { isDirectory, isRegularFile, recordLines, recordValue, takenRecordsOf, workingRecords, writeRecord } from "../storage/checkout.ts";
import { isInitialised, projectRoot } from "../storage/project.ts";
import { revisionBump } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { pageDirty } from "../status/dirty.ts";
import { checkoutSession } from "./session.ts";

/** The hidden word scripts/jig-session-end-hook runs the port with (through scripts/jig); never typed by a person. */
export const SESSION_END_HOOK = "__session-end-hook";

/**
 * `_jig_checkout_mark_ended <file> [<expect>]`: rewrite a record with `ended: <now>` added, through a temporary and a
 * rename. Nothing when it is marked already or cannot be read; nothing when `expect` is given and the record's `session:`
 * names another session (another session rewrote the file in between). A record named by the id itself carries no
 * `session:` and passes. True when the mark was written.
 */
export function markEnded(ctx: Pick<JigCtx, "clock">, file: string, expect = ""): boolean {
  if (!isRegularFile(file) || recordValue(file, "ended") !== undefined) return false;
  const lines = recordLines(file);
  let sess = "";
  for (const l of lines) if (l.startsWith("session: ")) sess = l.slice("session: ".length);
  if (expect !== "" && sess !== "" && sess !== expect) return false;
  const body = lines.map((l) => `${l}\n`).join("");
  return writeRecord(file, `${body}ended: ${nowUtc(ctx.clock)}\n`);
}

/**
 * `jig_checkout_end <session>`: mark every record `session` wrote as ended — the working records in this checkout (named
 * by the id, or carrying it as `session:`) and its taken records in the clone, each of those raising the clone's revision
 * and the status page's redraw. Never throws, prints nothing.
 */
export function checkoutEnd(ctx: JigCtx, session: string): void {
  if (!validTaskId(session)) return;
  for (const f of workingRecords(ctx)) {
    const name = paths.basename(f);
    if (!validTaskId(name)) continue;
    if (name === session || recordValue(f, "session") === session) markEnded(ctx, f, session);
  }
  for (const f of takenRecordsOf(ctx, session)) {
    if (!markEnded(ctx, f)) continue;
    revisionBump(ctx.root, ctx.clock);
    pageDirty();
  }
}

/**
 * The hook's run: the runtime's JSON as `payload`. The checkout is the one the payload's plain `"cwd"` names (the hook may
 * run from the project root while the session worked in a task worktree), else the hook's own working directory; the
 * session is the payload's plain `"session_id"`, else the one the runtime's adapter names from the environment. Without
 * either, nothing is done. Never throws, prints nothing.
 */
export async function sessionEndHook(project: LooseProject, payload: string): Promise<void> {
  try {
    const dir = hookString(payload, "cwd") ?? project.base.root;
    if (!isDirectory(dir)) return;
    const root = await projectRoot(project.base, dir);
    if (root === undefined || !isInitialised(root)) return;
    const ctx: JigCtx = { ...project.base, root, keys: project.keys, lib: project.lib };
    const session = hookString(payload, "session_id") ?? checkoutSession(ctx);
    if (session === "") return;
    checkoutEnd(ctx, session);
  } catch {
    // A hook that fails is a hook that can break the session it is attached to.
  }
}
