// `jig metrics`: what the tasks of this clone cost, from the metrics store (`.ai/runtime/jig.db`) and from the live workspaces.
// No network, no transcript opened (the tokens are the ones the stage rows kept, the project's spend the days housekeeping recorded), and no file written but the store, which this
// command creates and brings up to date when it is missing or behind (the old journal is imported into it). A live task is derived
// on the spot by the function that writes a closed task's row, so the two cannot disagree; a closed task is its last `task` row.
// The reviews of a task's pull request are the `external_review` field of that row, its CI and times the `ci` and `pull_request` fields
// (read from the forge by housekeeping, never here).

import { RUNNERS } from "../config/registry.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { jsonQuote } from "../json.ts";
import { lowerMedian, nearestRank } from "../measure/stats.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot } from "../storage/revision.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { ACTIVITY_CODEX, activityWhy } from "./activity.ts";
import type { AgentRow } from "./agents.ts";
import { givenByTask } from "./context-given.ts";
import type { GivenStage, TaskGiven } from "./context-given.ts";
import { agentsOf, byAgentType, byContextStage, startReread } from "./report-context.ts";
import { deriveTask, finderFields, sumStageTokens } from "./derive.ts";
import type { Fields } from "./derive.ts";
import { FINDERS, readLedger } from "./ledger.ts";
import { isReviewStage } from "./autopilot-journal.ts";
import { SCHEMA_VERSION, STORE_REL, ensureClone, readEventLines, readEvents, readFindingLines, readStageLines, readTaskLines, storeInfo } from "./store.ts";
import type { JournalLine } from "./store.ts";
import { COST_BASIS, PRICES_AS_OF, costOf } from "./prices.ts";
import { CAUSES, afterPr, shipsOut } from "./ships.ts";
import { spendData } from "./spend.ts";
import { totalTokens } from "./transcripts.ts";
import { verifyOf } from "./verify-runs.ts";
import type { VerifyFigures } from "./verify-runs.ts";
import type { TokenRow } from "./transcripts.ts";

export interface MetricsOptions {
  /** One task only. */
  readonly task?: string | undefined;
  /** Tasks from this day (YYYY-MM-DD) on: created, for a live task, closed for one that left. */
  readonly since?: string | undefined;
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

export interface Summary {
  readonly n: number;
  readonly mean: number | null;
  readonly median: number | null;
  readonly p90: number | null;
}

/** n, mean, lower median and nearest-rank p90 of the values; null statistics when there are none. */
export function summarise(values: readonly number[]): Summary {
  if (values.length === 0) return { n: 0, mean: null, median: null, p90: null };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { n: values.length, mean: round(mean), median: round(lowerMedian(values)), p90: round(nearestRank(values, 0.9)) };
}

/** The ISO week of a `YYYY-MM-DD` day (`2026-W51`), or null. */
export function isoWeek(day: string | null): string | null {
  const m = day === null ? null : /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(day);
  if (m === null) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7) + 3);
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((date.getTime() - thursday.getTime()) / 86400000 - 3 + ((thursday.getUTCDay() + 6) % 7)) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

interface Row {
  readonly fields: Fields;
  readonly live: boolean;
  readonly closed: string | null;
  readonly tokens: TokenRow[] | null;
  readonly tokensWhy: string | null;
  readonly stages: JournalLine[];
  /** The task's `ship` lines. */
  readonly ships: JournalLine[];
  /** The task's findings with their finder and round, each with where it came from: the ledger for a live task, the store's rows for a closed one. */
  readonly findings: Fields[];
  /** The task's refusals by code, from the events of the store. */
  readonly refusals: Record<string, number>;
  /** What the `verify_run` events of the task add up to; null when it has none. */
  readonly verify: VerifyFigures | null;
  /** What the task's resolves named to be read, by stage; null when none was recorded. */
  readonly given: TaskGiven | null;
}

const asObj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The fields of a journal `task` line: everything but its envelope. */
function lineFields(line: JournalLine): Fields {
  const { v: _v, kind: _kind, at: _at, tokens: _tokens, ...rest } = line;
  return rest;
}

/** What a stage line keeps of the activity of its stretch (core/metrics/activity.ts); a line written before Jig kept it has none of them. */
const ACTIVITY = ["source", "session", "subagents", "tool_calls", "tool_errors", "edits", "agents", "agent_seconds", "person_seconds", "ci_seconds", "split_source", "effort", "effort_source"] as const;

/** The task's stage lines as the output names them. */
function stageOut(lines: readonly JournalLine[]): Fields[] {
  return lines.map((l) => ({
    stage: l["stage"] ?? null, from: l["from"] ?? null, to: l["to"] ?? null, seconds: l["seconds"] ?? null, tokens: l["tokens"] ?? null, tokens_source: l["tokens_source"] ?? null,
    ...Object.fromEntries(ACTIVITY.map((k) => [k, l[k] ?? null])),
  }));
}

/** The task's sessions: the distinct ones its stage lines name, or why there are none. */
function sessionsOf(lines: readonly JournalLine[]): { value: string[] | null; why: string | null } {
  if (lines.length === 0) return { value: null, why: "no stage was captured" };
  const named = [...new Set(lines.map((l) => l["session"]).filter((x): x is string => typeof x === "string"))].sort();
  return named.length > 0 ? { value: named, why: null } : { value: null, why: activityWhy(lines[0] as JournalLine, "session") };
}

/** The sum over the task's stage lines of a number each keeps: never a partial sum, as for tokens. */
function subagentsOf(lines: readonly JournalLine[]): { value: number | null; why: string | null } {
  if (lines.length === 0) return { value: null, why: "no stage was captured" };
  let total = 0;
  for (const l of lines) {
    const n = l["subagents"];
    if (typeof n !== "number") return { value: null, why: activityWhy(l, "subagents") };
    total += n;
  }
  return { value: total, why: null };
}

/** The tool calls of the task's stages added up by tool, or why they are not known. */
function callsOf(lines: readonly JournalLine[]): { value: Record<string, number> | null; why: string | null } {
  if (lines.length === 0) return { value: null, why: "no stage was captured" };
  const total: Record<string, number> = {};
  for (const l of lines) {
    const calls = l["tool_calls"];
    if (typeof calls !== "object" || calls === null || Array.isArray(calls)) return { value: null, why: activityWhy(l, "tool_calls") };
    for (const [name, n] of Object.entries(calls)) total[name] = (total[name] ?? 0) + (typeof n === "number" ? n : 0);
  }
  return { value: Object.fromEntries(Object.entries(total).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), why: null };
}

/** The refusals the store holds, by task and then by code. */
function refusalsByTask(ctx: JigCtx): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const e of readEvents(ctx, "refusal")) {
    if (e.task === null) continue;
    const mine = out.get(e.task) ?? {};
    const code = typeof e.data["code"] === "string" ? e.data["code"] : "unknown";
    mine[code] = (mine[code] ?? 0) + 1;
    out.set(e.task, mine);
  }
  return out;
}

/** The number of an `F<n>` id, for the order of the items. */
const findingNumber = (id: unknown): number => Number(String(id).replace(/^F/, "")) || 0;

/** `findings.by_finder` and `findings.items` of one task: the counts by finder (`unknown` for none) and each finding with what is missing of it. */
function findingsOut(group: unknown, rows: readonly Fields[]): Fields {
  const sorted = [...rows].sort((a, b) => findingNumber(a["finding"]) - findingNumber(b["finding"]));
  const reason = (source: unknown): string => (typeof source === "string" && source !== "" ? source : "not recorded");
  const byFinder: Record<string, number> = Object.fromEntries([...FINDERS, "unknown"].map((k) => [k, 0]));
  const items = sorted.map((r) => {
    const finder = typeof r["finder"] === "string" && r["finder"] !== "" ? r["finder"] : null;
    const round = typeof r["round"] === "number" ? r["round"] : null;
    const key = finder !== null && FINDERS.includes(finder) ? finder : "unknown";
    byFinder[key] = (byFinder[key] ?? 0) + 1;
    return {
      finding: r["finding"],
      severity: r["severity"] ?? null,
      status: r["status"] ?? null,
      finder,
      round,
      missing: { ...(finder === null ? { finder: reason(r["finder_source"]) } : {}), ...(round === null ? { round: reason(r["round_source"]) } : {}) },
    };
  });
  return { ...asObj(group), by_finder: byFinder, items };
}

async function collect(ctx: JigCtx, opts: MetricsOptions): Promise<Row[]> {
  const closed = readTaskLines(ctx);
  const storedFindings = readFindingLines(ctx);
  const stageRows = readStageLines(ctx);
  const verifyRuns = verifyOf(ctx);
  const given = givenByTask(ctx);
  const refusals = refusalsByTask(ctx);
  const shipLines = readEventLines(ctx, "ship");
  const shipsOf = (id: string): JournalLine[] => shipLines.filter((l) => l["task"] === id);
  const live = taskIdsWithState(ctx);
  const rows: Row[] = [];
  for (const id of live) {
    if (opts.task !== undefined && id !== opts.task) continue;
    const stages = stageRows.get(id) ?? [];
    const sum = sumStageTokens(stages);
    const ledger = readLedger(ctx, id).map((l): Fields => ({ finding: l.id, severity: l.severity, status: l.status, ...finderFields(l) }));
    rows.push({ fields: await deriveTask(ctx, id), live: true, closed: null, tokens: sum.tokens, tokensWhy: sum.why, stages, ships: shipsOf(id), findings: ledger, refusals: refusals.get(id) ?? {}, verify: verifyRuns.get(id) ?? null, given: given.get(id) ?? null });
  }
  for (const [id, line] of closed) {
    if (live.includes(id) || (opts.task !== undefined && id !== opts.task)) continue;
    const stored = line["tokens"];
    const missing = asObj(line["missing"]);
    rows.push({
      fields: lineFields(line),
      live: false,
      closed: line.at.slice(0, 10),
      tokens: Array.isArray(stored) ? (stored as TokenRow[]) : null,
      tokensWhy: typeof missing["tokens"] === "string" ? missing["tokens"] : "no token data was kept",
      stages: stageRows.get(id) ?? [],
      ships: shipsOf(id),
      findings: storedFindings.filter((l): boolean => l["task"] === id),
      refusals: refusals.get(id) ?? {},
      verify: verifyRuns.get(id) ?? null,
      given: given.get(id) ?? null,
    });
  }
  if (opts.task !== undefined && rows.length === 0) throw new JigError("not-found", `metrics: unknown task: ${opts.task}`);
  const since = opts.since;
  const kept = since === undefined ? rows : rows.filter((r) => (r.closed ?? (r.fields["created"] as string | null) ?? "") >= since && (r.closed ?? (r.fields["created"] as string | null)) !== null);
  return kept.sort((a, b) => (String(a.fields["task"]) < String(b.fields["task"]) ? -1 : 1));
}

interface Out {
  readonly task: Fields;
  readonly cls: string;
  readonly week: string | null;
  readonly seconds: number | null;
  readonly waiting: number | null;
  readonly tokens: TokenRow[] | null;
  readonly tokenTotal: number | null;
  readonly cost: number | null;
  readonly review: number | null;
  /** What the forge holds of the reviews of the task's pull request: null when the task has no reading; `firstSeconds` alone is null for a reading with no review. */
  readonly external: { reviews: number; rounds: number; comments: number; firstSeconds: number | null } | null;
  /** What the forge holds of the CI of the task's pull request: null when the task has no reading. */
  readonly ci: { runs: number; reruns: number; runSeconds: number; runnerWait: number } | null;
  /** Seconds from the task's first autopilot start, or without a run its first stage mark, to the merge of its pull request; null when not known. */
  readonly toMerge: number | null;
  /** Whether the task has an autopilot run: only those are grouped by runner. */
  readonly hasRun: boolean;
  readonly runner: string | null;
  readonly pickups: number;
  readonly verify: VerifyFigures | null;
  readonly given: readonly GivenStage[];
  /** The agent rows of all stretches; null when a stretch's are not known. */
  readonly agents: readonly AgentRow[] | null;
  readonly contextStart: number | null;
  /** The cost after the first ship, null when not known; the ships taken and the causes of the repeated ones. */
  readonly afterCost: number | null;
  readonly shipCount: number;
  readonly shipsRepeated: number;
  readonly shipCauses: Readonly<Record<string, number>>;
  readonly implementModel: string | null;
  readonly firstFindings: number | null;
  readonly stages: ReadonlyArray<{ stage: string; edits: EditsBy | null; seconds: number | null; tokens: TokenRow[] | null; agent: number | null; person: number | null; ci: number | null }>;
}

/** The numbers of a task's `external_review` the summaries take, or null when it has none. */
function externalOf(v: unknown): Out["external"] {
  const e = asObj(v);
  if (typeof e["reviews"] !== "number" || typeof e["rounds"] !== "number" || typeof e["comments"] !== "number") return null;
  return { reviews: e["reviews"], rounds: e["rounds"], comments: e["comments"], firstSeconds: typeof e["first_review_seconds"] === "number" ? e["first_review_seconds"] : null };
}

/** The numbers of a task's `ci` the summaries take, or null when it has none. */
function ciOut(v: unknown): Out["ci"] {
  const c = asObj(v);
  const n = (k: string): number | null => (typeof c[k] === "number" ? (c[k] as number) : null);
  const [runs, reruns, runSeconds, runnerWait] = [n("runs"), n("reruns"), n("run_seconds"), n("runner_wait_seconds")];
  return runs === null || reruns === null || runSeconds === null || runnerWait === null ? null : { runs, reruns, runSeconds, runnerWait };
}

type EditsBy = Readonly<Record<string, { calls: number; repeated: number }>>;

/** Whether a token row was read from another runtime's logs (Codex): edits are read from Claude Code's transcripts only, so it has none. */
const elsewhere = (t: TokenRow): boolean => t.runtime !== undefined;

/** Why an implement stretch that ran in Codex names no model of implement. */
const IMPLEMENT_ELSEWHERE = "an implement stretch ran in Codex, whose edits Jig does not count";

/** Why a model of a stage has no edit figures when its tokens came from another runtime. */
export const EDITS_ELSEWHERE = "edits are read from Claude Code's transcripts only, and this model's tokens came from Codex's session logs";

/** The edits a stage line recorded by model, or null when it recorded none (an older line, or transcripts not read). */
const editsIn = (v: unknown): EditsBy | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as EditsBy) : null);

/**
 * The model of a task's implement: the one with the most edits over its implement stretches, those after the first review stretch left
 * out (they repair what the review read). Null with the reason when there is no such stretch, one has no edits recorded, none made an
 * edit, or two models tie.
 */
export function implementModel(lines: readonly Fields[]): { value: string | null; why: string | null } {
  const reviews = lines.filter((l) => isReviewStage(String(l["stage"]))).map((l) => String(l["from"])).sort();
  const reviewed = reviews[0];
  const implement = lines.filter((l) => l["stage"] === "implement");
  const before = reviewed === undefined ? implement : implement.filter((l) => String(l["from"]) < reviewed);
  const none = (why: string): { value: null; why: string } => ({ value: null, why });
  if (before.length === 0) return none(implement.length === 0 ? "no implement stretch was captured" : "no implement stretch was captured before the first review");
  const calls = new Map<string, number>();
  for (const l of before) {
    // Its edits in Codex are counted nowhere: neither a partial sum nor the reason of a stretch captured before edits were counted.
    if (Array.isArray(l["tokens"]) && (l["tokens"] as TokenRow[]).some(elsewhere)) return none(IMPLEMENT_ELSEWHERE);
    const edits = editsIn(l["edits"]);
    if (edits === null) {
      if (!("edits" in l) || typeof l["tokens_source"] !== "string") return none("an implement stretch was captured before Jig counted edits");
      // A Codex stretch that counted no request has no token row, so only its source says where it ran.
      const said = activityWhy(l, "edits");
      return none(said === ACTIVITY_CODEX ? IMPLEMENT_ELSEWHERE : said);
    }
    for (const [model, e] of Object.entries(edits)) calls.set(model, (calls.get(model) ?? 0) + e.calls);
  }
  const most = Math.max(0, ...calls.values());
  if (most === 0) return none("no edit was made in implement");
  const top = [...calls.entries()].filter(([, n]) => n === most);
  return top.length > 1 ? none("the edits of implement are split evenly between models") : { value: (top[0] as [string, number])[0], why: null };
}

/**
 * The findings of a task's first review round: the review's P0 to P2 of round 1 that were not dismissed. Null with the reason when the
 * rounds are not known or there were none, no review stretch ended, or a finding that could count has no known finder or round.
 */
export function firstReviewFindings(rounds: unknown, lines: readonly Fields[], items: readonly Fields[]): { value: number | null; why: string | null } {
  const none = (why: string): { value: null; why: string } => ({ value: null, why });
  if (typeof rounds !== "number") return none("the task's review rounds are not known");
  if (rounds === 0) return none("the task had no review round");
  if (!lines.some((l) => isReviewStage(String(l["stage"])))) return none("no ended review stretch was captured");
  let count = 0;
  for (const f of items) {
    if (!["P0", "P1", "P2"].includes(String(f["severity"])) || f["status"] === "dismissed") continue;
    const finder = f["finder"] ?? null;
    const round = f["round"] ?? null;
    if ((finder !== null && finder !== "review") || (round !== null && round !== 1)) continue;
    if (finder === null || round === null) return none("a finding's finder or review round is not known");
    count += 1;
  }
  return { value: count, why: null };
}

/** Each model's part of each stage: the stretches it worked in, its tokens and cost in them, and its edits with the share repeated. */
export function byStageModel(stages: ReadonlyArray<{ stage: string; tokens: TokenRow[] | null; edits: EditsBy | null }>): Fields {
  const groups = new Map<string, Map<string, { tokens: TokenRow[] | null; edits: EditsBy | null }[]>>();
  for (const s of stages) {
    const models = new Set([...(s.tokens ?? []).map((t) => t.model), ...Object.keys(s.edits ?? {})]);
    for (const model of models) {
      const mine = groups.get(s.stage) ?? new Map();
      mine.set(model, [...(mine.get(model) ?? []), s]);
      groups.set(s.stage, mine);
    }
  }
  const sorted = <T>(m: ReadonlyMap<string, T>): Array<[string, T]> => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(
    sorted(groups).map(([stage, byModel]) => [
      stage,
      Object.fromEntries(
        sorted(byModel).map(([model, rows]) => {
          const used = rows.map((r) => (r.tokens ?? []).filter((t) => t.model === model)).filter((mine) => mine.length > 0);
          // A row on which the model worked only in another runtime recorded no edits of it: it adds nothing, not a measured zero.
          const away = (r: { tokens: TokenRow[] | null; edits: EditsBy | null }): boolean => {
            const mine = (r.tokens ?? []).filter((t) => t.model === model);
            return !(r.edits !== null && model in r.edits) && mine.length > 0 && mine.every(elsewhere);
          };
          const recorded = rows.flatMap((r) => (r.edits === null || away(r) ? [] : [r.edits[model] ?? { calls: 0, repeated: 0 }]));
          const calls = recorded.length === 0 ? null : recorded.reduce((n, e) => n + e.calls, 0);
          const repeated = recorded.length === 0 ? null : recorded.reduce((n, e) => n + e.repeated, 0);
          return [
            model,
            {
              stages: rows.length,
              tokens: summarise(used.map(totalTokens)),
              cost_usd: summarise(present(used.map((mine) => costOf(mine).cost_usd))),
              edit_calls: calls,
              repeated_edits: repeated,
              repeated_edit_share: calls === null || calls === 0 ? null : round((repeated as number) / calls),
              missing: calls !== null ? {} : Object.fromEntries(["edit_calls", "repeated_edits"].map((k) => [k, rows.some(away) ? EDITS_ELSEWHERE : "no stretch of it recorded edits"])),
            },
          ];
        }),
      ),
    ]),
  );
}

/** By the model of implement, over the tasks that have it and the first round's findings: how many, and how many had none. */
export function byImplementModel(tasks: ReadonlyArray<{ model: string | null; findings: number | null }>): Fields {
  const known = tasks.filter((t): t is { model: string; findings: number } => t.model !== null && t.findings !== null);
  return Object.fromEntries(
    Object.entries(groupBy(known, (t) => t.model)).map(([model, v]) => [
      model,
      { tasks: v.length, first_review_findings: summarise(v.map((t) => t.findings)), first_review_clean_share: round(v.filter((t) => t.findings === 0).length / v.length) },
    ]),
  );
}

/** One row of the output and what the summaries take from it. */
function shape(r: Row): Out {
  const f = r.fields;
  const cost = costOf(r.tokens);
  const missing: Record<string, string> = { ...asObj(f["missing"]) } as Record<string, string>;
  if (r.tokens === null && r.tokensWhy !== null) missing["tokens"] = r.tokensWhy;
  else delete missing["tokens"];
  if (cost.cost_usd === null && cost.cost_missing !== null && r.tokens !== null) missing["cost_usd"] = cost.cost_missing;
  // A line written before Jig read external reviews has no such field at all, which is not the same as a field that is null.
  if (!("external_review" in f)) missing["external_review"] = "recorded before Jig read external reviews";
  // The same for a line written before Jig read CI runs: neither `ci` nor `pull_request` is there.
  if (!("ci" in f)) {
    missing["ci"] = "recorded before Jig read CI runs";
    missing["pull_request"] = "recorded before Jig read CI runs";
  }
  // The size of the context the run's agent started with: the last `start` stretch the capture wrote it to.
  const starts = r.stages.filter((l) => l["stage"] === "start" && "context_start" in l);
  const startLine = starts[starts.length - 1];
  const contextStart = typeof startLine?.["context_start"] === "number" ? startLine["context_start"] : null;
  if (contextStart === null) {
    missing["context_start"] = startLine === undefined ? "no start stretch was captured" : typeof startLine["context_start_source"] === "string" ? startLine["context_start_source"] : "the start stretch's context was not known";
  }
  const hasRun = f["autopilot"] !== null && f["autopilot"] !== undefined;
  // A line written before runs recorded their runner has neither field: it says so, and counts as a run of no runner.
  let autopilot: unknown = f["autopilot"] ?? null;
  if (hasRun && typeof autopilot === "object" && !Array.isArray(autopilot) && !("runner" in (autopilot as object))) {
    autopilot = { ...(autopilot as Fields), runner: null, pickups: "pickups" in (autopilot as object) ? (autopilot as Fields)["pickups"] : 0 };
    missing["autopilot.runner"] = "the line was written before runs recorded their runner";
  }
  if (r.verify === null) missing["verify"] = "no jig verify run was recorded for the task";
  else if (r.verify.seconds_waiting === null) missing["verify.seconds_waiting"] = "no run of the task took the clone, so none started its checks";
  const run = asObj(autopilot);
  const sessions = sessionsOf(r.stages);
  const subagents = subagentsOf(r.stages);
  const calls = callsOf(r.stages);
  for (const [key, got] of [["sessions", sessions], ["subagents", subagents], ["tool_calls", calls]] as const) if (got.value === null && got.why !== null) missing[key] = got.why;
  const stagesSource = f["stages_source"] ?? null;
  if (stagesSource === null && !("stages_source" in missing)) missing["stages_source"] = "the line was written before Jig kept where the stages came from";
  const ships = shipsOut(r.ships);
  const after = afterPr(r.stages, r.ships, typeof run["started"] === "string" ? run["started"] : null, cost.cost_usd);
  Object.assign(missing, after.missing);
  const findings = findingsOut(f["findings"], r.findings);
  const implement = implementModel(r.stages);
  // A ledger that could not be read is no clean first round.
  const firstRound = typeof missing["findings"] === "string" ? { value: null, why: missing["findings"] } : firstReviewFindings(f["review_rounds"], r.stages, findings["items"] as Fields[]);
  if (implement.why !== null) missing["implement_model"] = implement.why;
  if (firstRound.why !== null) missing["first_review_findings"] = firstRound.why;
  if (r.given === null) missing["context_given"] = "no jig context resolve of a stage was recorded for the task";
  else if (r.given.bytesWhy !== null) missing["context_given.bytes"] = r.given.bytesWhy;
  const agents = agentsOf(r.stages);
  const reread = agents.rows === null ? null : startReread(agents.rows, cost.cost_usd, cost.cost_missing);
  if (reread === null) missing["start_reread"] = agents.why as string;
  else Object.assign(missing, reread.missing);
  const date = r.closed ?? (typeof f["created"] === "string" ? f["created"] : null);
  const week = isoWeek(date);
  const secs = asObj(f["seconds"]);
  const task: Fields = {
    task: f["task"],
    live: r.live,
    class: f["class"] ?? null,
    depth: f["depth"] ?? null,
    route: f["route"] ?? null,
    status: f["status"] ?? null,
    created: f["created"] ?? null,
    closed: r.closed,
    week,
    autopilot,
    stages_source: stagesSource,
    stages: f["stages"] ?? [],
    seconds: { total: secs["total"] ?? null, waiting_person: secs["waiting_person"] ?? null, waiting_ci: secs["waiting_ci"] ?? null, waiting_ci_source: secs["waiting_ci_source"] ?? "not recorded" },
    review_rounds: f["review_rounds"] ?? null,
    external_review: f["external_review"] ?? null,
    ci: f["ci"] ?? null,
    pull_request: f["pull_request"] ?? null,
    findings,
    implement_model: implement.value,
    first_review_findings: firstRound.value,
    gate: f["gate"] ?? null,
    change: f["change"] ?? null,
    pr_url: f["pr_url"] ?? null,
    tokens: r.tokens,
    tokens_total: r.tokens === null ? null : totalTokens(r.tokens),
    context_start: contextStart,
    stages_tokens: stageOut(r.stages),
    context_given: r.given?.stages ?? null,
    start_reread: reread?.value ?? null,
    verify: r.verify,
    sessions: sessions.value,
    subagents: subagents.value,
    tool_calls: calls.value,
    refusals: r.refusals,
    cost_usd: cost.cost_usd,
    cost_note: cost.cost_note,
    ships,
    after_pr: after.value,
    missing,
  };
  return {
    task,
    cls: typeof f["class"] === "string" ? f["class"] : "unclassified",
    week,
    seconds: typeof secs["total"] === "number" ? secs["total"] : null,
    waiting: typeof secs["waiting_person"] === "number" ? secs["waiting_person"] : null,
    tokens: r.tokens,
    tokenTotal: r.tokens === null ? null : totalTokens(r.tokens),
    cost: cost.cost_usd,
    review: typeof f["review_rounds"] === "number" ? f["review_rounds"] : null,
    external: externalOf(f["external_review"]),
    ci: ciOut(f["ci"]),
    toMerge: typeof asObj(f["pull_request"])["seconds_to_merge"] === "number" ? (asObj(f["pull_request"])["seconds_to_merge"] as number) : null,
    hasRun,
    runner: typeof run["runner"] === "string" ? run["runner"] : null,
    pickups: typeof run["pickups"] === "number" ? run["pickups"] : 0,
    verify: r.verify,
    given: r.given?.stages ?? [],
    agents: agents.rows,
    contextStart,
    implementModel: implement.value,
    firstFindings: firstRound.value,
    afterCost: typeof after.value?.["cost_usd"] === "number" ? after.value["cost_usd"] : null,
    shipCount: r.ships.length,
    shipsRepeated: ships["repeated"] as number,
    shipCauses: ships["by_cause"] as Record<string, number>,
    stages: r.stages.map((l) => ({
      stage: String(l["stage"]),
      edits: editsIn(l["edits"]),
      seconds: typeof l["seconds"] === "number" ? l["seconds"] : null,
      tokens: Array.isArray(l["tokens"]) ? (l["tokens"] as TokenRow[]) : null,
      agent: typeof l["agent_seconds"] === "number" ? l["agent_seconds"] : null,
      person: typeof l["person_seconds"] === "number" ? l["person_seconds"] : null,
      ci: typeof l["ci_seconds"] === "number" ? l["ci_seconds"] : null,
    })),
  };
}

const present = (xs: ReadonlyArray<number | null>): number[] => xs.filter((x): x is number => x !== null);

/** The group of tasks the summaries of by_class and by_week share. */
function taskGroup(rows: readonly Out[]): Fields {
  return {
    tasks: rows.length,
    seconds: summarise(present(rows.map((r) => r.seconds))),
    tokens: summarise(present(rows.map((r) => r.tokenTotal))),
    cost_usd: summarise(present(rows.map((r) => r.cost))),
    review_rounds: summarise(present(rows.map((r) => r.review))),
    external_reviews: summarise(present(rows.map((r) => r.external?.reviews ?? null))),
    external_review_rounds: summarise(present(rows.map((r) => r.external?.rounds ?? null))),
    external_review_comments: summarise(present(rows.map((r) => r.external?.comments ?? null))),
    first_review_seconds: summarise(present(rows.map((r) => r.external?.firstSeconds ?? null))),
    // A task with no run is absent from these, not a zero.
    verify_runs: summarise(present(rows.map((r) => r.verify?.runs ?? null))),
    verify_red: summarise(present(rows.map((r) => r.verify?.red ?? null))),
    verify_seconds: summarise(present(rows.map((r) => r.verify?.seconds ?? null))),
    ci_runs: summarise(present(rows.map((r) => r.ci?.runs ?? null))),
    ci_reruns: summarise(present(rows.map((r) => r.ci?.reruns ?? null))),
    ci_run_seconds: summarise(present(rows.map((r) => r.ci?.runSeconds ?? null))),
    ci_runner_wait_seconds: summarise(present(rows.map((r) => r.ci?.runnerWait ?? null))),
    seconds_to_merge: summarise(present(rows.map((r) => r.toMerge))),
  };
}

function groupBy<T>(rows: readonly T[], key: (r: T) => string | null, order?: (a: string, b: string) => number): Record<string, T[]> {
  const by = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r) ?? "unknown";
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const keys = [...by.keys()].sort(order ?? ((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  return Object.fromEntries(keys.map((k) => [k, by.get(k) as T[]]));
}

/** Seconds of waiting for a person over seconds of the runs, across the tasks that have both. */
function waitingShare(rows: readonly Out[]): number | null {
  const both = rows.filter((r) => r.seconds !== null && r.waiting !== null);
  const total = both.reduce((n, r) => n + (r.seconds as number), 0);
  return total > 0 ? round(both.reduce((n, r) => n + (r.waiting as number), 0) / total) : null;
}

/** Dollars after the pull request over dollars of the whole task, across the tasks that have both. */
function afterShare(rows: readonly Out[]): number | null {
  const both = rows.filter((r) => r.afterCost !== null && r.cost !== null);
  const total = both.reduce((n, r) => n + (r.cost as number), 0);
  return total > 0 ? round(both.reduce((n, r) => n + (r.afterCost as number), 0) / total) : null;
}

/** What a class says of its tasks' pull requests: the cost after them, and the ships again and by what. */
function shipGroup(rows: readonly Out[]): Fields {
  return {
    after_pr_cost_usd: summarise(present(rows.map((r) => r.afterCost))),
    after_pr_share: afterShare(rows),
    ships_repeated: summarise(rows.filter((r) => r.shipCount > 0).map((r) => r.shipsRepeated)),
    ships_by_cause: Object.fromEntries(CAUSES.map((c) => [c, rows.reduce((n, r) => n + (r.shipCauses[c] ?? 0), 0)])),
  };
}

const RUNNER_ORDER = [...RUNNERS, "none"];

const CLASS_ORDER = ["T0", "T1", "T2", "T3", "T4", "unclassified"];

/** The order of group names: those of `order` first, in its order, then the rest by name. */
const byOrder = (order: readonly string[]) => (a: string, b: string): number => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || (a < b ? -1 : 1);

/** The median of one statistics object of a group of the summary, `null` when it has none. */
const medianOf = (group: Fields, key: string): number | null => (asObj(group[key])["median"] as number | null) ?? null;

/** The summaries of by_class, by_week, by_runner, by_model, by_stage, by_stage_model, by_implement_model, by_context_stage and by_agent_type. */
function summary(rows: readonly Out[]): Fields {
  const byClass = groupBy(rows, (r) => r.cls, byOrder(CLASS_ORDER));
  const byModel = new Map<string, { tokens: number[]; cost: Array<number | null> }>();
  for (const r of rows) {
    for (const model of new Set((r.tokens ?? []).map((t) => t.model))) {
      const mine = (r.tokens ?? []).filter((t) => t.model === model);
      const m = byModel.get(model) ?? { tokens: [], cost: [] };
      m.tokens.push(totalTokens(mine));
      m.cost.push(costOf(mine).cost_usd);
      byModel.set(model, m);
    }
  }
  const byRunner = groupBy(
    rows.filter((r) => r.hasRun),
    (r) => r.runner ?? "none",
    byOrder(RUNNER_ORDER),
  );
  const stages = rows.flatMap((r) => r.stages);
  const byStage = groupBy(stages, (s) => s.stage);
  return {
    by_class: Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, { ...taskGroup(v), waiting_share: waitingShare(v), ...shipGroup(v) }])),
    by_week: Object.fromEntries(Object.entries(groupBy(rows, (r) => r.week)).map(([k, v]) => [k, taskGroup(v)])),
    by_runner: Object.fromEntries(
      Object.entries(byRunner).map(([k, v]) => [
        k,
        {
          ...taskGroup(v),
          context_start: summarise(present(v.map((r) => r.contextStart))),
          picked_up: v.filter((r) => r.pickups > 0).length,
          pickups: v.reduce((n, r) => n + r.pickups, 0),
        },
      ]),
    ),
    by_model: Object.fromEntries(
      [...byModel.keys()].sort().map((k) => {
        const m = byModel.get(k) as { tokens: number[]; cost: Array<number | null> };
        return [k, { tasks: m.tokens.length, tokens: summarise(m.tokens), cost_usd: summarise(present(m.cost)) }];
      }),
    ),
    by_stage: Object.fromEntries(
      Object.entries(byStage).map(([k, v]) => [
        k,
        {
          stages: v.length,
          seconds: summarise(present(v.map((s) => s.seconds))),
          tokens: summarise(present(v.map((s) => (s.tokens === null ? null : totalTokens(s.tokens))))),
          cost_usd: summarise(present(v.map((s) => (s.tokens === null ? null : costOf(s.tokens).cost_usd)))),
          agent_seconds: summarise(present(v.map((s) => s.agent))),
          person_seconds: summarise(present(v.map((s) => s.person))),
          ci_seconds: summarise(present(v.map((s) => s.ci))),
        },
      ]),
    ),
    by_stage_model: byStageModel(stages),
    by_implement_model: byImplementModel(rows.map((r) => ({ model: r.implementModel, findings: r.firstFindings }))),
    by_context_stage: byContextStage(rows.map((r) => r.given), summarise),
    by_agent_type: byAgentType(rows.flatMap((r) => (r.agents === null ? [] : [r.agents])), summarise),
  };
}

/** The `data` of `jig metrics --json`. */
export async function metricsData(ctx: JigCtx, opts: MetricsOptions): Promise<Fields> {
  await ensureClone(ctx);
  const info = storeInfo(ctx);
  // A store a newer Jig made is not read by guesswork: the numbers it holds may mean something this code does not know.
  if (info.version !== null && info.version > SCHEMA_VERSION) {
    throw new JigError("failed", `metrics: ${STORE_REL} has schema ${info.version}; this Jig reads up to ${SCHEMA_VERSION}: update Jig`);
  }
  const out = (await collect(ctx, opts)).map(shape);
  return {
    journal: STORE_REL,
    journal_version: SCHEMA_VERSION,
    project_id: info.project_id,
    unplaced_lines: info.unplaced,
    prices_as_of: PRICES_AS_OF,
    cost_basis: COST_BASIS,
    project: paths.basename(cloneRoot(ctx.root)),
    tasks: out.map((o) => o.task),
    summary: summary(out),
    // The project's own spend, not the tasks': `--task` does not narrow it.
    spend: spendData(ctx, opts.since),
  };
}

/** JSON with every string quoted as the envelope's contract has it (`jsonQuote`). */
export function toJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return jsonQuote(v);
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `[${v.map(toJson).join(",")}]`;
  return `{${Object.entries(v as Record<string, unknown>)
    .filter(([, x]) => x !== undefined)
    .map(([k, x]) => `${jsonQuote(k)}:${toJson(x)}`)
    .join(",")}}`;
}

const dash = (v: number | null, f: (n: number) => string): string => (v === null ? "-" : f(v));
const hours = (s: number): string => (s >= 3600 ? `${(s / 3600).toFixed(1)}h` : s >= 60 ? `${Math.round(s / 60)}m` : `${s}s`);
const tok = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** The report for a person: a line a task, then the summary by class. */
export function metricsText(data: Fields): string {
  const tasks = data["tasks"] as Fields[];
  const lines = [`metrics: ${tasks.length} task(s), cost at Anthropic API list prices of ${data["prices_as_of"] as string} (an estimate; a subscription is not billed per token)`];
  for (const t of tasks) {
    const secs = asObj(t["seconds"]);
    const findings = asObj(asObj(t["findings"])["by_severity"]);
    const blocking = ["P0", "P1", "P2"].reduce((n, s) => n + (typeof findings[s] === "number" ? (findings[s] as number) : 0), 0);
    const after = t["after_pr"] === null || t["after_pr"] === undefined ? null : asObj(t["after_pr"]);
    const repeated = typeof asObj(t["ships"])["repeated"] === "number" ? (asObj(t["ships"])["repeated"] as number) : 0;
    const run = t["autopilot"] === null || t["autopilot"] === undefined ? undefined : asObj(t["autopilot"]);
    const pickups = typeof run?.["pickups"] === "number" ? run["pickups"] : 0;
    const external = asObj(t["external_review"]);
    const verify = t["verify"] === null || t["verify"] === undefined ? undefined : asObj(t["verify"]);
    const ci = asObj(t["ci"]);
    lines.push(
      [
        `${t["task"] as string}${t["live"] === true ? "" : " (closed)"}`,
        (t["class"] as string | null) ?? "unclassified",
        `time ${dash(secs["total"] as number | null, hours)}`,
        `waiting ${dash(secs["waiting_person"] as number | null, hours)}`,
        `tokens ${dash(t["tokens_total"] as number | null, tok)}`,
        `$${dash(t["cost_usd"] as number | null, (n) => n.toFixed(2))}`,
        ...(typeof after?.["cost_usd"] !== "number" ? [] : [`after PR $${after["cost_usd"].toFixed(2)}${typeof after["cost_share"] === "number" ? ` (${Math.round(after["cost_share"] * 100)}%)` : ""}`]),
        ...(repeated > 0 ? [`reships ${repeated}`] : []),
        `review rounds ${dash(t["review_rounds"] as number | null, String)}`,
        typeof external["reviews"] === "number" ? `external reviews ${external["reviews"]} (${external["rounds"] as number} rounds)` : "external reviews -",
        typeof ci["runs"] === "number" ? `ci ${ci["runs"]} runs, ${ci["reruns"] as number} reruns, ${ci["red_runs"] as number} red` : "ci -",
        typeof asObj(t["missing"])["findings"] === "string" ? "findings -" : `findings P0-P2 ${blocking}`,
        verify === undefined ? "verify -" : `verify ${verify["runs"] as number} (red ${verify["red"] as number}, ${hours(verify["seconds"] as number)})`,
        ...(run === undefined ? [] : [`runner ${typeof run["runner"] === "string" ? run["runner"] : "-"}`]),
        ...(pickups > 0 ? [`picked up ${pickups}`] : []),
      ].join("  "),
    );
  }
  const byClass = asObj(asObj(data["summary"])["by_class"]);
  for (const [cls, g] of Object.entries(byClass)) {
    const group = asObj(g);
    const med = (k: string): number | null => medianOf(group, k);
    lines.push(
      `${cls}: ${group["tasks"] as number} task(s), median time ${dash(med("seconds"), hours)}, tokens ${dash(med("tokens"), tok)}, $${dash(med("cost_usd"), (n) => n.toFixed(2))}, waiting share ${dash(group["waiting_share"] as number | null, (n) => `${Math.round(n * 100)}%`)}, after PR share ${dash(group["after_pr_share"] as number | null, (n) => `${Math.round(n * 100)}%`)}, external review rounds ${dash(med("external_review_rounds"), String)}, verify runs ${dash(med("verify_runs"), String)}, verify time ${dash(med("verify_seconds"), hours)}`,
    );
  }
  const byRunner = asObj(asObj(data["summary"])["by_runner"]);
  for (const [runner, g] of Object.entries(byRunner)) {
    const group = asObj(g);
    const med = (k: string): number | null => medianOf(group, k);
    lines.push(
      `runner ${runner}: ${group["tasks"] as number} task(s), median time ${dash(med("seconds"), hours)}, tokens ${dash(med("tokens"), tok)}, context at start ${dash(med("context_start"), tok)}, picked up ${group["picked_up"] as number}`,
    );
  }
  for (const [model, g] of Object.entries(asObj(asObj(data["summary"])["by_implement_model"]))) {
    const group = asObj(g);
    lines.push(
      `implement on ${model}: ${group["tasks"] as number} task(s), first review P0-P2 median ${dash(medianOf(group, "first_review_findings"), String)}, without any ${Math.round((group["first_review_clean_share"] as number) * 100)}%`,
    );
  }
  for (const [stage, g] of Object.entries(asObj(asObj(data["summary"])["by_context_stage"]))) {
    const group = asObj(g);
    lines.push(
      `context given at ${stage}: ${group["tasks"] as number} task(s), median ${dash(medianOf(group, "documents"), String)} documents, ${dash(medianOf(group, "bytes"), (n) => `${Math.round(n / 1024)} KB`)}`,
    );
  }
  for (const [type, g] of Object.entries(asObj(asObj(data["summary"])["by_agent_type"]))) {
    const group = asObj(g);
    lines.push(
      `agents ${type}: ${group["agents"] as number} started, median start ${dash(medianOf(group, "start"), tok)} tokens, start re-read ${tok(group["reread_tokens"] as number)} tokens, $${dash(group["cost_usd"] as number | null, (n) => n.toFixed(2))}`,
    );
  }
  const spend = asObj(data["spend"]);
  if (typeof spend["days"] === "number" && spend["days"] > 0) {
    const usd = (v: unknown): string => (typeof v === "number" ? `$${v.toFixed(2)}` : "-");
    const share = typeof spend["unattributed_share"] === "number" ? ` (${Math.round(spend["unattributed_share"] * 100)}%)` : "";
    lines.push(
      `spend: ${usd(spend["cost_usd"])} over ${spend["days"]} day(s) ${spend["from"] as string}..${spend["to"] as string}, tasks ${usd(spend["tasks_cost_usd"])}, outside tasks ${usd(spend["unattributed_cost_usd"])}${share}`,
    );
  } else {
    // A capture that could not read says why (`missing.tokens` after its prefix); without one, the general line.
    const why = asObj(spend["missing"])["tokens"];
    const said = typeof why === "string" ? why.replace(/^no day was recorded: /, "") : "";
    lines.push(said === "" || said === "housekeeping records the project's spend once a day" ? "spend: not recorded yet (housekeeping records it once a day)" : `spend: not recorded yet: ${said}`);
  }
  const capture = asObj(spend["missing"])["capture"];
  if (typeof capture === "string" && typeof spend["days"] === "number" && spend["days"] > 0) lines.push(`spend: the last capture read nothing: ${capture}`);
  const unplaced = data["unplaced_lines"];
  if (typeof unplaced === "number" && unplaced > 0) lines.push(`${unplaced} line(s) of .ai/runtime/extract.jsonl could not be placed in ${data["journal"] as string}; they are kept as events of kind unplaced`);
  return `${lines.join("\n")}\n`;
}
