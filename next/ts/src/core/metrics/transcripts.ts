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
// Roots are looked for again at every boundary among the files written since the stretch began (a root is written at every
// stage mark), so a run resumed in another session is found too. Nothing here throws: a failure is a `null` with its reason.

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDirEntries, readText } from "../storage/files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { mtimeMs } from "../storage/taskfiles.ts";

export interface TokenRow {
  readonly model: string;
  readonly speed: string;
  readonly messages: number;
  readonly input: number;
  readonly output: number;
  readonly cache_read: number;
  readonly cache_write_5m: number;
  readonly cache_write_1h: number;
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

/** The sum of token rows by (model, speed), in a stable order. */
export function addTokens(lists: ReadonlyArray<readonly TokenRow[]>): TokenRow[] {
  const by = new Map<string, TokenRow>();
  for (const list of lists) {
    for (const r of list) {
      const key = `${r.model}\t${r.speed}`;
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
            },
      );
    }
  }
  return [...by.values()].sort((a, b) => (a.model === b.model ? (a.speed < b.speed ? -1 : 1) : a.model < b.model ? -1 : 1));
}

/** Input, output and every cache token of the rows. */
export function totalTokens(rows: readonly TokenRow[]): number {
  return rows.reduce((n, r) => n + r.input + r.output + r.cache_read + r.cache_write_5m + r.cache_write_1h, 0);
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function parse(line: string): Json | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The content blocks of a transcript line's message. */
function blocks(line: Json): Json[] {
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

/** Whether a Bash tool_use of the transcript ran a command containing `needle`. */
function ranCommand(text: string, needle: string): boolean {
  if (!text.includes(needle)) return false;
  for (const raw of text.split("\n")) {
    if (!raw.includes(needle) || !raw.includes('"tool_use"')) continue;
    const line = parse(raw);
    if (line === undefined) continue;
    for (const b of blocks(line)) {
      if (b["type"] !== "tool_use") continue;
      const input = b["input"];
      if (isObj(input) && typeof input["command"] === "string" && input["command"].includes(needle)) return true;
    }
  }
  return false;
}

/** `${CLAUDE_CONFIG_DIR:-$HOME/.claude}`, or undefined when neither is known. */
function configDir(env: Ctx["env"]): string | undefined {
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
function discover(base: string, session: string): Found {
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

function toolUseIdOfMeta(file: string): string | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  const v = parse(text);
  const id = v?.["toolUseId"];
  return typeof id === "string" ? id : undefined;
}

/** The task's own transcripts: the files written since `fromMs` in which `autopilot <id> stage` was run. */
function ownRoots(q: TokenQuery, found: Found, fromMs: number): string[] {
  const needle = `autopilot ${q.task} stage`;
  const roots: string[] = [];
  for (const file of [...found.mains, ...found.subs.map((s) => s.file)]) {
    const m = mtimeMs(file);
    if (m === undefined || m < fromMs) continue;
    const text = readText(file);
    if (text !== undefined && ranCommand(text, needle)) roots.push(file);
  }
  return roots;
}

/** The roots and every subagent started, directly or not, by a tool_use of a file already owned. */
function owned(roots: readonly string[], found: Found, fromMs: number): string[] {
  const own = new Set(roots);
  const ids = new Set<string>();
  const take = (file: string): void => {
    for (const id of toolUseIds(readText(file) ?? "")) ids.add(id);
  };
  for (const r of own) take(r);
  const pending = found.subs.filter((s) => !own.has(s.file) && (mtimeMs(s.file) ?? 0) >= fromMs);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of pending) {
      if (own.has(s.file)) continue;
      const id = toolUseIdOfMeta(s.meta);
      if (id === undefined || !ids.has(id)) continue;
      own.add(s.file);
      take(s.file);
      grew = true;
    }
  }
  return [...own];
}

/** The assistant lines of the files whose timestamp is in [fromMs, toMs), once per message id, summed by (model, speed). */
function sum(files: readonly string[], fromMs: number, toMs: number): TokenRow[] {
  const seen = new Set<string>();
  const by = new Map<string, { -readonly [K in keyof TokenRow]: TokenRow[K] }>();
  for (const file of files) {
    if ((mtimeMs(file) ?? 0) < fromMs) continue;
    for (const raw of (readText(file) ?? "").split("\n")) {
      if (!raw.includes('"usage"')) continue;
      // The timestamp is read off the text, so a line outside the window is never parsed.
      const stamp = /"timestamp":"([^"]*)"/.exec(raw);
      if (stamp !== null) {
        const t = Date.parse(stamp[1] as string);
        if (Number.isFinite(t) && !(t >= fromMs && t < toMs)) continue;
      }
      const line = parse(raw);
      if (line === undefined || line["type"] !== "assistant") continue;
      const message = line["message"];
      if (!isObj(message) || !isObj(message["usage"])) continue;
      const model = message["model"];
      if (typeof model !== "string" || model === "<synthetic>") continue;
      const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
      if (!(at >= fromMs && at < toMs)) continue;
      // One message is written on several lines with the same usage: it is counted once.
      const id = message["id"];
      if (typeof id === "string") {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      const usage = message["usage"];
      const speed = typeof usage["speed"] === "string" ? usage["speed"] : "standard";
      const creation = usage["cache_creation"];
      const write5 = isObj(creation) ? num(creation["ephemeral_5m_input_tokens"]) : num(usage["cache_creation_input_tokens"]);
      const write1 = isObj(creation) ? num(creation["ephemeral_1h_input_tokens"]) : 0;
      const key = `${model}\t${speed}`;
      const row = by.get(key) ?? { model, speed, messages: 0, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
      row.messages += 1;
      row.input += num(usage["input_tokens"]);
      row.output += num(usage["output_tokens"]);
      row.cache_read += num(usage["cache_read_input_tokens"]);
      row.cache_write_5m += write5;
      row.cache_write_1h += write1;
      by.set(key, row);
    }
  }
  return addTokens([[...by.values()]]);
}

/** The tokens the task's agents spent in the window, or null with the reason they are not known. Never throws. */
export function windowTokens(ctx: Pick<Ctx, "env">, q: TokenQuery): TokenResult {
  const unavailable = (why: string): TokenResult => ({ tokens: null, source: `unavailable: ${why}` });
  try {
    const session = ctx.env["CLAUDE_CODE_SESSION_ID"] ?? "";
    if (session === "" || !validTaskId(session)) return unavailable("no Claude Code session id");
    const base = configDir(ctx.env);
    if (base === undefined) return unavailable("no Claude Code configuration directory");
    const fromMs = Date.parse(q.from);
    const toMs = Date.parse(q.to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return unavailable("the window has no readable times");
    const found = discover(base, session);
    const roots = ownRoots(q, found, fromMs);
    if (roots.length === 0) return unavailable("no transcript marked a stage of this task");
    const files = owned(roots, found, fromMs);
    return { tokens: sum(files, fromMs, toMs), source: `claude-code: ${files.length} transcript${files.length === 1 ? "" : "s"}` };
  } catch (e) {
    return unavailable(e instanceof Error ? e.message.split("\n")[0] ?? "error" : "error");
  }
}
