// The project's whole spend by UTC day, and the part no task carries. `jig metrics` shows what the tasks cost (the tokens their
// stage rows kept); this is the other half of the question, what the project spent altogether, read from Claude Code's own
// transcripts. Housekeeping records it once a day (`captureSpend`): one `event` row of kind `spend_day` for each (runtime, day), so
// the schema does not change. `jig metrics` reads those rows (`spendData`) and never a transcript.
//
// Whose transcripts count is told first by the name of the folder Claude Code keeps them in: the project's checkout, each of
// its worktrees, the worktree of every task Jig knows, and every directory git tracks below any of them, each by exact name. A
// folder is never matched by prefix alone (that could be another project) and a folder that does not match is only listed, never
// opened. The name loses information, so a matched folder may be shared with a neighbour: a session counts only when the first
// `cwd` of its main transcript is inside one of the project's directories, or when there is none to read.
//
// A day is written until it is over for good: an hour after its end it is `final` and never touched again, and no later capture
// can make a day smaller, because Claude Code deletes old transcripts (after about a month) and a smaller day would be wrong.
// For the same reason the first capture cannot know what was deleted before it: its earliest day, and every day up to the oldest
// day on which a session it read was last written, says it may be incomplete (`partial`).

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { absoluteRoot, paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { physicalDir, readDirEntries, readHead, readText } from "../storage/files.ts";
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
/** How much of a main transcript is read to learn where its session began. */
const HEAD_BYTES = 65536;

/** What a source gives: for each UTC day the tokens by (model, speed) and how many files they came from. */
export type DayTokens = Map<string, { readonly tokens: TokenRow[]; readonly files: number }>;

/** What a source read: the days, and the earliest of the last-written times of its sessions (none read: undefined). */
export interface SpendRead {
  readonly days: DayTokens;
  readonly oldestMs: number | undefined;
}

/** Where the project's spend is read from; one runtime each. A reason string says why nothing could be read. */
export interface SpendSource {
  readonly runtime: string;
  read(ctx: JigCtx, fromMs: number): Promise<SpendRead | string>;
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

/** What tells this project's transcripts apart. */
interface Project {
  /** The project's directories: checkouts, worktrees and task worktrees, logical and physical spellings. */
  readonly dirs: ReadonlySet<string>;
  /** The folder names of those directories. */
  readonly names: ReadonlySet<string>;
  /** What a directory git tracks adds to the folder name of the checkout it is in. */
  readonly subs: ReadonlySet<string>;
}

/** The directories git tracks at any of these commits, as the ends of folder names. */
async function trackedSubs(ctx: JigCtx, clone: string, shas: ReadonlySet<string>): Promise<Set<string>> {
  const subs = new Set<string>();
  for (const sha of shas) {
    // `-z`: without it git quotes a name that is not ASCII, and its folder name would never match.
    const tree = await git(ctx, clone, ["ls-tree", "-r", "-d", "-z", "--name-only", sha]);
    if (tree.code !== 0) continue;
    for (const sub of text(tree.stdout).split("\0")) if (sub !== "") subs.add(folderName(`/${sub}`));
  }
  return subs;
}

async function projectOf(ctx: JigCtx): Promise<Project> {
  const clone = cloneRoot(ctx.root);
  const checkouts = new Set<string>([clone]);
  const heads = new Set<string>();
  const listed = await git(ctx, clone, ["worktree", "list", "--porcelain"]);
  if (listed.code === 0) {
    for (const line of text(listed.stdout).split("\n")) {
      if (line.startsWith("worktree ")) checkouts.add(line.slice(9).trim());
      // A branch of its own may hold a directory the main checkout does not have.
      if (line.startsWith("HEAD ")) heads.add(line.slice(5).trim());
    }
  }
  const ids = knownTasks(ctx);
  const dirs = new Set<string>(checkouts);
  const roots = new Set<string>();
  for (const c of checkouts) roots.add(worktreeRootOf(ctx, c));
  for (const root of roots) for (const id of ids) dirs.add(paths.join(root, id));
  // The runtime names the folder by the path it ran in, which is the physical one when a link is in the way.
  for (const d of [...dirs]) {
    const real = physicalDir(d);
    if (real !== undefined) dirs.add(real);
  }
  // A removed task worktree has no physical path: the physical spelling of the directory it was in stands for it.
  for (const root of roots) {
    const realRoot = physicalDir(root);
    if (realRoot !== undefined) for (const id of ids) dirs.add(paths.join(realRoot, id));
  }
  return { dirs, names: new Set([...dirs].map(folderName)), subs: await trackedSubs(ctx, clone, heads) };
}

/** Whether a folder is named after a directory of the project, or after a tracked directory below one. Never by prefix alone. */
function matches(project: Project, folder: string): boolean {
  if (project.names.has(folder)) return true;
  // From the folder's side: every place a tracked directory could begin, so tasks times directories never multiply.
  for (let at = folder.indexOf("-", 1); at !== -1; at = folder.indexOf("-", at + 1)) {
    if (project.subs.has(folder.slice(at)) && project.names.has(folder.slice(0, at))) return true;
  }
  return false;
}

/** One session of a project folder: its main thread (when the folder still has it) and its subagents'. */
interface Session {
  main?: string;
  readonly subagents: string[];
}

/** The sessions of one project folder, in a stable order. */
function sessionsOf(folder: string): Session[] {
  const by = new Map<string, Session>();
  const session = (id: string): Session => {
    const s = by.get(id) ?? { subagents: [] };
    by.set(id, s);
    return s;
  };
  const entries = [...(readDirEntries(folder) ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (e.kind === "file" && e.name.endsWith(".jsonl")) session(e.name.slice(0, -6)).main = paths.join(folder, e.name);
    if (e.kind === "dir") {
      const dir = paths.join(folder, e.name, "subagents");
      for (const s of [...(readDirEntries(dir) ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (s.kind === "file" && /^agent-.*\.jsonl$/.test(s.name)) session(e.name).subagents.push(paths.join(dir, s.name));
      }
    }
  }
  return [...by.values()];
}

/** Where a transcript began, as far as `body` tells: the first `cwd` of its lines. */
function cwdIn(body: string): string | undefined {
  for (const raw of body.split("\n")) {
    if (!raw.includes('"cwd"')) continue;
    const cwd = parse(raw)?.["cwd"];
    if (typeof cwd === "string") return cwd;
  }
  return undefined;
}

/** Whether a session began in the project. With no main thread or no `cwd` in it, the folder's name is all there is, and it counts. */
function ofProject(project: Project, session: Session): boolean {
  if (session.main === undefined) return true;
  // The start of the file nearly always tells; the whole of it is read only when it does not.
  const cwd = cwdIn(readHead(session.main, HEAD_BYTES)?.toString("utf8") ?? "") ?? cwdIn(readText(session.main) ?? "");
  if (cwd === undefined) return true;
  const at = paths.fromOs(cwd);
  return [...project.dirs].some((d) => paths.inside(d, at));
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
    return projectOf(ctx).then((project) => {
      const folders = [...listing].sort((a, b) => (a.name < b.name ? -1 : 1)).filter((e) => e.kind === "dir" && matches(project, e.name));
      if (folders.length === 0) return `no transcript folder of this project under ${projects}`;
      const files: string[] = [];
      let kept = 0;
      let foreign = 0;
      // Sessions with nothing written since `fromMs`: not opened, unless they must tell whether the project has any session at all.
      const older: Session[] = [];
      let oldestMs: number | undefined;
      for (const e of folders) {
        const mains: string[] = [];
        const subagents: string[] = [];
        for (const session of sessionsOf(paths.join(projects, e.name))) {
          const all = session.main === undefined ? session.subagents : [session.main, ...session.subagents];
          const at = new Map(all.map((file) => [file, mtimeMs(file) ?? 0]));
          const lastMs = Math.max(0, ...at.values());
          if (lastMs < fromMs) {
            older.push(session);
            continue;
          }
          if (!ofProject(project, session)) {
            foreign += 1;
            continue;
          }
          kept += 1;
          const recent = (file: string): boolean => (at.get(file) ?? 0) >= fromMs;
          if (session.main !== undefined && recent(session.main)) mains.push(session.main);
          subagents.push(...session.subagents.filter(recent));
          // Claude Code deletes a session by its last activity, so it is the session's, not a file's, that bounds what is left.
          if (lastMs > 0) oldestMs = Math.min(oldestMs ?? lastMs, lastMs);
        }
        files.push(...mains, ...subagents);
      }
      // A day when only a neighbour worked is not a day with no session of the project.
      if (kept === 0 && foreign > 0 && !older.some((session) => ofProject(project, session))) return "every session in this project's transcript folders ran outside its directories";
      const seen = new Set<string>();
      const byDay = new Map<string, { rows: Map<string, Mutable>; files: Set<string> }>();
      for (const file of files) {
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
      const days: DayTokens = new Map();
      for (const [day, d] of byDay) days.set(day, { tokens: addTokens([[...d.rows.values()]]), files: d.files.size });
      return { days, oldestMs };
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
  const days = new Set<string>([...read.days.keys(), ...open.map((s) => s.day)]);
  const earliest = [...read.days.keys()].sort()[0];
  const horizon = read.oldestMs === undefined ? undefined : new Date(read.oldestMs).toISOString().slice(0, 10);
  const rows: EventRow[] = [];
  for (const day of [...days].sort()) {
    const was = prior.get(day);
    if (was?.final === true) continue;
    const got = read.days.get(day);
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
      // With no record at all, a day up to the one the oldest session on disk was last written may have lost sessions deleted since.
      partial: was !== undefined ? was.partial : before.length === 0 && (day === earliest || (horizon !== undefined && day <= horizon)),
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
