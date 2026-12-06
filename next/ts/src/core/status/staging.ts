// The staging flow as `jig status` reads it, once per report (`_status_flow`, `_status_drift` and `_status_parked_read`
// of scripts/lib/status.sh): the `flow:` line, where each live task stands on the staging branch, which wait there
// (parked), and the staging drift report. Nothing is read on the default `direct` flow.

import type { JigCtx } from "../context.ts";
import { git } from "../exec.ts";
import { gitFlowProblems } from "../doctor/doctor.ts";
import { cfg } from "../storage/config.ts";
import { readForgeCache } from "../staging/forgecache.ts";
import { stagingDrift } from "../staging/drift.ts";
import type { Drift } from "../staging/drift.ts";
import { parkedRead, stagingStates } from "../staging/parked.ts";
import type { Parked } from "../staging/parked.ts";
import { stateGet } from "../task/read.ts";
import type { Live } from "./world.ts";

export interface StagingView {
  /** The `flow:` line, "" on the direct flow. */
  readonly flowLine: string;
  /** `jig_staging_states` of the live tasks: `on` or `behind` for those whose work reached origin's staging branch. */
  readonly states: ReadonlyMap<string, "on" | "behind">;
  /** The live tasks parked at the staging branch (`_task_parked_read`). */
  readonly parked: ReadonlyMap<string, Parked>;
  /** The staging drift report, and the staging branch it is about; undefined off a sound staging flow. */
  readonly drift: Drift | undefined;
  readonly driftStaging: string;
  /** `_STATUS_PR_STAGING`: git.staging_branch whenever git.flow is `staging`, sound or not; "" otherwise. */
  readonly prStaging: string;
}

export const NO_STAGING: StagingView = { flowLine: "", states: new Map(), parked: new Map(), drift: undefined, driftStaging: "", prStaging: "" };

/** `_task_parked_words`: `signal`, `review`, or `review, landing`. */
export function parkedWords(p: Parked): string {
  return p.hint === "landing" ? `${p.reason}, landing` : p.reason;
}

/** The staging flow of the checkout's live tasks. */
export async function stagingView(ctx: JigCtx, live: Live): Promise<StagingView> {
  const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
  if (flow === "direct") return NO_STAGING;
  const prStaging = flow === "staging" ? cfg(ctx, ctx.keys, "git.staging_branch", "") : "";
  const parked = await parkedRead(
    ctx,
    live.tasks.map((t) => t.id),
  );
  const problems = await gitFlowProblems(ctx);
  if (problems.length > 0) {
    return { ...NO_STAGING, flowLine: `flow: ${flow}, not usable: ${problems[0] as string} (jig doctor)`, parked, prStaging };
  }
  const staging = cfg(ctx, ctx.keys, "git.staging_branch", "");
  if ((await git(ctx, ctx.root, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${staging}`])).code !== 0) {
    return { ...NO_STAGING, flowLine: `flow: staging via ${staging}, which origin does not have (git fetch, or push it)`, parked, prStaging };
  }
  const withBranch = live.tasks.filter((t) => t.branch !== "");
  const states = await stagingStates(
    ctx,
    staging,
    withBranch.map((t) => ({ id: t.id, branch: t.branch, base: t.base !== "" ? t.base : live.defaultBase })),
  );
  let on = 0;
  let behind = 0;
  for (const s of states.values()) {
    if (s === "on") on++;
    else behind++;
  }
  const drift = await stagingDrift(
    ctx,
    staging,
    withBranch.map((t) => ({ id: t.id, branch: t.branch, base: t.base !== "" ? t.base : live.defaultBase, promote: stateGet(ctx, t.id, "promote_url") })),
    await readForgeCache(ctx),
  );
  return { flowLine: `flow: staging via ${staging}; on staging: ${on}, behind staging: ${behind}`, states, parked, drift, driftStaging: staging, prStaging };
}
