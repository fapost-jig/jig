// What `jig metrics` says of context: the knowledge `jig context resolve` named by stage (context-given.ts) and the
// subagents' start read again (agents.ts). Pure functions over what the store holds; an unknown is null with its reason,
// never a zero or a part of a sum.

import { ACTIVITY_CODEX, activityWhy } from "./activity.ts";
import type { AgentRow } from "./agents.ts";
import type { GivenStage } from "./context-given.ts";
import { costOf } from "./prices.ts";
import type { JournalLine } from "./store.ts";
import { PICKUP_SOURCE_PREFIX } from "./transcripts.ts";
import type { TokenRow } from "./transcripts.ts";

/**
 * The agent rows of every stretch of a task, or why they are not all known: a stretch with no tokens (a pickup's is skipped,
 * as in the token sum), one that ran in Codex, or one that keeps no agents (an older row).
 */
export function agentsOf(lines: readonly JournalLine[]): { rows: AgentRow[] | null; why: string | null } {
  const none = (why: string): { rows: null; why: string } => ({ rows: null, why });
  const rows: AgentRow[] = [];
  let counted = 0;
  let skipped: string | null = null;
  for (const line of lines) {
    const tokens = line["tokens"];
    const source = line["tokens_source"];
    if (!Array.isArray(tokens)) {
      if (typeof source === "string" && source.startsWith(PICKUP_SOURCE_PREFIX)) {
        skipped = source;
        continue;
      }
      return none(typeof source === "string" ? source : "tokens are not known for a stage");
    }
    if ((tokens as TokenRow[]).some((t) => t.runtime !== undefined)) return none(ACTIVITY_CODEX);
    const agents = line["agents"];
    if (!Array.isArray(agents)) return none(activityWhy(line, "agents"));
    rows.push(...(agents as AgentRow[]));
    counted += 1;
  }
  return counted === 0 ? none(skipped ?? "no stage was captured") : { rows, why: null };
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The price of the start read again: cache reads, null with the reason when any row cannot be priced. */
function rereadCost(rows: readonly AgentRow[]): { cost_usd: number | null; why: string | null } {
  const cost = costOf(rows.map((r) => ({ model: r.model, speed: r.speed, messages: 0, input: 0, output: 0, cache_read: r.reread, cache_write_5m: 0, cache_write_1h: 0 })));
  return { cost_usd: cost.cost_usd, why: cost.cost_missing };
}

const rereadTokens = (rows: readonly AgentRow[]): number => rows.reduce((n, r) => n + r.reread, 0);

/** `start_reread` of one task, and what is missing of it by dotted name. `taskCost` is the task's own `cost_usd`. */
export function startReread(rows: readonly AgentRow[], taskCost: number | null, taskCostWhy: string | null) {
  const cost = rereadCost(rows);
  const share = cost.cost_usd === null || taskCost === null || taskCost === 0 ? null : round(cost.cost_usd / taskCost);
  const missing: Record<string, string> = {};
  if (cost.why !== null) missing["start_reread.cost_usd"] = cost.why;
  if (share === null) missing["start_reread.cost_share"] = cost.why ?? taskCostWhy ?? "the task cost nothing";
  return { value: { agents: new Set(rows.map((r) => r.agent)).size, tokens: rereadTokens(rows), cost_usd: cost.cost_usd, cost_share: share }, missing };
}

const grouped = <T>(items: readonly T[], key: (x: T) => string): Array<[string, T[]]> => {
  const by = new Map<string, T[]>();
  for (const x of items) by.set(key(x), [...(by.get(key(x)) ?? []), x]);
  return [...by].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
};

/** By stage, over the tasks with a record of it: how many documents and bytes a task was given. */
export function byContextStage<S>(tasks: ReadonlyArray<readonly GivenStage[]>, summarise: (values: readonly number[]) => S) {
  return Object.fromEntries(
    grouped(tasks.flat(), (s) => s.stage).map(([stage, v]) => [
      stage,
      { tasks: v.length, documents: summarise(v.map((s) => s.documents)), bytes: summarise(v.flatMap((s) => (s.bytes === null ? [] : [s.bytes]))) },
    ]),
  );
}

/** By agent type, over the tasks whose agents are all known: the subagents, their start, calls, and the start read again with its price. */
export function byAgentType<S>(tasks: ReadonlyArray<readonly AgentRow[]>, summarise: (values: readonly number[]) => S) {
  const rows = tasks.flatMap((mine, task) => mine.map((row) => ({ row, agent: `${task}\t${row.agent}` })));
  return Object.fromEntries(
    grouped(rows, (x) => x.row.type).map(([type, v]) => {
      const starts = new Map(v.map((x) => [x.agent, x.row.start]));
      const mine = v.map((x) => x.row);
      return [type, { agents: starts.size, start: summarise([...starts.values()]), calls: mine.reduce((n, r) => n + r.calls, 0), reread_tokens: rereadTokens(mine), cost_usd: rereadCost(mine).cost_usd }];
    }),
  );
}
