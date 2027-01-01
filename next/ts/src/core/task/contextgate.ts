// The `status ready` check of adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds: every document
// `jig context guard --task <id> --stage implement` tracks for the task's own change, in the checkout that holds its
// branch, has been acknowledged at some stage, as its content is now. A task filed with `context_guard: required` at T1 to
// T4 is refused while one is not; a T0 task, one filed before the check, or one with no class are told the same list and
// pass. The ledger is the knowledge domain's: this only reads `diffAcknowledgements` (core/context/diff.ts).

import type { JigCtx } from "../context.ts";
import { diffAcknowledgements } from "../context/diff.ts";
import { die } from "../errors.ts";
import { stateGet } from "./read.ts";
import { reviewDir } from "./receipt.ts";
import { warn } from "./write.ts";
import type { Say } from "./write.ts";

const REFUSED = new Set(["T1", "T2", "T3", "T4"]);

export async function contextGate(ctx: JigCtx, id: string, err: Say): Promise<void> {
  const dir = await reviewDir(ctx, id);
  if (dir === undefined) {
    warn(
      err,
      `task set: context check skipped: ${stateGet(ctx, id, "branch")} is checked out nowhere, so the knowledge its change binds was not checked; check it out and run jig context guard --task ${id} --stage implement there`,
    );
    return;
  }
  // Who is refused is decided before anything is resolved: a task that is only warned is never refused because the
  // knowledge could not be resolved (a `requires:` naming no active document, a stub whose source is gone).
  const cls = stateGet(ctx, id, "class");
  const filedUnder = stateGet(ctx, id, "context_guard") === "required";
  const refuses = filedUnder && REFUSED.has(cls);
  const why = !filedUnder ? `${id} was filed before this check, so this passes` : cls === "" ? "a task with no class passes" : `a ${cls} task passes`;
  let rows;
  try {
    rows = await diffAcknowledgements({ ...ctx, root: dir }, id, "implement", { out: () => undefined, err });
  } catch (e) {
    if (refuses) throw e;
    warn(err, `task set: context check could not run (${e instanceof Error ? e.message : String(e)}); ${why}`);
    return;
  }
  const owed = rows.filter((r) => r.ack !== "current");
  if (owed.length === 0) return;
  const head = `context: ${owed.length} of ${rows.length} document(s) the task's change binds are not acknowledged`;
  const list = owed.map((r) => `  ${r.path}  (${r.reason}${r.ack === "stale" ? "; changed since it was acknowledged" : ""})\n`).join("");
  const how =
    `read them, then: jig context acknowledge --task ${id} --stage <your stage> --files <list>\n` +
    `(jig context guard --task ${id} --stage implement, run in ${dir}, shows the same)`;
  if (refuses) throw die(`task set: ${head}:\n${list}${how}`);
  warn(err, `task set: ${head}; ${why}:\n${list}${how}`);
}
