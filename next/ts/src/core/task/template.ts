// git.branch_template as promotion and the clean-branch rule read it (scripts/lib/promote.sh `_promote_template`): the
// text around `{id}`, and the branch a task is on. Housekeeping and the drift report read it their own way (no
// `task/` fallback): housekeeping/branches.ts `taskBranchName`, staging/drift.ts `templateParts`.

import type { JigCtx } from "../context.ts";
import { cfg } from "../storage/config.ts";
import { stateGet } from "./read.ts";

/** git.branch_template split around `{id}`, read as `task/{id}` when it names no `{id}`. */
export function branchTemplate(ctx: JigCtx): { pre: string; suf: string; raw: string } {
  const raw = cfg(ctx, ctx.keys, "git.branch_template", "task/{id}");
  const at = raw.indexOf("{id}");
  if (at < 0) return { pre: "task/", suf: "", raw };
  return { pre: raw.slice(0, at), suf: raw.slice(at + 4), raw };
}

/** The branch git.branch_template names for <id>. */
export function templateBranch(ctx: JigCtx, id: string): string {
  const t = branchTemplate(ctx);
  return `${t.pre}${id}${t.suf}`;
}

/** `branch` from the task's state, else the name git.branch_template gives the id. */
export function recordedBranch(ctx: JigCtx, id: string): string {
  const b = stateGet(ctx, id, "branch");
  return b !== "" ? b : templateBranch(ctx, id);
}
