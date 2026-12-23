// The tokens a task's agents spent in a window, read from Codex's own session logs, the way transcripts.ts reads Claude Code's.
// Codex writes one log per thread (a subagent is a thread of its own), and the day it began names its directory:
//
//   ${CODEX_HOME:-$HOME/.codex}/sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl
//
// Each line is `{"timestamp", "type", "payload"}`. `session_meta` names the thread (`id`) and, for a subagent, its parent
// (`parent_thread_id`, or `source.subagent.thread_spawn.parent_thread_id`). `turn_context` names the model and effort of the
// events after it. `event_msg` of type `token_count` carries the session's running total, so what a request spent is the
// difference of two totals. Jig is not given a session id here, so the task's logs are told by content, as in transcripts.ts:
// the roots are the logs in which a shell call *ran* `jig task autopilot <id> stage <name>` (the agent's brief holds the same
// text in a message and in the call that spawns the agent, and a command's output may echo it),
// and their descendants are the logs of the threads they spawned. A forked thread's log (`forked_from_id`) begins with a copy of
// the history it was forked from, stamped with the time of the copy and followed by `thread_settings_applied`: that part only
// sets its starting total.
// The logs are machine-wide, so a root is this clone's only when it ran here: the directory its session started in, or the
// one the stage call itself names, is inside one of the clone's checkouts.
// A resumed session appends to the file of the day it began, so every day's directory is looked at and the files are chosen
// by when they were written. Nothing here throws: a failure is a `null` with its reason.

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { physicalDir, readDirEntries, readText } from "../storage/files.ts";
import { cloneCheckouts } from "../storage/revision.ts";
import { mtimeMs } from "../storage/taskfiles.ts";
import { NO_ROOT_SOURCE, addTokens, isObj, num, parse, stageNeedle } from "./transcripts.ts";
import type { StartContext, StartContextQuery, TokenQuery, TokenResult, TokenRow } from "./transcripts.ts";

type Json = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** `${CODEX_HOME:-$HOME/.codex}`, `%USERPROFILE%\\.codex` when there is no HOME (PowerShell on Windows sets none), or undefined. */
export function codexHome(env: Ctx["env"]): string | undefined {
  const dir = env["CODEX_HOME"];
  if (dir !== undefined && dir !== "") return dir;
  const home = env["HOME"] || env["USERPROFILE"];
  return home === undefined || home === "" ? undefined : paths.join(home, ".codex");
}

/** Whether Codex keeps session logs here: the home is known and has a `sessions` directory. */
export function hasCodexSessions(env: Ctx["env"]): boolean {
  const home = codexHome(env);
  return home !== undefined && readDirEntries(paths.join(home, "sessions")) !== undefined;
}

/** Every `rollout-*.jsonl` under the directory, whatever the depth of the date directories. */
function rollouts(dir: string, depth = 0): string[] {
  const out: string[] = [];
  for (const e of readDirEntries(dir) ?? []) {
    const p = paths.join(dir, e.name);
    if (e.kind === "dir" && depth < 5) out.push(...rollouts(p, depth + 1));
    else if (e.kind === "file" && /^rollout-.*\.jsonl$/.test(e.name)) out.push(p);
  }
  return out;
}

interface Log {
  readonly file: string;
  readonly text: string;
  /** The thread's id and its parent's, and the thread it was forked from, from `session_meta`. */
  readonly id: string | undefined;
  readonly parent: string | undefined;
  readonly forkedFrom: string | undefined;
  /** Where the session started (`session_meta`'s `cwd`, else the first `turn_context`'s), and the directories the stage calls name. */
  readonly cwd: string | undefined;
  readonly workdirs: readonly string[];
  /** Read only because a loaded log copied from it: not written since the window began, so it spent nothing in it. */
  readonly older: boolean;
  /** The time of the earliest call that ran `autopilot <id> stage`, in ms (NaN: it has none readable); undefined: no such call. */
  readonly rootAt: number | undefined;
  /**
   * For a forked thread (`session_meta` names `forked_from_id`), the index of the line before which the log is a copy of the
   * history it was forked from: Codex copies it with the time of the copy and writes `thread_settings_applied` after it in the
   * same append. 0 for a thread that is no fork, which copied nothing (Codex writes the same event whenever a thread's settings
   * change), and for a fork with no such event.
   */
  readonly copiedUntil: number;
}

/** The command a shell call ran: a `function_call`'s `arguments.command` (argv or a string) or `.cmd`, a `local_shell_call`'s `action.command`. */
function commandOf(payload: Json): string | undefined {
  const args = payload["type"] === "function_call" && typeof payload["arguments"] === "string" ? parse(payload["arguments"]) : payload["type"] === "local_shell_call" ? payload["action"] : undefined;
  if (!isObj(args)) return undefined;
  const c = args["command"] ?? args["cmd"];
  if (typeof c === "string") return c;
  return Array.isArray(c) && c.every((x) => typeof x === "string") ? c.join(" ") : undefined;
}

/** The directory a shell call was told to run in: a `function_call`'s `arguments.workdir`, a `local_shell_call`'s `action.working_directory`; absolute only. */
function workdirOf(payload: Json): string | undefined {
  const args = payload["type"] === "function_call" && typeof payload["arguments"] === "string" ? parse(payload["arguments"]) : payload["type"] === "local_shell_call" ? payload["action"] : undefined;
  if (!isObj(args)) return undefined;
  const dir = str(args[payload["type"] === "local_shell_call" ? "working_directory" : "workdir"]);
  return dir !== undefined && paths.isAbsolute(paths.fromOs(dir)) ? dir : undefined;
}

/**
 * `jig task autopilot <id> stage <name>` as a command runs it: `jig` (`jig.cmd` or `jig.ps1` on Windows) after a space, a quote or
 * an operator, with any path before it, and a stage's name after it. A brief as Jig writes one quotes the command in backticks or
 * names `<name>`, so it does not match; a brief in plain words that names a stage can.
 */
function stageCommand(task: string): RegExp {
  const needle = stageNeedle(task).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s;&|("'])(?:[\\w./\\\\~:\${}-]*[/\\\\])?jig(?:\\.cmd|\\.ps1)?["']? task ${needle} [a-z][a-z-]*(?:$|[\\s;&|)"'])`);
}

const atOf = (line: Json): number => (typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN);

/** What a log says about whose it is: its thread and parent, and when it first ran the task's stage command. */
function readLog(file: string, text: string, task: string, older: boolean): Log {
  const ran = stageCommand(task);
  let id: string | undefined;
  let parent: string | undefined;
  let forkedFrom: string | undefined;
  let metaCwd: string | undefined;
  let turnCwd: string | undefined;
  const workdirs: string[] = [];
  let metaSeen = false;
  let rootAt: number | undefined;
  let settingsAt: number | undefined;
  for (const [i, raw] of text.split("\n").entries()) {
    const meta = !metaSeen && raw.includes('"session_meta"');
    // The words are looked for apart: a command given as an argument list holds them as separate strings.
    const call = raw.includes(task) && raw.includes("autopilot") && raw.includes('"response_item"');
    const settings = settingsAt === undefined && raw.includes('"thread_settings_applied"');
    const turn = metaCwd === undefined && turnCwd === undefined && raw.includes('"turn_context"');
    if (!meta && !call && !settings && !turn) continue;
    const line = parse(raw);
    const payload = line?.["payload"];
    if (line === undefined || !isObj(payload)) continue;
    if (meta && line["type"] === "session_meta") {
      metaSeen = true;
      id = str(payload["id"]);
      const source = payload["source"];
      const sub = isObj(source) ? source["subagent"] : undefined;
      const spawn = isObj(sub) ? sub["thread_spawn"] : undefined;
      parent = str(payload["parent_thread_id"]) ?? (isObj(spawn) ? str(spawn["parent_thread_id"]) : undefined);
      forkedFrom = str(payload["forked_from_id"]);
      metaCwd = str(payload["cwd"]);
    }
    if (turn && line["type"] === "turn_context") turnCwd = str(payload["cwd"]);
    // The thread's own settings, written right after a copied history: the first one ends the copy.
    if (settings && line["type"] === "event_msg" && payload["type"] === "thread_settings_applied" && (payload["thread_id"] === undefined || payload["thread_id"] === id)) {
      settingsAt = i;
    }
    // Only a command that ran it counts: the same text in a message, a reasoning, a call's output, the brief of an agent being
    // spawned or a file being written is not the agent running it.
    const command = call && line["type"] === "response_item" ? commandOf(payload) : undefined;
    if (command !== undefined && ran.test(command)) {
      const at = atOf(line);
      if (rootAt === undefined || (Number.isFinite(at) && !(at >= rootAt))) rootAt = at;
      const dir = workdirOf(payload);
      if (dir !== undefined) workdirs.push(dir);
    }
  }
  return { file, text, id, parent, forkedFrom, cwd: metaCwd ?? turnCwd, workdirs, older, rootAt, copiedUntil: forkedFrom === undefined ? 0 : (settingsAt ?? 0) };
}

/**
 * The logs written since `fromMs`, read once, and whatever their age the ones they were forked or spawned from, found by the
 * thread id at the end of the file's name: a fork's copy of its parent's history is told only by the parent's own lines.
 */
function recentLogs(home: string, task: string, fromMs: number): Log[] {
  const logs: Log[] = [];
  const older: string[] = [];
  for (const file of rollouts(paths.join(home, "sessions"))) {
    const m = mtimeMs(file);
    if (m === undefined) continue;
    if (m < fromMs) {
      older.push(file);
      continue;
    }
    const text = readText(file);
    if (text !== undefined) logs.push(readLog(file, text, task, false));
  }
  const loaded = new Set(logs.flatMap((l) => (l.id === undefined ? [] : [l.id])));
  // The list grows while it is walked, so a parent's parent is found too.
  for (const l of logs) {
    for (const from of [l.forkedFrom, l.parent]) {
      if (from === undefined || loaded.has(from)) continue;
      loaded.add(from);
      const file = older.find((f) => f.endsWith(`-${from}.jsonl`));
      const text = file === undefined ? undefined : readText(file);
      if (file !== undefined && text !== undefined) logs.push(readLog(file, text, task, true));
    }
  }
  return logs;
}

/**
 * Whether a log that ran the task's stage command ran it in this clone: its session's directory or a stage call's own is inside
 * a checkout. A log that names no directory at all may be. The checkouts are listed when the first such log asks.
 */
function rootTest(root: string): (l: Log) => boolean {
  let checkouts: string[] | undefined;
  const inside = (dir: string): boolean => {
    checkouts ??= cloneCheckouts(root);
    const named = paths.fromOs(dir);
    const physical = physicalDir(named);
    return checkouts.some((c) => paths.inside(c, named) || (physical !== undefined && paths.inside(c, physical)));
  };
  return (l) => {
    if (l.rootAt === undefined) return false;
    const dirs = [...(l.cwd === undefined ? [] : [l.cwd]), ...l.workdirs];
    return dirs.length === 0 || dirs.some(inside);
  };
}

/** The roots and every log whose thread was spawned, directly or not, by a log already owned. */
function owned(logs: readonly Log[], isRoot: (l: Log) => boolean): Log[] {
  const own = new Set(logs.filter(isRoot));
  const ids = new Set<string>();
  for (const l of own) if (l.id !== undefined) ids.add(l.id);
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of logs) {
      if (own.has(l) || l.parent === undefined || !ids.has(l.parent)) continue;
      own.add(l);
      if (l.id !== undefined) ids.add(l.id);
      grew = true;
    }
  }
  return [...own];
}

/** The three counters of a `TokenUsage` that `sum` reads. `input` includes `cached`; `output` includes the reasoning. */
interface Counters {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

const counters = (u: Json): Counters => ({ input: num(u["input_tokens"]), cached: num(u["cached_input_tokens"]), output: num(u["output_tokens"]) });

/** The `info` of a `token_count` line, or undefined for any other line and for one with no info. */
function tokenInfo(line: Json): Json | undefined {
  const payload = line["payload"];
  if (line["type"] !== "event_msg" || !isObj(payload) || payload["type"] !== "token_count") return undefined;
  const info = payload["info"];
  return isObj(info) ? info : undefined;
}

/**
 * The log's `token_count` lines in order, each with the model and effort in force, what it added to the running total and its
 * payload as text (`copy`: what a copy of the line keeps, whatever its time). The lines before `from` only set the starting
 * total, model and effort: they are a copy of another thread's history.
 */
function* requests(text: string, from = 0): Generator<{ copy: string; at: number; model: string; effort: string | undefined; delta: Counters; last: Json | undefined }> {
  let model = "unknown";
  let effort: string | undefined;
  let prev: Counters = { input: 0, cached: 0, output: 0 };
  for (const [i, raw] of text.split("\n").entries()) {
    const turn = raw.includes('"turn_context"');
    if (!turn && !raw.includes('"token_count"')) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    const payload = line["payload"];
    if (turn && line["type"] === "turn_context" && isObj(payload)) {
      model = str(payload["model"]) ?? model;
      effort = str(payload["effort"]);
      continue;
    }
    const info = tokenInfo(line);
    const total = info !== undefined && isObj(info["total_token_usage"]) ? counters(info["total_token_usage"]) : undefined;
    if (info === undefined || total === undefined) continue;
    // A total that fell is a reset (the counters were zeroed): what it now holds was spent since.
    const reset = total.input < prev.input || total.cached < prev.cached || total.output < prev.output;
    const delta = reset ? total : { input: total.input - prev.input, cached: total.cached - prev.cached, output: total.output - prev.output };
    prev = total;
    // An unchanged total is the same request reported again.
    if (i < from || (delta.input === 0 && delta.cached === 0 && delta.output === 0)) continue;
    yield { copy: JSON.stringify(payload), at: atOf(line), model, effort, delta, last: isObj(info["last_token_usage"]) ? info["last_token_usage"] : undefined };
  }
}

/**
 * The token counts of the logs that are not the task's, by payload. A spawned thread's copy of its parent's history is told by
 * its place (`copiedUntil`); when a log has no `thread_settings_applied` to tell it by, a token count whose payload is one of a
 * log that is not the task's (a coordinator) is that copy, whatever time Codex stamped it with, never the task's spend.
 */
function foreignCounts(all: readonly Log[], own: readonly Log[]): Set<string> {
  const mine = new Set(own);
  const out = new Set<string>();
  for (const l of all) if (!mine.has(l)) for (const r of requests(l.text)) out.add(r.copy);
  return out;
}

/**
 * The payloads of the requests the task's own logs made before `fromMs`: a fork with no `thread_settings_applied` copies them
 * stamped with the time of the copy, which may be inside the window.
 */
function spentBefore(own: readonly Log[], fromMs: number): string[] {
  const out: string[] = [];
  for (const l of own) for (const r of requests(l.text, l.copiedUntil)) if (r.at < fromMs) out.push(r.copy);
  return out;
}

/** The requests of the logs whose time is in [fromMs, toMs), summed by (model, effort); a payload in `seen` is a copy, and is skipped. */
function sum(logs: readonly Log[], fromMs: number, toMs: number, seen: Set<string>): TokenRow[] {
  const by = new Map<string, { -readonly [K in keyof TokenRow]: TokenRow[K] }>();
  // A spawned thread's copied history only sets its starting total (`copiedUntil`); a payload counted in one owned log is not
  // counted again in another, for a copy that has no `thread_settings_applied` after it.
  for (const log of logs) {
    for (const r of requests(log.text, log.copiedUntil)) {
      if (!(r.at >= fromMs && r.at < toMs) || seen.has(r.copy)) continue;
      seen.add(r.copy);
      const key = `${r.model}\t${r.effort ?? ""}`;
      const row =
        by.get(key) ??
        { model: r.model, speed: "standard", messages: 0, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, runtime: "codex", ...(r.effort === undefined ? {} : { effort: r.effort }) };
      row.messages += 1;
      // Codex's input counts the cached part too; Claude's does not, and the rows are Claude's shape.
      row.input += Math.max(0, r.delta.input - r.delta.cached);
      row.output += r.delta.output;
      row.cache_read += r.delta.cached;
      by.set(key, row);
    }
  }
  return addTokens([[...by.values()]]);
}

const noHome = "unavailable: no Codex home directory";
const noSessions = "unavailable: no Codex session logs";

/** The tokens the task's Codex threads spent in the window, or null with the reason they are not known. Never throws. */
export function codexWindowTokens(ctx: Pick<Ctx, "env" | "root">, q: TokenQuery): TokenResult {
  try {
    const home = codexHome(ctx.env);
    if (home === undefined) return { tokens: null, source: noHome };
    if (readDirEntries(paths.join(home, "sessions")) === undefined) return { tokens: null, source: noSessions };
    const fromMs = Date.parse(q.from);
    const toMs = Date.parse(q.to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return { tokens: null, source: "unavailable: the window has no readable times" };
    const all = recentLogs(home, q.task, fromMs);
    const logs = owned(all, rootTest(ctx.root));
    const written = logs.filter((l) => !l.older).length;
    if (written === 0) return { tokens: null, source: NO_ROOT_SOURCE };
    const seen = foreignCounts(all, logs);
    for (const copy of spentBefore(logs, fromMs)) seen.add(copy);
    return { tokens: sum(logs, fromMs, toMs, seen), source: `codex: ${written} session log${written === 1 ? "" : "s"}` };
  } catch (e) {
    return { tokens: null, source: `unavailable: ${e instanceof Error ? (e.message.split("\n")[0] ?? "error") : "error"}` };
  }
}

/**
 * The context the Codex agent of the task started with: the whole input (cached included) of the first request, from the run's
 * start on, of the root whose first stage call is the earliest. Never throws.
 */
export function codexStartContext(ctx: Pick<Ctx, "env" | "root">, q: StartContextQuery): StartContext {
  const unavailable = (why: string): StartContext => ({ tokens: null, source: `unavailable: ${why}` });
  try {
    const home = codexHome(ctx.env);
    if (home === undefined) return unavailable("no Codex home directory");
    if (readDirEntries(paths.join(home, "sessions")) === undefined) return unavailable("no Codex session logs");
    const fromMs = Date.parse(q.from);
    if (!Number.isFinite(fromMs)) return unavailable("the run has no readable start time");
    const all = recentLogs(home, q.task, fromMs);
    const isRoot = rootTest(ctx.root);
    let root: Log | undefined;
    for (const l of all) {
      if (l.older || !isRoot(l)) continue;
      if (root === undefined || (Number.isFinite(l.rootAt) && !((l.rootAt as number) >= (root.rootAt as number)))) root = l;
    }
    if (root === undefined) return { tokens: null, source: NO_ROOT_SOURCE };
    // The context the agent began with is its own first request, not one it copied from a coordinator that spawned it.
    const own = owned(all, isRoot);
    const copied = foreignCounts(all, own);
    for (const copy of spentBefore(own, fromMs)) copied.add(copy);
    let best: { at: number; tokens: number } | undefined;
    for (const r of requests(root.text, root.copiedUntil)) {
      if (!Number.isFinite(r.at) || r.at < fromMs || r.last === undefined || copied.has(r.copy)) continue;
      if (best === undefined || r.at < best.at) best = { at: r.at, tokens: num(r.last["input_tokens"]) };
    }
    return best === undefined ? unavailable("the task's Codex log has no request") : { tokens: best.tokens, source: "codex" };
  } catch (e) {
    return unavailable(e instanceof Error ? (e.message.split("\n")[0] ?? "error") : "error");
  }
}
