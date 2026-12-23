// What each `jig task ship` leaves in the metrics store and what `jig metrics` makes of it: the line of a ship (when it began and
// ended, how far it went, why it was needed again) and the two readings of the lines: how many ships a task took and by what they
// were caused, and what the task cost after its first ship, the pull request, until it was merged. The lines are events of kind
// `ship` (the `ship` table has only its keys, and gets its columns in a later migration, so no schema change was needed).
//
// A ship's cost is not a number of its own: the tokens of a stretch are split where the first ship began (core/metrics/capture.ts)
// and the split is read back here. A stretch captured before that split existed, or one whose tokens are unknown, makes the
// whole number unknown: a partial sum is never given.

import type { Ctx } from "../context.ts";
import { costOf } from "./prices.ts";
import { ensureClone, readEventLines, recordLines } from "./store.ts";
import type { JournalLine, Sink } from "./store.ts";
import { PICKUP_SOURCE_PREFIX, addTokens, ownedFiles, ownedTokens, totalTokens, withCodex } from "./transcripts.ts";
import type { RootKind, TokenResult, TokenRow } from "./transcripts.ts";

type Fields = Record<string, unknown>;

/** How far a ship went: `committed` and `pushed` stop at the level, `opened` has a pull request that was not merged by this ship. */
export type ShipOutcome = "committed" | "pushed" | "opened" | "merged" | "not-merged" | "landed" | "not-landed" | "failed";

/** What a ship knows about itself when it ends; the line adds its number and its cause. */
export interface ShipFacts {
  /** When the ship began (UTC): the boundary of the task's cost before and after the pull request is the first one's. */
  readonly from: string;
  readonly level: string;
  readonly draft: boolean;
  readonly pr_url: string | null;
  readonly head: string | null;
  readonly outcome: ShipOutcome;
  /** The forge's code for a ship that did not merge, `conflict` or `review` for one that did not land; null for none. */
  readonly code: string | null;
}

export const CAUSES = ["ci", "conflict", "refused", "unknown"] as const;
export type Cause = (typeof CAUSES)[number];

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Why the ship after this one was needed, as far as this one says. `cause_code` is its code, or its outcome when it had none. */
export function causeOf(previous: { readonly outcome: string; readonly code: string | null }): { cause: Cause; cause_code: string } {
  const code = previous.code;
  const cause: Cause = code === "ci-red" || code === "ci-none" || code === "ci-pending" ? "ci" : code === "conflict" ? "conflict" : code === "forge-refused" || code === "notes-stale" ? "refused" : "unknown";
  return { cause, cause_code: code ?? previous.outcome };
}

/** Keeps the line of a ship: its number among the task's ships and the cause from the one before. Never throws. */
export async function recordShip(ctx: Pick<Ctx, "root" | "clock" | "exec">, id: string, s: ShipFacts, err?: Sink): Promise<void> {
  try {
    const before = readEventLines(ctx, "ship", id);
    const last = before[before.length - 1];
    const cause = last === undefined ? { cause: null, cause_code: null } : causeOf({ outcome: String(last["outcome"] ?? ""), code: typeof last["code"] === "string" ? last["code"] : null });
    await ensureClone(ctx);
    recordLines(ctx, [{ kind: "ship", fields: { task: id, n: before.length + 1, ...s, ...cause } }], err);
  } catch {
    // The measurement is not what the command is for.
  }
}

// --- the reading -------------------------------------------------------------------------------------------------------------

const when = (v: unknown): number => (typeof v === "string" ? Date.parse(v) : Number.NaN);

/** The ships of a task as the output names them: how many, how many again, by what cause, and each one. */
export function shipsOut(lines: readonly JournalLine[]): Fields {
  const sorted = [...lines].sort((a, b) => (Number(a["n"]) || 0) - (Number(b["n"]) || 0) || when(a.at) - when(b.at));
  const byCause: Record<string, number> = Object.fromEntries(CAUSES.map((c) => [c, 0]));
  const items = sorted.map((l) => {
    const cause = typeof l["cause"] === "string" ? l["cause"] : null;
    if (cause !== null) byCause[cause] = (byCause[cause] ?? 0) + 1;
    return {
      n: typeof l["n"] === "number" ? l["n"] : null,
      from: l["from"] ?? null,
      at: l.at,
      level: l["level"] ?? null,
      draft: l["draft"] ?? null,
      outcome: l["outcome"] ?? null,
      code: l["code"] ?? null,
      cause,
      cause_code: l["cause_code"] ?? null,
    };
  });
  return { count: lines.length, repeated: Math.max(0, lines.length - 1), by_cause: byCause, items };
}

const NO_SPLIT = "a stretch after the first ship was captured by a Jig that did not split it";
const NO_AFTER = "tokens after the pull request are not known for a stage";
const UNCOVERED = "a later ship began outside every captured stretch, so the work after the first ship is not known";
/** The `source` of a stage row closed by a stage mark (MARKS_SOURCE of core/metrics/marks.ts, which imports this module). */
const MARKS = "stage marks";

/**
 * The tokens spent after the boundary, from the stage lines: null with the reason when any stretch past it is not known. A stretch
 * closed while the first ship ran (it ends by `firstEnd`, the first ship's own end) could not see its line, which is written as the
 * ship ends: the ship's stage mark at its commit is one. It is before the pull request: no agent works while its ship command runs.
 * A later ship (`laterFroms`, when each began) that no captured stretch was open at, after a stretch of the stage marks, is unknown:
 * the marks' `end` at a ship's commit closes nothing when the last mark is the previous ship's `end`, so a fix made between two
 * ships with no stage entered is in no stretch, and the sum would be a zero that was never measured. After a run's own stretch the
 * work is the coordinator's, which `after_pr` leaves out by design.
 */
function tokensAfter(stages: readonly JournalLine[], boundary: number, firstEnd: number, laterFroms: readonly number[]): { tokens: TokenRow[] | null; why: string | null } {
  if (stages.length === 0) return { tokens: null, why: "no stage was captured" };
  const lists: TokenRow[][] = [];
  const kept: JournalLine[] = [];
  for (const l of stages) {
    // The same lines the task's total leaves out: a stretch the coordinator closed after a pickup is not the task's.
    if (!Array.isArray(l["tokens"]) && typeof l["tokens_source"] === "string" && l["tokens_source"].startsWith(PICKUP_SOURCE_PREFIX)) continue;
    kept.push(l);
    if (when(l["to"]) <= boundary) continue;
    if (!("tokens_after_pr" in l) && when(l["to"]) <= firstEnd) continue;
    if (!("tokens_after_pr" in l)) return { tokens: null, why: NO_SPLIT };
    const after = l["tokens_after_pr"];
    if (!Array.isArray(after)) return { tokens: null, why: typeof l["tokens_after_pr_source"] === "string" ? l["tokens_after_pr_source"] : NO_AFTER };
    lists.push(after as TokenRow[]);
  }
  const uncovered = (f: number): boolean => {
    if (kept.some((l) => when(l["from"]) <= f && f <= when(l["to"]))) return false;
    const before = kept.filter((l) => when(l["to"]) < f).sort((x, y) => when(x["to"]) - when(y["to"])).at(-1);
    return before?.["source"] === MARKS;
  };
  if (laterFroms.some(uncovered)) return { tokens: null, why: UNCOVERED };
  // A measured zero when no captured stretch reaches past the one ship.
  return { tokens: addTokens(lists), why: null };
}

/**
 * What the task cost after its first ship and until a ship merged it, with the cost before and the share after. `runStarted`
 * is the last autopilot run's start and `totalCost` the task's whole cost; either may be null. The value is null, with
 * `after_pr` among `missing`, when no ship was recorded; every number that cannot be told is null with its reason.
 */
export function afterPr(stages: readonly JournalLine[], ships: readonly JournalLine[], runStarted: string | null, totalCost: number | null): { value: Fields | null; missing: Record<string, string> } {
  if (ships.length === 0) return { value: null, missing: { after_pr: "no jig task ship was recorded for the task" } };
  const missing: Record<string, string> = {};
  const begun = ships.map((l) => when(l["from"])).filter((n) => !Number.isNaN(n));
  const boundary = Math.min(...begun);
  const from = ships.find((l) => when(l["from"]) === boundary)?.["from"] as string;
  const landed = ships.filter((l) => l["outcome"] === "merged" || l["outcome"] === "landed").sort((a, b) => when(a.at) - when(b.at))[0];
  const merged = landed === undefined ? null : landed.at;
  let seconds: number | null = null;
  if (merged === null) missing["after_pr.merged"] = missing["after_pr.seconds"] = "no jig task ship merged the pull request";
  else seconds = Math.round((when(merged) - boundary) / 1000);
  const start = runStarted === null ? Number.NaN : when(runStarted);
  let before: number | null = null;
  if (runStarted === null) missing["after_pr.seconds_before"] = "the task has no autopilot run";
  else if (Number.isNaN(start) || start > boundary) missing["after_pr.seconds_before"] = "the last autopilot run started after the first ship";
  else before = Math.round((boundary - start) / 1000);

  const first = ships.find((l) => when(l["from"]) === boundary);
  const later = ships.filter((l) => l !== first).map((l) => when(l["from"])).filter((n) => !Number.isNaN(n));
  const { tokens, why } = tokensAfter(stages, boundary, first === undefined ? boundary : when(first.at), later);
  if (tokens === null && why !== null) missing["after_pr.tokens"] = why;
  const cost = tokens === null ? null : costOf(tokens);
  if (tokens === null) missing["after_pr.cost_usd"] = why ?? NO_AFTER;
  else if (cost !== null && cost.cost_usd === null) missing["after_pr.cost_usd"] = cost.cost_missing ?? "the cost is not known";
  const usd = cost === null ? null : cost.cost_usd;
  return {
    value: {
      from,
      merged,
      seconds_before: before,
      seconds,
      tokens,
      tokens_total: tokens === null ? null : totalTokens(tokens),
      cost_usd: usd,
      cost_before_usd: usd !== null && totalCost !== null ? round(totalCost - usd) : null,
      cost_share: usd !== null && totalCost !== null && totalCost > 0 ? round(usd / totalCost) : null,
    },
    missing,
  };
}

/**
 * The fields a captured stretch adds for the cost after the pull request: when the task's first ship began inside it or before it,
 * the tokens from that instant on (`tokens_after_pr`, its source, and `after_pr_from`), read now because `jig metrics` opens no
 * transcript. `kind` is the capture's own way of finding the task's transcripts (core/metrics/transcripts.ts). A stretch that ends by
 * the time the first ship began, or a task with no ship, adds nothing. Instants are compared as instants, not as strings. Never throws.
 */
export function afterPrFields(ctx: Pick<Ctx, "root" | "clock" | "env">, id: string, seg: { readonly from: string; readonly to: string }, got: TokenResult, kind: RootKind): Fields {
  try {
    const begun = readEventLines(ctx, "ship", id)
      .map((l) => l["from"])
      .filter((f): f is string => typeof f === "string" && !Number.isNaN(Date.parse(f)));
    if (begun.length === 0) return {};
    const boundary = begun.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
    if (Date.parse(boundary) >= Date.parse(seg.to)) return {};
    // A stretch that began after the ship is wholly after it: its tokens are the whole of what it measured.
    const afterFrom = Date.parse(boundary) > Date.parse(seg.from) ? boundary : seg.from;
    const q = { task: id, from: afterFrom, to: seg.to };
    // Read as the stretch was: an autopilot stretch's tokens include Codex's logs (`withCodex`), a stage mark's are Claude Code's.
    const claude = (): TokenResult => ownedTokens(ownedFiles(ctx, q, kind), q);
    const after = afterFrom === seg.from || got.tokens === null ? got : kind === "autopilot" ? withCodex(ctx, claude(), q) : claude();
    return { tokens_after_pr: after.tokens, tokens_after_pr_source: after.source, after_pr_from: afterFrom };
  } catch {
    return {};
  }
}
