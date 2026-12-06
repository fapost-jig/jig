// `jig staging ack` (scripts/lib/staging.sh, cmd_staging): the person's side of the staging drift report
// (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged). It records the person's own commits that
// the report counts — on the staging branch, not in the base, held by no live task branch — as known, in this clone's
// `.ai/runtime/staging-acked`, so that `jig status` names only what is new; `--dry-run` lists them and writes nothing;
// `--expect <n>` refuses unless they are <n>, the count the reader was shown.
//
// The commits are the `unowned-commit` records of the staging drift report (drift.ts, own.ts), all of them; the rest of
// the report — the walk of the task branches, `unpromoted` and `conflicting` — is what `jig status` words, and the ack
// never reads it.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { appendText, makeDirs } from "../storage/files.ts";
import { paths } from "../os/paths.ts";
import { baseRef } from "../git/refs.ts";
import { cfg } from "../storage/config.ts";
import { revisionBump } from "../storage/revision.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { pageDirty } from "../status/dirty.ts";
import { taskBase } from "../task/current.ts";
import { driftRefs, templateParts } from "./drift.ts";
import type { DriftRow } from "./drift.ts";
import { ownCommits, patchIds, stagingAckFile } from "./own.ts";
import type { Own } from "./own.ts";
import { stagingInUse } from "./parked.ts";

export const STAGING_USAGE = "usage: jig staging ack [--dry-run] [--expect <n>]";

/** What `cmd_staging` parsed: `help` printed the usage; otherwise an `ack`. */
export type StagingArgs = { readonly help: true } | { readonly help: false; readonly dry: boolean; readonly expect: string };

/** cmd_staging's argument parsing, before the project is required. */
export function parseStaging(args: readonly string[]): StagingArgs {
  const sub = args[0] ?? "";
  if (sub === "-h" || sub === "--help") return { help: true };
  if (sub === "") throw new JigError("usage", `staging: a subcommand is needed; ${STAGING_USAGE}`);
  if (sub !== "ack") throw new JigError("usage", `staging: unknown subcommand: ${sub}; ${STAGING_USAGE}`);
  let dry = false;
  let expect = "";
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--dry-run") dry = true;
    else if (a === "--expect") {
      if (i + 1 >= args.length) throw new JigError("usage", `staging ack: --expect needs a count; ${STAGING_USAGE}`);
      const v = args[i + 1] as string;
      if (!/^[0-9]+$/.test(v)) throw new JigError("usage", `staging ack: --expect takes a count, not '${v}'`);
      expect = v;
      i++;
    } else if (a === "-h" || a === "--help") return { help: true };
    else throw new JigError("usage", `staging ack: unexpected argument: ${a}; ${STAGING_USAGE}`);
  }
  return { help: false, dry, expect };
}

/** `_staging_rows`: this checkout's live tasks (active or ready, with a branch). */
function liveRows(ctx: JigCtx): DriftRow[] {
  const rows: DriftRow[] = [];
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status") ?? "";
    if (status !== "active" && status !== "ready") continue;
    const branch = readStateValue(ctx, id, "branch") ?? "";
    if (branch === "") continue;
    rows.push({ id, branch, base: taskBase(ctx, id), promote: "" });
  }
  return rows;
}

/** The person's own unacknowledged commits on the staging branch: jig_staging_drift's `unowned-commit` records, all of them. */
async function unownedCommits(ctx: JigCtx, staging: string): Promise<Own[]> {
  const stip = await revParse(ctx, `refs/remotes/origin/${staging}`);
  if (stip === "") return [];
  const dbase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const bref = await baseRef(ctx, dbase);
  if (bref === "") return [];
  const bsha = await revParse(ctx, bref);
  if (bsha === "") return [];
  const { pre, suf } = templateParts(cfg(ctx, ctx.keys, "git.branch_template", "task/{id}"));
  const excl: string[] = [];
  if (pre !== "") excl.push(`--branches=${pre}*${suf}`, `--remotes=origin/${pre}*${suf}`);
  excl.push(...(await driftRefs(ctx, liveRows(ctx), pre, suf, staging, dbase)).excluded);
  return ownCommits(ctx, stip, bsha, excl);
}

async function revParse(ctx: JigCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** `cmd_staging ack`, after the arguments were read and the project required. */
export async function stagingAck(ctx: JigCtx, dry: boolean, expect: string, out: (t: string) => void, warn: (t: string) => void): Promise<void> {
  const staging = await stagingInUse(ctx);
  if (staging === undefined) throw new JigError("failed", "staging ack: this project is not on a sound staging flow (git.flow; jig doctor names what is wrong)");
  const shown = await unownedCommits(ctx, staging);
  const n = shown.length;
  if (expect !== "" && Number(expect) !== n) throw new JigError("failed", `staging ack: ${n} commit(s) of yours on ${staging} now, not ${expect}; read jig status again`);
  if (n === 0) {
    out(`staging: nothing of yours on ${staging} to acknowledge\n`);
    return;
  }
  if (dry) {
    for (const o of shown) out(`${o.sha.slice(0, 12)}  ${o.date.slice(0, 10)}  ${o.subject}\n`);
    out(`staging: ${n} commit(s) of yours on ${staging} would be acknowledged (jig staging ack)\n`);
    return;
  }
  const file = await stagingAckFile(ctx);
  makeDirs(paths.dirname(file));
  // By content, so a rebase or cherry-pick on the staging branch keeps the acknowledgement; by sha as well, for a
  // commit with no diff and no patch-id.
  const ids = await patchIds(ctx, shown.map((o) => o.sha));
  appendText(file, ids + shown.map((o) => `- ${o.sha}\n`).join(""));
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  if (raised.warning !== undefined) warn(`jig: warning: ${raised.warning}\n`);
  out(`staging: ${n} commit(s) of yours on ${staging} acknowledged; jig status names only new ones\n`);
}
