// The subagents of a stretch, each with the context it started with and how much of that start its later requests read again
// from the cache. The main thread is no agent: its first request carries the whole conversation before the task, which is no
// start. Worked out at capture from the transcripts `ownedFiles` names; only ids, types, models, speeds,
// sizes and counts are kept.

import { paths } from "../os/paths.ts";
import { readText } from "../storage/files.ts";
import { afterLaunch, isSubagentFile, lineUsage, parse, toolUseIdOfMeta } from "./transcripts.ts";
import type { LineUsage } from "./transcripts.ts";

export interface AgentFile {
  readonly agent: string;
  /** The `agentType` of the agent's `meta.json`, or `unknown`. */
  readonly type: string;
  readonly text: string;
  /** The `toolUseId` of its `meta.json`, the call that started it: what tells a fork's copy from its own lines. */
  readonly launch?: string;
}

export interface AgentRow {
  readonly agent: string;
  readonly type: string;
  readonly model: string;
  readonly speed: string;
  /** Input and cache tokens of the agent's first request, whatever the stretch. */
  readonly start: number;
  /** Its requests in the stretch on this model and speed. */
  readonly calls: number;
  /** Of `start`, what those requests read from the cache: `min(start, cache_read)` of each but the agent's first. An estimate. */
  readonly reread: number;
}

function requestsOf(text: string): LineUsage[] {
  const out: LineUsage[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.includes('"usage"')) continue;
    const line = parse(raw);
    const u = line === undefined ? undefined : lineUsage(line);
    if (u !== undefined && Number.isFinite(u.at)) out.push(u);
  }
  return out;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A row per subagent, model and speed with a request in [from, to). A fork's copy of what it was forked from is left out first
 * (`afterLaunch`); then a message counts once over all files, the main threads first.
 */
export function agentRows(mains: readonly string[], subs: readonly AgentFile[], window: { from: string; to: string }): AgentRow[] {
  const [from, to] = [Date.parse(window.from), Date.parse(window.to)];
  const seen = new Set<string>();
  const unseen = (u: LineUsage): boolean => {
    if (u.id === undefined) return true;
    if (seen.has(u.id)) return false;
    seen.add(u.id);
    return true;
  };
  for (const text of mains) requestsOf(text).forEach(unseen);
  // No order decides between a fork and its parent, the copy being cut. A copy with no launching call to cut it by (none seen)
  // would go to the file that ends first.
  const files = subs
    .map((file) => {
      const requests = requestsOf(file.launch === undefined ? file.text : afterLaunch(file.text, file.launch));
      return { file, requests, end: requests.reduce((max, u) => Math.max(max, u.at), 0) };
    })
    .sort((a, b) => a.end - b.end || compare(a.file.agent, b.file.agent));
  const rows: AgentRow[] = [];
  for (const { file, requests } of files) {
    const own = requests.filter(unseen).sort((a, b) => a.at - b.at);
    const first = own[0];
    if (first === undefined) continue;
    const start = first.input + first.cache_read + first.cache_write_5m + first.cache_write_1h;
    const by = new Map<string, { -readonly [K in keyof AgentRow]: AgentRow[K] }>();
    for (const u of own) {
      if (!(u.at >= from && u.at < to)) continue;
      const key = `${u.model}\t${u.speed}`;
      const row = by.get(key) ?? { agent: file.agent, type: file.type, model: u.model, speed: u.speed, start, calls: 0, reread: 0 };
      row.calls += 1;
      if (u !== first) row.reread += Math.min(start, u.cache_read);
      by.set(key, row);
    }
    rows.push(...by.values());
  }
  return rows.sort((a, b) => compare(a.agent, b.agent) || compare(a.model, b.model) || compare(a.speed, b.speed));
}

function typeOf(meta: string): string {
  const type = parse(readText(meta) ?? "")?.["agentType"];
  return typeof type === "string" && type !== "" ? type : "unknown";
}

/** `agentRows` over a task's own transcripts on disk. */
export function agentFacts(files: readonly string[], window: { from: string; to: string }): AgentRow[] {
  const mains: string[] = [];
  const subs: AgentFile[] = [];
  for (const file of files) {
    const text = readText(file) ?? "";
    if (!isSubagentFile(file)) mains.push(text);
    else {
      const meta = file.replace(/\.jsonl$/, ".meta.json");
      const launch = toolUseIdOfMeta(meta);
      subs.push({ agent: paths.basename(file).replace(/^agent-|\.jsonl$/g, ""), type: typeOf(meta), text, ...(launch === undefined ? {} : { launch }) });
    }
  }
  return agentRows(mains, subs, window);
}
