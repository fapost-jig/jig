// A stage handed to another runtime by the route's `executor:` line runs in that runtime's own process (`codex exec`, `claude -p`),
// which never marks the stage and may keep no log at all. The coordinator marks the stages, so its tokens are found and would read
// as the whole stretch, which the store never gives: a stretch whose executor's own logs did not show the task is unknown.
// Which runtime the session is does not matter: an executor that is the coordinator's own runtime is found by its own logs.

import type { JigCtx } from "../context.ts";
import { executorSetting } from "../task/read.ts";
import { type RunEvent, isReviewStage } from "./autopilot-journal.ts";
import type { TokenResult } from "./transcripts.ts";

/** How the reason of a stretch another process worked in opens. */
export const EXECUTOR_SOURCE_PREFIX = "unavailable: an executor's work was not read";

/** A runtime that worked in a stretch, the setting that names it, and what it did there. */
export interface Executor {
  readonly runtime: string;
  readonly key: string;
  readonly what: string;
}

/**
 * The executors of a stretch of `stage`: the implement one in implement and after a repair (the fix is the implementer's), the
 * review one in a review stage. Each setting is named once.
 */
export function stretchExecutors(ctx: JigCtx, id: string, stage: string, repaired: boolean): Executor[] {
  const out: Executor[] = [];
  const add = (field: "implement_runtime" | "review_runtime", what: string): void => {
    const key = `executor.${field}`;
    const runtime = executorSetting(ctx, id, field).value;
    if (runtime !== "" && !out.some((e) => e.key === key)) out.push({ runtime, key, what });
  };
  if (stage === "implement") add("implement_runtime", stage);
  if (isReviewStage(stage)) add("review_runtime", stage);
  if (repaired) add("implement_runtime", "a repair");
  return out;
}

/**
 * Whether the stretch the event at `closedBy` closed has a repair since its stage was entered. Told by the events' places, not
 * their times (the journal keeps whole seconds), and so across a stop and a resume, which keep the stage.
 */
export function repairedSince(run: readonly RunEvent[], closedBy: number): boolean {
  for (let i = closedBy - 1; i >= 0; i--) {
    const event = run[i]?.event;
    if (event === "repair") return true;
    if (event === "stage") return false;
  }
  return false;
}

/**
 * `got`, unless an executor of the stretch is a runtime whose own logs did not find the task in it (`found` names those that
 * did): then the tokens are unknown, since only the coordinator's part was read. A stretch with no tokens keeps its reason.
 */
export function executorGap(got: TokenResult, executors: readonly Executor[], found: ReadonlySet<string>): TokenResult {
  if (got.tokens === null) return got;
  const miss = executors.find((e) => !found.has(e.runtime));
  if (miss === undefined) return got;
  return {
    tokens: null,
    source: `${EXECUTOR_SOURCE_PREFIX}: ${miss.what} ran in ${miss.runtime}'s own process (${miss.key}), whose logs show no agent of this task in the stretch; only the coordinator's part was read`,
  };
}
