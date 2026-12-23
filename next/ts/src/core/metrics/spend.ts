// The project's whole spend by UTC day, and the part no task carries. `jig metrics` shows what the tasks cost (the tokens their
// stage rows kept); this is the other half of the question, what the project spent altogether, read from Claude Code's own
// transcripts. Housekeeping records it once a day (`captureSpend`): one `event` row of kind `spend_day` for each (runtime, day), so
// the schema does not change. `jig metrics` reads those rows (`spendData`) and never a transcript.
//
// Whose transcripts count is told by the name of the folder Claude Code keeps them in: the project's checkout, each of its
// worktrees, and the worktree of every task Jig knows, by exact name. A folder is never matched by prefix (that could be another
// project) and a folder that does not match is only listed, never opened.
//
// A day is written until it is over for good: an hour after its end it is `final` and never touched again, and no later capture
// can make a day smaller, because Claude Code deletes old transcripts (after about a month) and a smaller day would be wrong.
// The earliest day of the first capture may be missing its start for the same reason, and says so (`partial`).

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { absoluteRoot, paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { physicalDir, readDirEntries, readText } from "../storage/files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { mtimeMs } from "../storage/taskfiles.ts";
import { costOf } from "./prices.ts";
import { readEvents, readStageLines, readTaskLines, replaceEvents } from "./store.ts";
import type { EventRow, Sink } from "./store.ts";
import { PICKUP_SOURCE_PREFIX, addTokens, configDir, lineUsage, parse, totalTokens } from "./transcripts.ts";
import type { TokenRow } from "./transcripts.ts";

const DAY_MS = 86400000;
/** How long after its end a day is final: a transcript is written to the file a little after the line's own time. */
const SETTLE_MS = 3600000;

/** What a source gives: for each UTC day the tokens by (model, speed) and how many files they came from. */
export type DayTokens = Map<string, { readonly tokens: TokenRow[]; readonly files: number }>;

/** Where the project's spend is read from; one runtime each. A reason string says why nothing could be read. */
export interface SpendSource {
  readonly runtime: string;
  read(ctx: JigCtx, fromMs: number): Promise<DayTokens | string>;
}

/**
 * The name Claude Code gives the folder of a directory's transcripts: every character outside `[A-Za-z0-9]` becomes `-`. This is the
 * runtime's own, undocumented layout; if it changes, no folder matches and the spend is not recorded, which `jig metrics` says.
 */
export function folderName(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

/**
 * The directory task worktrees are made in when Jig runs in `base`: `git.worktree_root` against it (a relative one), else beside it.
 * `jig task start --worktree` works it out against the checkout it ran in, so a task started inside a worktree lands next to that one.
 */
function worktreeRootOf(ctx: JigCtx, base: string): string {
  const raw = cfg(ctx, ctx.keys, "git.worktree_root", "");
  if (raw === "") return paths.join(paths.dirname(base), `${paths.basename(base)}.worktrees`);
  return absoluteRoot(raw) ?? paths.resolve(base, raw);
}

/** The task ids Jig knows: with a workspace, or in the store as a task or as the owner of a stage. Only valid ids name a directory. */
function knownTasks(ctx: JigCtx): string[] {
  const ids = new Set<string>(taskIdsWithState(ctx));
  for (const id of readTaskLines(ctx).keys()) ids.add(id);
  for (const id of readStageLines(ctx).keys()) ids.add(id);
  return [...ids].filter((id) => validTaskId(id));
}

/** The folder names of this project's transcripts: exact names only. */
export async function projectFolders(ctx: JigCtx): Promise<Set<string>> {
  const clone = cloneRoot(ctx.root);
  const checkouts = new Set<string>([clone]);
  const listed = await git(ctx, clone, ["worktree", "list", "--porcelain"]);
  if (listed.code === 0) {
    for (const line of text(listed.stdout).split("\n")) if (line.startsWith("worktree ")) checkouts.add(line.slice(9).trim());
  }
  const ids = knownTasks(ctx);
  const dirs = new Set<string>(checkouts);
  const roots = new Set<string>();
  for (const c of checkouts) roots.add(worktreeRootOf(ctx, c));
  for (const root of roots) for (const id of ids) dirs.add(paths.join(root, id));
  const names = new Set<string>();
  for (const d of dirs) {
    names.add(folderName(d));
    // The runtime names the folder by the path it ran in, which is the physical one when a link is in the way.
    const real = physicalDir(d);
    if (real !== undefined) names.add(folderName(real));
  }
  // A removed task worktree has no physical path: the physical spelling of the directory it was in stands for it.
  for (const root of roots) {
    const realRoot = physicalDir(root);
    if (realRoot !== undefined) for (const id of ids) names.add(folderName(paths.join(realRoot, id)));
  }
  return names;
}

/** The transcripts of one project folder: its main threads and its subagents', in a stable order. */
function filesOf(folder: string): string[] {
  const out: string[] = [];
  const subs: string[] = [];
  const entries = [...(readDirEntries(folder) ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (e.kind === "file" && e.name.endsWith(".jsonl")) out.push(paths.join(folder, e.name));
    if (e.kind === "dir") {
      const dir = paths.join(folder, e.name, "subagents");
      for (const s of [...(readDirEntries(dir) ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (s.kind === "file" && /^agent-.*\.jsonl$/.test(s.name)) subs.push(paths.join(dir, s.name));
      }
    }
  }
  return [...out, ...subs];
}

type Mutable = { -readonly [K in keyof TokenRow]: TokenRow[K] };

const claudeCode: SpendSource = {
  runtime: "claude-code",
  read(ctx, fromMs) {
    const base = configDir(ctx.env);
    if (base === undefined) return Promise.resolve("no Claude Code configuration directory");
    const projects = paths.join(base, "projects");
    const listing = readDirEntries(projects);
    if (listing === undefined) return Promise.resolve("no Claude Code projects directory");
    return projectFolders(ctx).then((names) => {
      if (!listing.some((e) => e.kind === "dir" && names.has(e.name))) return `no transcript folder of this project under ${projects}`;
      const seen = new Set<string>();
      const byDay = new Map<string, { rows: Map<string, Mutable>; files: Set<string> }>();
      for (const e of [...listing].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (e.kind !== "dir" || !names.has(e.name)) continue;
        for (const file of filesOf(paths.join(projects, e.name))) {
          if ((mtimeMs(file) ?? 0) < fromMs) continue;
          for (const raw of (readText(file) ?? "").split("\n")) {
            if (!raw.includes('"usage"')) continue;
            const line = parse(raw);
            const u = line === undefined ? undefined : lineUsage(line);
            if (u === undefined || !(u.at >= fromMs)) continue;
            // A resumed session copies the messages of the one it continues, with their ids: one message, once.
            if (u.id !== undefined) {
              if (seen.has(u.id)) continue;
              seen.add(u.id);
            }
            const day = new Date(u.at).toISOString().slice(0, 10);
            const d = byDay.get(day) ?? { rows: new Map<string, Mutable>(), files: new Set<string>() };
            byDay.set(day, d);
            d.files.add(file);
            const key = `${u.model}\t${u.speed}`;
            const row = d.rows.get(key) ?? { model: u.model, speed: u.speed, messages: 0, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
            row.messages += 1;
            row.input += u.input;
            row.output += u.output;
            row.cache_read += u.cache_read;
            row.cache_write_5m += u.cache_write_5m;
            row.cache_write_1h += u.cache_write_1h;
            d.rows.set(key, row);
          }
        }
      }
      const out: DayTokens = new Map();
      for (const [day, d] of byDay) out.set(day, { tokens: addTokens([[...d.rows.values()]]), files: d.files.size });
      return out;
    });
  },
};

/** The runtimes whose spend is recorded. Another runtime's source is one more entry. */
const SOURCES: readonly SpendSource[] = [claudeCode];

interface Stored {
  readonly day: string;
  readonly runtime: string;
  readonly tokens: TokenRow[];
  readonly files: number;
  readonly captured_at: string;
  readonly final: boolean;
  readonly partial: boolean;
}

/** A recorded day as the store gave it back, or undefined when it is not one this code wrote. */
function stored(data: Record<string, unknown>): Stored | undefined {
  const { day, runtime, tokens, files, captured_at, final, partial } = data;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof runtime !== "string" || !Array.isArray(tokens)) return undefined;
  return {
    day,
    runtime,
    tokens: tokens as TokenRow[],
    files: typeof files === "number" ? files : 0,
    captured_at: typeof captured_at === "string" ? captured_at : "",
    final: final === true,
    partial: partial === true,
  };
}

const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

function recordedDays(ctx: JigCtx): Stored[] {
  return readEvents(ctx, "spend_day")
    .map((e) => stored(e.data))
    .filter((s): s is Stored => s !== undefined)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

const unavailableSource = (source: SpendSource): string => `spend_unavailable:${source.runtime}`;

/** The reasons the last capture of a runtime read nothing, the latest of each runtime. */
function reasons(ctx: JigCtx): Array<{ runtime: string; reason: string }> {
  const by = new Map<string, string>();
  for (const e of readEvents(ctx, "spend_unavailable")) {
    const { runtime, reason } = e.data;
    if (typeof runtime !== "string") continue;
    if (typeof reason === "string") by.set(runtime, reason);
    else by.delete(runtime);
  }
  return [...by].map(([runtime, reason]) => ({ runtime, reason }));
}

async function captureFrom(ctx: JigCtx, source: SpendSource, err: Sink | undefined): Promise<void> {
  const before = recordedDays(ctx).filter((s) => s.runtime === source.runtime);
  const open = before.filter((s) => !s.final);
  const last = before[before.length - 1];
  // Only what can still change is read again: from the earliest open day, else from the day after the last final one.
  const fromMs = open[0] !== undefined ? dayStart(open[0].day) : last !== undefined ? dayStart(last.day) + DAY_MS : 0;
  const read = await source.read(ctx, fromMs);
  if (typeof read === "string") {
    // The reason is kept, so that `jig metrics` can say why nothing is recorded.
    replaceEvents(ctx, [{ kind: "spend_unavailable", at: nowUtc(ctx.clock), source: unavailableSource(source), data: { runtime: source.runtime, reason: read, at: nowUtc(ctx.clock) } }], err);
    return;
  }
  const nowMs = ctx.clock.epoch() * 1000;
  const at = nowUtc(ctx.clock);
  const prior = new Map(before.map((s) => [s.day, s]));
  const days = new Set<string>([...read.keys(), ...open.map((s) => s.day)]);
  const earliest = [...read.keys()].sort()[0];
  const rows: EventRow[] = [];
  for (const day of [...days].sort()) {
    const was = prior.get(day);
    if (was?.final === true) continue;
    const got = read.get(day);
    let tokens = got?.tokens ?? [];
    let files = got?.files ?? 0;
    // A day never shrinks: a transcript Claude Code has deleted since is not a reason to forget what it held.
    if (was !== undefined && totalTokens(was.tokens) > totalTokens(tokens)) {
      tokens = was.tokens;
      files = Math.max(files, was.files);
    }
    const data = {
      day,
      runtime: source.runtime,
      tokens,
      files,
      captured_at: at,
      final: nowMs >= dayStart(day) + DAY_MS + SETTLE_MS,
      // With no record at all, the oldest transcripts on disk may be what is left of a day whose earlier ones are deleted.
      partial: was !== undefined ? was.partial : before.length === 0 && day === earliest,
    };
    // The row's time is its day's start, not the capture's: the store trims by it, and a day's spend must not outlive the stage rows of
    // the same day (`housekeeping.extract_ttl`), or "outside tasks" would count spend against tasks already gone.
    rows.push({ kind: "spend_day", at: `${day}T00:00:00Z`, source: `spend_day:${source.runtime}:${day}`, data });
  }
  // A reason kept by an earlier failed capture is cleared by this one.
  if (reasons(ctx).some((r) => r.runtime === source.runtime)) rows.push({ kind: "spend_unavailable", at, source: unavailableSource(source), data: { runtime: source.runtime, reason: null, at } });
  if (rows.length > 0) replaceEvents(ctx, rows, err);
}

/**
 * Records the project's spend of each runtime by UTC day (housekeeping, once a day, never on a dry run). Never throws and never
 * fails what called it: a spend that cannot be read is a spend not recorded.
 */
export async function captureSpend(ctx: JigCtx, err?: Sink): Promise<void> {
  for (const source of SOURCES) {
    try {
      await captureFrom(ctx, source, err);
    } catch {
      // A measurement never breaks the command it measures.
    }
  }
}

// --- the report ---------------------------------------------------------------------------------------------------------

type Fields = Record<string, unknown>;

const round = (n: number): number => Math.round(n * 1e6) / 1e6;
const share = (part: number | null, whole: number | null): number | null => (part === null || whole === null || whole === 0 ? null : round(part / whole));

/** Token rows by model: the tokens and the cost of each. */
function byModel(rows: readonly TokenRow[]): Fields {
  const models = [...new Set(rows.map((r) => r.model))].sort();
  return Object.fromEntries(models.map((m) => {
    const mine = rows.filter((r) => r.model === m);
    return [m, { tokens_total: totalTokens(mine), cost_usd: costOf(mine).cost_usd }];
  }));
}

interface Day {
  day: string;
  tokens: TokenRow[];
  files: number;
  final: boolean;
  partial: boolean;
  captured_at: string;
}

/** The stored days of all runtimes, a day of several added together, from `since` on. */
function daysOf(ctx: JigCtx, since: string | undefined): Day[] {
  const by = new Map<string, Day>();
  for (const s of recordedDays(ctx)) {
    if (since !== undefined && s.day < since) continue;
    const d = by.get(s.day);
    by.set(s.day, {
      day: s.day,
      tokens: addTokens([d?.tokens ?? [], s.tokens]),
      files: (d?.files ?? 0) + s.files,
      final: (d?.final ?? true) && s.final,
      partial: (d?.partial ?? false) || s.partial,
      captured_at: d !== undefined && d.captured_at > s.captured_at ? d.captured_at : s.captured_at,
    });
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/**
 * Whether a stage's token row is of a runtime whose spend is recorded (`SOURCES`). A row with no `runtime` is Claude Code's; a Codex
 * row (`runtime: "codex"`) is in no recorded day, so the tasks' share leaves it out: counted there, it would push "outside tasks" down.
 */
const recorded = (r: TokenRow): boolean => SOURCES.some((s) => s.runtime === (r.runtime ?? "claude-code"));

/**
 * The `spend` of `jig metrics --json`: from the recorded days only (a transcript is never opened here), against the tokens of the
 * stage rows. A stage's whole tokens belong to the day it ended in, which for a stage across midnight is an approximation; so the
 * per-day figure "outside tasks" is too, and it can be negative when a task's transcripts lay outside this project's folders.
 */
export function spendData(ctx: JigCtx, since?: string): Fields {
  const days = daysOf(ctx, since);
  const known = new Set(days.map((d) => d.day));
  const stageTokens = new Map<string, TokenRow[][]>();
  const unknown = new Map<string, number>();
  for (const lines of readStageLines(ctx).values()) {
    for (const l of lines) {
      const day = typeof l["to"] === "string" ? l["to"].slice(0, 10) : "";
      if (!known.has(day)) continue;
      const t = l["tokens"];
      // A stretch the coordinator closed after a pickup holds none of the task's tokens: the task's sum skips it, and so does this.
      if (t === null && typeof l["tokens_source"] === "string" && l["tokens_source"].startsWith(PICKUP_SOURCE_PREFIX)) continue;
      if (Array.isArray(t)) stageTokens.set(day, [...(stageTokens.get(day) ?? []), (t as TokenRow[]).filter(recorded)]);
      else unknown.set(day, (unknown.get(day) ?? 0) + 1);
    }
  }
  const closed = new Map<string, string[]>();
  for (const [id, l] of readTaskLines(ctx)) {
    const day = l.at.slice(0, 10);
    if (known.has(day)) closed.set(day, [...(closed.get(day) ?? []), id]);
  }
  const missing: Record<string, string> = {};
  const unattributed = (cost: number | null, tasks: number | null): number | null => (cost === null || tasks === null ? null : round(cost - tasks));
  const byDay = days.map((d) => {
    const cost = costOf(d.tokens);
    const tasks = costOf(addTokens(stageTokens.get(d.day) ?? []));
    const un = unattributed(cost.cost_usd, tasks.cost_usd);
    return {
      day: d.day,
      models: byModel(d.tokens),
      tokens_total: totalTokens(d.tokens),
      cost_usd: cost.cost_usd,
      final: d.final,
      partial: d.partial,
      captured_at: d.captured_at,
      tasks_closed: (closed.get(d.day) ?? []).sort(),
      tasks_cost_usd: tasks.cost_usd,
      stages_unknown: unknown.get(d.day) ?? 0,
      unattributed_cost_usd: un,
      unattributed_share: share(un, cost.cost_usd),
    };
  });
  const base = {
    runtimes: SOURCES.map((s) => s.runtime),
    source: "Claude Code transcripts of this project's folders (checkout, worktrees, task worktrees), recorded by housekeeping once a day",
  };
  const why = reasons(ctx);
  if (days.length === 0) {
    return {
      runtimes: base.runtimes,
      source: base.source,
      from: null,
      to: null,
      days: 0,
      captured_at: null,
      tokens: null,
      tokens_total: null,
      cost_usd: null,
      cost_note: null,
      tasks_cost_usd: null,
      stages_unknown: 0,
      unattributed_cost_usd: null,
      unattributed_share: null,
      models: {},
      by_day: [],
      missing: { tokens: `no day was recorded: ${why[0]?.reason ?? "housekeeping records the project's spend once a day"}` },
    };
  }
  const tokens = addTokens(days.map((d) => d.tokens));
  const cost = costOf(tokens);
  const tasks = costOf(addTokens([...stageTokens.values()].flat()));
  const un = unattributed(cost.cost_usd, tasks.cost_usd);
  if (cost.cost_missing !== null) missing["cost_usd"] = cost.cost_missing;
  if (tasks.cost_missing !== null && tasks.cost_missing !== "no token data") missing["tasks_cost_usd"] = tasks.cost_missing;
  if (why.length > 0) missing["capture"] = why.map((r) => `${r.runtime}: ${r.reason}`).join("; ");
  if (un === null && cost.cost_usd !== null) missing["unattributed_cost_usd"] = "the tasks' cost is not known";
  if (un === null && cost.cost_usd === null) missing["unattributed_cost_usd"] = "the cost of the spend is not known";
  return {
    runtimes: base.runtimes,
    source: base.source,
    from: days[0]?.day ?? null,
    to: days[days.length - 1]?.day ?? null,
    days: days.length,
    captured_at: days.map((d) => d.captured_at).sort().pop() ?? null,
    tokens,
    tokens_total: totalTokens(tokens),
    cost_usd: cost.cost_usd,
    cost_note: cost.cost_note,
    tasks_cost_usd: tasks.cost_usd,
    stages_unknown: [...unknown.values()].reduce((n, x) => n + x, 0),
    unattributed_cost_usd: un,
    unattributed_share: share(un, cost.cost_usd),
    models: byModel(tokens),
    by_day: byDay,
    missing,
  };
}
