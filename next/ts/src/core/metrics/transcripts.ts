// The tokens a task's agents spent in a window, read from Claude Code's own transcripts. Jig is not told by the runtime where
// they are, so the path is worked out from the session id, and what belongs to the task is told from what is on disk:
//
//   ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/<any>/<session>.jsonl                      the session's main thread
//   ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/<any>/<session>/subagents/agent-*.jsonl    its subagents
//   …/agent-*.meta.json                                                                     `toolUseId`: the call that started one
//
// A coordinator's session holds the subagents of many tasks, so "the session" is not "the task", and the file that ran
// `autopilot <id> start` may be a coordinator's that started a dozen tasks. The task's own transcripts are the files in which
// `jig task autopilot <id> stage` was run (a tool_use whose command says so): the agent that marks a task's stages is the one
// doing its work. Its descendants are the subagents whose `toolUseId` is a tool_use of a file already owned, to a fixed point.
// A task with no run has no `autopilot … stage` call; its root is the agent whose Bash call was `context resolve --task <id> --stage <s>`,
// the call that writes its stage marks (core/metrics/marks.ts).
// Roots are looked for again at every boundary among the files written since the stretch began (a root is written at every
// stage mark), so a run resumed in another session is found too. Nothing here throws: a failure is a `null` with its reason.

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDirEntries, readText } from "../storage/files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { mtimeMs } from "../storage/taskfiles.ts";
import { codexStartContext, codexWindowTokens, hasCodexSessions } from "./codex.ts";

export interface TokenRow {
  readonly model: string;
  readonly speed: string;
  readonly messages: number;
  readonly input: number;
  readonly output: number;
  readonly cache_read: number;
  readonly cache_write_5m: number;
  readonly cache_write_1h: number;
  /** Set on rows read from another runtime's logs (Codex: "codex", with its reasoning `effort`); a Claude Code row has neither. */
  readonly runtime?: string;
  readonly effort?: string;
}

export interface TokenResult {
  /** null: not known (see `source`); [] is a window in which nothing was spent. */
  readonly tokens: TokenRow[] | null;
  readonly source: string;
}

export interface TokenQuery {
  readonly task: string;
  /** The window [from, to), UTC. */
  readonly from: string;
  readonly to: string;
}

/** The sum of token rows by (model, speed, runtime, effort), in a stable order. */
export function addTokens(lists: ReadonlyArray<readonly TokenRow[]>): TokenRow[] {
  const by = new Map<string, TokenRow>();
  for (const list of lists) {
    for (const r of list) {
      const key = `${r.model}\t${r.speed}\t${r.runtime ?? ""}\t${r.effort ?? ""}`;
      const o = by.get(key);
      by.set(
        key,
        o === undefined
          ? r
          : {
              model: r.model,
              speed: r.speed,
              messages: o.messages + r.messages,
              input: o.input + r.input,
              output: o.output + r.output,
              cache_read: o.cache_read + r.cache_read,
              cache_write_5m: o.cache_write_5m + r.cache_write_5m,
              cache_write_1h: o.cache_write_1h + r.cache_write_1h,
              ...(r.runtime === undefined ? {} : { runtime: r.runtime }),
              ...(r.effort === undefined ? {} : { effort: r.effort }),
            },
      );
    }
  }
  const order = (x: string | undefined, y: string | undefined): number => ((x ?? "") === (y ?? "") ? 0 : (x ?? "") < (y ?? "") ? -1 : 1);
  return [...by.values()].sort((a, b) => order(a.model, b.model) || order(a.speed, b.speed) || order(a.runtime, b.runtime) || order(a.effort, b.effort));
}

/** Input, output and every cache token of the rows. */
export function totalTokens(rows: readonly TokenRow[]): number {
  return rows.reduce((n, r) => n + r.input + r.output + r.cache_read + r.cache_write_5m + r.cache_write_1h, 0);
}

type Json = Record<string, unknown>;

export const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function parse(line: string): Json | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The content blocks of a transcript line's message. */
export function blocks(line: Json): Json[] {
  const message = line["message"];
  if (!isObj(message)) return [];
  const content = message["content"];
  return Array.isArray(content) ? content.filter(isObj) : [];
}

/** The ids of the tool_use blocks of a transcript. */
function toolUseIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const raw of text.split("\n")) {
    if (!raw.includes('"tool_use"')) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    for (const b of blocks(line)) if (b["type"] === "tool_use" && typeof b["id"] === "string") ids.add(b["id"]);
  }
  return ids;
}

/**
 * Whose transcripts count as a task's: those of the agent that marks the stages of a run (`autopilot <id> stage`), or, for a task with
 * no run, of the one that enters them (`context resolve --task <id> --stage <s>`, which writes the stage marks).
 */
export type RootKind = "autopilot" | "marks";

/** The `--task <id>` of a command, the id as its own word: `--task T-1`, `--task=T-1` and quoted, not `--task T-10`. */
function taskWord(task: string): RegExp {
  return new RegExp(`--task[ =]["']?${task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?(?![A-Za-z0-9._-])`);
}

/** Whether a Bash command is the one that marks a stage of the task, as `kind` tells it. */
function marksStage(command: string, task: string, kind: RootKind): boolean {
  if (kind === "autopilot") return command.includes(stageNeedle(task));
  return command.includes("context resolve") && command.includes("--stage") && taskWord(task).test(command);
}

/** Whether a Bash tool_use of the transcript is a command that marks a stage of the task. */
function marksIn(text: string, task: string, kind: RootKind): boolean {
  const quick = kind === "autopilot" ? stageNeedle(task) : "context resolve";
  if (!text.includes(quick)) return false;
  for (const raw of text.split("\n")) {
    if (!raw.includes(quick) || !raw.includes('"tool_use"')) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    for (const b of blocks(line)) {
      const input = b["input"];
      if (b["type"] === "tool_use" && isObj(input) && typeof input["command"] === "string" && marksStage(input["command"], task, kind)) return true;
    }
  }
  return false;
}

/** `${CLAUDE_CONFIG_DIR:-$HOME/.claude}`, or undefined when neither is known. */
export function configDir(env: Ctx["env"]): string | undefined {
  const dir = env["CLAUDE_CONFIG_DIR"];
  if (dir !== undefined && dir !== "") return dir;
  const home = env["HOME"];
  return home === undefined || home === "" ? undefined : paths.join(home, ".claude");
}

interface Sub {
  readonly file: string;
  readonly meta: string;
}

interface Found {
  readonly mains: string[];
  readonly subs: Sub[];
}

/** The session's transcripts under every project directory of the configuration directory. */
export function discover(base: string, session: string): Found {
  const projects = paths.join(base, "projects");
  const mains: string[] = [];
  const subs: Sub[] = [];
  for (const e of readDirEntries(projects) ?? []) {
    if (e.kind !== "dir") continue;
    const main = paths.join(projects, e.name, `${session}.jsonl`);
    if (isFile(main)) mains.push(main);
    const dir = paths.join(projects, e.name, session, "subagents");
    for (const s of readDirEntries(dir) ?? []) {
      if (s.kind !== "file" || !/^agent-.*\.jsonl$/.test(s.name)) continue;
      subs.push({ file: paths.join(dir, s.name), meta: paths.join(dir, s.name.replace(/\.jsonl$/, ".meta.json")) });
    }
  }
  return { mains, subs };
}

export function toolUseIdOfMeta(file: string): string | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  const v = parse(text);
  const id = v?.["toolUseId"];
  return typeof id === "string" ? id : undefined;
}

/** The Claude Code session id of this process (`CLAUDE_CODE_SESSION_ID`), or "" when there is none or it is not a valid id. */
export function claudeSession(env: Ctx["env"]): string {
  const session = env["CLAUDE_CODE_SESSION_ID"] ?? "";
  return session !== "" && validTaskId(session) ? session : "";
}

/** The command a task's agent runs to mark a stage: what makes a transcript the task's own. */
export function stageNeedle(task: string): string {
  return `autopilot ${task} stage`;
}

/** The session's transcripts, or the reason they cannot be looked for (no session id, no configuration directory). */
function sessionFiles(env: Ctx["env"]): Found | string {
  const session = claudeSession(env);
  if (session === "") return "no Claude Code session id";
  const base = configDir(env);
  if (base === undefined) return "no Claude Code configuration directory";
  return discover(base, session);
}

interface Root {
  readonly file: string;
  readonly text: string;
}

/** The task's own transcripts, read once: the files written since `fromMs` in which a stage of the task was marked. */
function ownRoots(task: string, found: Found, fromMs: number, kind: RootKind = "autopilot"): Root[] {
  const roots: Root[] = [];
  for (const file of [...found.mains, ...found.subs.map((s) => s.file)]) {
    const m = mtimeMs(file);
    if (m === undefined || m < fromMs) continue;
    const text = readText(file);
    if (text !== undefined && marksIn(text, task, kind)) roots.push({ file, text });
  }
  return roots;
}

/** The roots and every subagent started, directly or not, by a tool_use of a file already owned. */
function owned(roots: readonly Root[], found: Found, fromMs: number): string[] {
  const own = new Set(roots.map((r) => r.file));
  const ids = new Set<string>();
  const take = (text: string): void => {
    for (const id of toolUseIds(text)) ids.add(id);
  };
  for (const r of roots) take(r.text);
  const pending = found.subs.filter((s) => !own.has(s.file) && (mtimeMs(s.file) ?? 0) >= fromMs);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of pending) {
      if (own.has(s.file)) continue;
      const id = toolUseIdOfMeta(s.meta);
      if (id === undefined || !ids.has(id)) continue;
      own.add(s.file);
      take(readText(s.file) ?? "");
      grew = true;
    }
  }
  return [...own];
}

/**
 * What a transcript holds of its own. A fork's transcript begins with a copy of what it was forked from, up to the message with
 * the call that started it (`launch`, the meta file's `toolUseId`); the copies keep their message ids and times and take the
 * fork's agent id, so only that call tells where they end. A transcript without the call, every other agent's, is all its own.
 */
export function afterLaunch(text: string, launch: string): string {
  if (!text.includes(launch)) return text;
  const lines = text.split("\n");
  const messageId = (line: Json | undefined): unknown => (isObj(line?.["message"]) ? line["message"]["id"] : undefined);
  let id: unknown;
  for (const raw of lines) {
    if (!raw.includes(launch)) continue;
    const line = parse(raw);
    if (line !== undefined && blocks(line).some((b) => b["type"] === "tool_use" && b["id"] === launch)) id = messageId(line);
    if (typeof id === "string") break;
  }
  if (typeof id !== "string") return text;
  // One message is written on several lines, so the copy ends at the last one of the launching message.
  const last = lines.findLastIndex((raw) => raw.includes(id as string) && messageId(parse(raw)) === id);
  return lines.slice(last + 1).join("\n");
}

/** `afterLaunch` of a file: a subagent's own lines, a main thread's all. */
export function ownText(file: string): string {
  const text = readText(file) ?? "";
  const launch = isSubagentFile(file) ? toolUseIdOfMeta(file.replace(/\.jsonl$/, ".meta.json")) : undefined;
  return launch === undefined ? text : afterLaunch(text, launch);
}

/** What one assistant line of a transcript spent: its model and speed, its tokens as `sum` reads them, when and as which message. */
export interface LineUsage {
  readonly model: string;
  readonly speed: string;
  readonly input: number;
  readonly output: number;
  readonly cache_read: number;
  readonly cache_write_5m: number;
  readonly cache_write_1h: number;
  /** The line's time in ms; NaN when it has none. */
  readonly at: number;
  readonly id: string | undefined;
}

/** The usage of a parsed transcript line; undefined for a line that is not an assistant's with a usage, or is a synthetic one. */
export function lineUsage(line: Record<string, unknown>): LineUsage | undefined {
  if (line["type"] !== "assistant") return undefined;
  const message = line["message"];
  if (!isObj(message) || !isObj(message["usage"])) return undefined;
  const model = message["model"];
  if (typeof model !== "string" || model === "<synthetic>") return undefined;
  const usage = message["usage"];
  const creation = usage["cache_creation"];
  return {
    model,
    speed: typeof usage["speed"] === "string" ? usage["speed"] : "standard",
    input: num(usage["input_tokens"]),
    output: num(usage["output_tokens"]),
    cache_read: num(usage["cache_read_input_tokens"]),
    cache_write_5m: isObj(creation) ? num(creation["ephemeral_5m_input_tokens"]) : num(usage["cache_creation_input_tokens"]),
    cache_write_1h: isObj(creation) ? num(creation["ephemeral_1h_input_tokens"]) : 0,
    at: typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN,
    id: typeof message["id"] === "string" ? message["id"] : undefined,
  };
}

/** The assistant lines of the files whose timestamp is in [fromMs, toMs), once per message id, summed by (model, speed). */
function sum(files: readonly string[], fromMs: number, toMs: number): TokenRow[] {
  const seen = new Set<string>();
  const by = new Map<string, { -readonly [K in keyof TokenRow]: TokenRow[K] }>();
  for (const file of files) {
    if ((mtimeMs(file) ?? 0) < fromMs) continue;
    for (const raw of ownText(file).split("\n")) {
      if (!raw.includes('"usage"')) continue;
      // The timestamp is read off the text, so a line outside the window is never parsed.
      const stamp = /"timestamp":"([^"]*)"/.exec(raw);
      if (stamp !== null) {
        const t = Date.parse(stamp[1] as string);
        if (Number.isFinite(t) && !(t >= fromMs && t < toMs)) continue;
      }
      const line = parse(raw);
      const u = line === undefined ? undefined : lineUsage(line);
      if (u === undefined || !(u.at >= fromMs && u.at < toMs)) continue;
      // One message is written on several lines with the same usage: it is counted once.
      if (u.id !== undefined) {
        if (seen.has(u.id)) continue;
        seen.add(u.id);
      }
      const key = `${u.model}\t${u.speed}`;
      const row = by.get(key) ?? { model: u.model, speed: u.speed, messages: 0, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
      row.messages += 1;
      row.input += u.input;
      row.output += u.output;
      row.cache_read += u.cache_read;
      row.cache_write_5m += u.cache_write_5m;
      row.cache_write_1h += u.cache_write_1h;
      by.set(key, row);
    }
  }
  return addTokens([[...by.values()]]);
}

/** The reason `windowTokens` gives when no transcript of the session marked a stage of the task. */
export const NO_ROOT_SOURCE = "unavailable: no transcript marked a stage of this task";

/** The same for a task with no run, whose stages are marked by `context resolve`. */
export const NO_MARKS_ROOT_SOURCE = "unavailable: no transcript resolved a stage of this task";

/**
 * The start of the `tokens_source` of a stage line the coordinator closed after a pickup, when no agent's transcript marked
 * the stretch: its tokens are not the task's, so a sum of the task's tokens skips the line.
 */
export const PICKUP_SOURCE_PREFIX = "unavailable: after a pickup, closed by the coordinator";

/** The transcripts that are a task's in a window, or why none can be told. */
export type Owned = { readonly files: readonly string[] } | { readonly source: string };

/** Whether a transcript is a subagent's (`<session>/subagents/agent-*.jsonl`). */
export const isSubagentFile = (file: string): boolean => /[\\/]subagents[\\/]/.test(file);

/** The task's own transcripts in the window, or the reason they are not known. Never throws. */
export function ownedFiles(ctx: Pick<Ctx, "env">, q: TokenQuery, kind: RootKind = "autopilot"): Owned {
  const unavailable = (why: string): Owned => ({ source: `unavailable: ${why}` });
  try {
    const found = sessionFiles(ctx.env);
    if (typeof found === "string") return unavailable(found);
    const fromMs = Date.parse(q.from);
    if (!Number.isFinite(fromMs) || !Number.isFinite(Date.parse(q.to))) return unavailable("the window has no readable times");
    const roots = ownRoots(q.task, found, fromMs, kind);
    if (roots.length === 0) return { source: kind === "autopilot" ? NO_ROOT_SOURCE : NO_MARKS_ROOT_SOURCE };
    return { files: owned(roots, found, fromMs) };
  } catch (e) {
    return unavailable(e instanceof Error ? e.message.split("\n")[0] ?? "error" : "error");
  }
}

/**
 * What two runtimes' answers come to: both known, the sum (the sources side by side); one known, that one; neither, Claude Code's
 * reason, unless there is no Claude Code session to look for and Codex keeps logs, when Codex's reason is the better one (it is
 * NO_ROOT_SOURCE when no log marked a stage, which a pickup is told by).
 */
function combine<T extends { readonly source: string }>(ctx: Pick<Ctx, "env">, claude: T, codex: T, known: (r: T) => boolean, both: (a: T, b: T) => T): T {
  if (known(claude) && known(codex)) return both(claude, codex);
  if (known(claude)) return claude;
  if (known(codex)) return codex;
  return claudeSession(ctx.env) === "" && hasCodexSessions(ctx.env) ? codex : claude;
}

/** The tokens of an owned set of transcripts in the window, or null with the reason. Never throws. */
export function ownedTokens(own: Owned, q: TokenQuery): TokenResult {
  if ("source" in own) return { tokens: null, source: own.source };
  try {
    const files = own.files;
    return { tokens: sum(files, Date.parse(q.from), Date.parse(q.to)), source: `claude-code: ${files.length} transcript${files.length === 1 ? "" : "s"}` };
  } catch (e) {
    return { tokens: null, source: `unavailable: ${e instanceof Error ? e.message.split("\n")[0] ?? "error" : "error"}` };
  }
}

/** The two runtimes' answers for a window as one, as `combine` says. */
export function combineTokens(ctx: Pick<Ctx, "env">, claude: TokenResult, codex: TokenResult): TokenResult {
  return combine(ctx, claude, codex, (r) => r.tokens !== null, (a, b) => ({ tokens: addTokens([a.tokens ?? [], b.tokens ?? []]), source: `${a.source}; ${b.source}` }));
}

/** Claude Code's answer for the window with what the task's Codex threads spent added. Never throws. */
export function withCodex(ctx: Pick<Ctx, "env" | "root">, claude: TokenResult, q: TokenQuery): TokenResult {
  return combineTokens(ctx, claude, codexWindowTokens(ctx, q));
}

/** The tokens the task's agents spent in the window, from Claude Code's transcripts and Codex's session logs, or null with the reason. Never throws. */
export function windowTokens(ctx: Pick<Ctx, "env" | "root">, q: TokenQuery): TokenResult {
  return withCodex(ctx, ownedTokens(ownedFiles(ctx, q), q), q);
}

export interface StartContextQuery {
  readonly task: string;
  /** Only files written at or after this time (UTC) are looked at: the start of the run. */
  readonly from: string;
}

export interface StartContext {
  /** The size of the context of the run agent's first request; null: not known (see `source`). */
  readonly tokens: number | null;
  readonly source: string;
}

/** The time of the first Bash tool_use of the transcript that ran a command containing `needle`, in ms; undefined when none did. */
function firstRanAt(text: string, needle: string): number | undefined {
  if (!text.includes(needle)) return undefined;
  let first: number | undefined;
  for (const raw of text.split("\n")) {
    if (!raw.includes(needle) || !raw.includes('"tool_use"')) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
    if (!Number.isFinite(at)) continue;
    for (const b of blocks(line)) {
      if (b["type"] !== "tool_use") continue;
      const input = b["input"];
      if (isObj(input) && typeof input["command"] === "string" && input["command"].includes(needle)) {
        if (first === undefined || at < first) first = at;
      }
    }
  }
  return first;
}

/** The context of the earliest assistant request of a transcript at or after `fromMs`: input and every cache token, as `sum` reads them. */
function firstRequest(text: string, fromMs: number): number | undefined {
  let best: { at: number; tokens: number } | undefined;
  for (const raw of text.split("\n")) {
    if (!raw.includes('"usage"')) continue;
    const line = parse(raw);
    const u = line === undefined ? undefined : lineUsage(line);
    if (u === undefined || !Number.isFinite(u.at) || u.at < fromMs) continue;
    if (best === undefined || u.at < best.at) best = { at: u.at, tokens: u.input + u.cache_read + u.cache_write_5m + u.cache_write_1h };
  }
  return best?.tokens;
}

/**
 * How much context the agent that ran the task started with: the input and cache tokens of the first request, from the run's start on, of the task's root
 * transcript (the file in which `autopilot <id> stage` was run; when several, the one whose first such call is the earliest).
 * Found as `windowTokens` finds the session. Never throws: a failure is a null with its reason.
 */
export function startContext(ctx: Pick<Ctx, "env" | "root">, q: StartContextQuery): StartContext {
  const claude = claudeStartContext(ctx, q);
  if (claude.tokens !== null) return claude;
  return combine(ctx, claude, codexStartContext(ctx, q), (r) => r.tokens !== null, (a) => a);
}

function claudeStartContext(ctx: Pick<Ctx, "env">, q: StartContextQuery): StartContext {
  const unavailable = (why: string): StartContext => ({ tokens: null, source: `unavailable: ${why}` });
  try {
    const found = sessionFiles(ctx.env);
    if (typeof found === "string") return unavailable(found);
    const fromMs = Date.parse(q.from);
    if (!Number.isFinite(fromMs)) return unavailable("the run has no readable start time");
    const needle = stageNeedle(q.task);
    let root: { text: string; at: number } | undefined;
    for (const { text } of ownRoots(q.task, found, fromMs)) {
      const at = firstRanAt(text, needle);
      if (at !== undefined && (root === undefined || at < root.at)) root = { text, at };
    }
    if (root === undefined) return { tokens: null, source: NO_ROOT_SOURCE };
    const tokens = firstRequest(root.text, fromMs);
    return tokens === undefined ? unavailable("the task's transcript has no request") : { tokens, source: "claude-code" };
  } catch (e) {
    return unavailable(e instanceof Error ? e.message.split("\n")[0] ?? "error" : "error");
  }
}
