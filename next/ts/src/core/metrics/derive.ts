// What one task cost and what it left, derived from the files of its workspace, its autopilot journal, its findings ledger and git
// (`deriveTask`). `jig metrics` calls it for every live task, and housekeeping calls it once more (`recordTask`) in the moment it
// moves a closed task's workspace to the trash, so the line that outlives the task and the live output cannot disagree.
// The reviews of the task's pull request come from the `external-review` file housekeeping keeps (never from the forge here).
// A fact the files do not hold is `null` with its reason in `missing`, never 0.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { readAutopilotJournal, readText } from "../storage/taskfiles.ts";
import { gateQuestionCount } from "../task/artifact.ts";
import { routeDepth, stateGet, workspaceDir } from "../task/read.ts";
import { routeStages } from "../task/route.ts";
import { gateState } from "../task/show.ts";
import { lastRun, runFacts, segments } from "./autopilot-journal.ts";
import { CHANGE_FILE } from "./capture.ts";
import { changeSize } from "../measure/change.ts";
import { firstReviewWhy, readExternalReview } from "./external-review.ts";
import type { ExternalReview } from "./external-review.ts";
import { readLedger } from "./ledger.ts";
import type { LedgerLine } from "./ledger.ts";
import { ensureClone, readStageLines, recordLines } from "./store.ts";
import type { JournalLine } from "./store.ts";
import { PICKUP_SOURCE_PREFIX, addTokens } from "./transcripts.ts";
import type { TokenRow } from "./transcripts.ts";

export type Fields = Record<string, unknown>;

/** Why a finding's finder or round is not known: a line written before Jig kept them, or one written without them. */
const FINDER_WHY = { old: "recorded before Jig kept who found a finding", none: "nobody said who found it: no --found-by, and no review or verify stage of an autopilot run" };
const ROUND_WHY = { old: "recorded before Jig kept the review round", none: "the task had no autopilot run when the finding was recorded" };

const SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
const STATUSES = ["open", "fixed", "closed", "dismissed"] as const;

/** The size of the change: from the branch while it is there, else from what the end of the run kept. */
async function changeOf(ctx: JigCtx, id: string): Promise<{ change: Fields | null; why: string | null }> {
  const size = await changeSize(ctx, stateGet(ctx, id, "base_commit"), stateGet(ctx, id, "branch"));
  if (size !== undefined) return { change: { commits: size.commits, files: size.files, added: size.added, deleted: size.deleted }, why: null };
  const kept = (readText(paths.join(workspaceDir(ctx, id), CHANGE_FILE)) ?? "").trim().split(" ").map(Number);
  if (kept.length === 4 && kept.every((n) => Number.isInteger(n) && n >= 0)) {
    const [commits, files, added, deleted] = kept as [number, number, number, number];
    return { change: { commits, files, added, deleted }, why: null };
  }
  const based = stateGet(ctx, id, "base_commit") !== "" && stateGet(ctx, id, "branch") !== "";
  return { change: null, why: based ? "the branch is gone and no change size was kept at the end of the run" : "the task has no branch and fork point" };
}

/** The reviews of the task's pull request as housekeeping kept them in the workspace, and why they are null when they are. */
function externalReviewField(ctx: JigCtx, id: string, prUrl: string, missing: Record<string, string>): ExternalReview | null {
  if (prUrl === "") {
    missing["external_review"] = "no pull request is recorded for the task";
    return null;
  }
  const kept = readExternalReview(workspaceDir(ctx, id));
  if (kept === undefined) {
    missing["external_review"] = "read from the forge when housekeeping files the closed task";
    return null;
  }
  if ("unavailable" in kept) {
    missing["external_review"] = kept.unavailable;
    return null;
  }
  const why = firstReviewWhy(kept);
  if (why !== null) missing["external_review.first_review_seconds"] = why;
  return kept;
}

/** Every number of one task that its workspace and git hold. */
export async function deriveTask(ctx: JigCtx, id: string): Promise<Fields> {
  const missing: Record<string, string> = {};
  const cls = stateGet(ctx, id, "class");
  if (cls === "") missing["class"] = "the task has no class";
  const depth = routeDepth(ctx, id).depth;
  const stages = cls === "" ? "" : routeStages(cls, depth);
  const run = lastRun(readAutopilotJournal(ctx, id));
  const facts = runFacts(run);
  if (cls === "") missing["route"] = "the task has no class";
  if (facts === undefined) {
    const why = "the task has no autopilot run";
    for (const k of ["autopilot", "seconds.total", "seconds.waiting_person", "review_rounds"]) missing[k] = why;
  } else {
    if (facts.total === null) missing["seconds.total"] = "the run has not ended";
    if (facts.ended === null) missing["autopilot.ended"] = "the run has not ended";
    if (facts.ended !== null && facts.end_reason === null) missing["autopilot.end_reason"] = "the end of the run gave no reason";
    if (facts.runner === null) missing["autopilot.runner"] = "the run's start named no runner (not a run of a set)";
  }
  const gate = await gateState(ctx, id);
  const design = readText(paths.join(workspaceDir(ctx, id), "design.md"));
  const { change, why } = await changeOf(ctx, id);
  if (change === null && why !== null) missing["change"] = why;
  const prUrl = stateGet(ctx, id, "pr_url");
  if (prUrl === "") missing["pr_url"] = "no pull request is recorded for the task";
  if (stateGet(ctx, id, "status") === "") missing["status"] = "the task has no status";
  if (gate === "") missing["gate"] = "not a T3 or T4 task with a design";
  else {
    if (stateGet(ctx, id, "gate_by") === "") missing["gate.by"] = "nobody has decided at the gate";
    if (design === undefined || gateQuestionCount(design) === undefined) missing["gate.questions"] = "the design has no Gate questions section";
  }
  const externalReview = externalReviewField(ctx, id, prUrl, missing);
  const findings = readLedger(ctx, id);
  const created = stateGet(ctx, id, "created_at");
  if (created === "") missing["created"] = "the task has no created_at";
  const bySeverity: Record<string, number> = {};
  for (const s of SEVERITIES) bySeverity[s] = findings.filter((f) => f.severity === s).length;
  const byStatus: Record<string, number> = {};
  for (const s of STATUSES) byStatus[s] = findings.filter((f) => f.status === s).length;
  return {
    task: id,
    class: cls === "" ? null : cls,
    depth,
    route: stages === "" ? null : stages.split(", "),
    status: stateGet(ctx, id, "status") || null,
    created: created === "" ? null : created,
    autopilot:
      facts === undefined
        ? null
        : {
            mode: facts.mode,
            started: facts.started,
            ended: facts.ended,
            end_reason: facts.end_reason,
            stops: facts.stops,
            repairs: facts.repairs,
            resumes: facts.resumes,
            decides: facts.decides,
            approves: facts.approves,
            runner: facts.runner,
            pickups: facts.pickups,
          },
    stages: segments(run).map((s) => ({ stage: s.stage, from: s.from, to: s.to, seconds: s.seconds })),
    seconds: {
      total: facts?.total ?? null,
      waiting_person: facts === undefined ? null : facts.waiting_person,
      waiting_ci: null,
      waiting_ci_source: "not recorded",
    },
    review_rounds: facts === undefined ? null : facts.review_rounds,
    external_review: externalReview,
    findings: { by_severity: bySeverity, by_status: byStatus },
    gate:
      gate === ""
        ? null
        : {
            state: gate,
            by: stateGet(ctx, id, "gate_by") || null,
            questions: design === undefined ? null : (gateQuestionCount(design) ?? null),
          },
    change,
    pr_url: prUrl === "" ? null : prUrl,
    missing,
  };
}

/** The tokens of a task's stage lines added up: null when there are none, or any stretch's tokens are not known. */
export function sumStageTokens(lines: readonly JournalLine[]): { tokens: TokenRow[] | null; why: string | null } {
  if (lines.length === 0) return { tokens: null, why: "no stage was captured" };
  const lists: TokenRow[][] = [];
  let skipped: string | null = null;
  for (const l of lines) {
    const t = l["tokens"];
    // A stretch the coordinator closed after a pickup is not the task's: it leaves no hole in the sum.
    if (!Array.isArray(t) && typeof l["tokens_source"] === "string" && l["tokens_source"].startsWith(PICKUP_SOURCE_PREFIX)) {
      skipped = l["tokens_source"];
      continue;
    }
    if (!Array.isArray(t)) return { tokens: null, why: typeof l["tokens_source"] === "string" ? l["tokens_source"] : "tokens are not known for a stage" };
    lists.push(t as TokenRow[]);
  }
  if (lists.length === 0) return { tokens: null, why: skipped ?? "no stage was captured" };
  return { tokens: addTokens(lists), why: null };
}

/** The finder and the round of a ledger line for its `finding` row, each with where it came from, or why it is not known. */
export function finderFields(f: LedgerLine): Fields {
  const round = f.round === "" ? Number.NaN : Number(f.round);
  const known = Number.isInteger(round);
  return {
    finder: f.finder === "" ? null : f.finder,
    finder_source: f.finder !== "" ? "the findings ledger" : f.kept ? FINDER_WHY.none : FINDER_WHY.old,
    round: known ? round : null,
    round_source: known ? "the autopilot journal" : f.kept ? ROUND_WHY.none : ROUND_WHY.old,
  };
}

/**
 * What a closed task leaves in the metrics store as its workspace goes to the trash: its `task` row and a `finding` row per row
 * of the ledger, in one transaction. A purge that is tried again writes the same keys, so it repeats nothing. Called before the
 * move; never throws.
 */
export async function recordTask(ctx: JigCtx, id: string, err?: (text: string) => void): Promise<void> {
  try {
    const fields = await deriveTask(ctx, id);
    const { tokens, why } = sumStageTokens(readStageLines(ctx, id).get(id) ?? []);
    const missing = { ...(fields["missing"] as Record<string, string>), ...(tokens === null && why !== null ? { tokens: why } : {}) };
    await ensureClone(ctx);
    recordLines(
      ctx,
      [
        { kind: "task", fields: { ...fields, tokens, missing } },
        ...readLedger(ctx, id).map((f) => ({
          kind: "finding",
          fields: {
            task: id,
            finding: f.id,
            severity: f.severity,
            status: f.status,
            where: f.where === "" || f.where === "-" ? null : f.where,
            summary: f.summary,
            date: f.date === "" ? null : f.date,
            reason: f.reason === "" ? null : f.reason,
            ...finderFields(f),
          },
        })),
      ],
      err,
    );
  } catch {
    // The trash move goes on without its record.
  }
}
