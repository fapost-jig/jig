// What a task's transcripts say of one stretch of its work, worked out when the stretch is captured and kept on its `stage` row, so that
// `jig metrics` never opens a transcript: the session that closed it, how many subagents worked in it, the calls its agents made and how many
// failed, each model's file edits and how many repeated a failed one, and how its time divides between the agent, a person who was asked and a wait for CI. Nothing here throws; what is not known is
// null, and the row's `tokens_source` says why.

import type { Ctx } from "../context.ts";
import { readText } from "../storage/files.ts";
import { mtimeMs } from "../storage/taskfiles.ts";
import { blocks, claudeSession, isObj, isSubagentFile, ownedFiles, ownedTokens, parse } from "./transcripts.ts";
import type { Owned, RootKind, TokenQuery, TokenResult } from "./transcripts.ts";

export const SPLIT_SOURCE =
  "person = idle before a person's prompt in the main thread of the owned transcripts; CI = Bash calls of task ship, run watch and pr checks, from the call to its result; agent = the rest";
export const EFFORT_SOURCE = "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known";
export const NO_EFFORT_SOURCE = "unavailable: the runtime named no effort (CLAUDE_EFFORT is unset)";

export type Fields = Record<string, unknown>;

/** The Bash commands that wait for CI. */
const CI_COMMAND = /\b(task ship|run watch|pr checks)\b/;

const NULLS: Fields = { session: null, subagents: null, tool_calls: null, tool_errors: null, edits: null, agent_seconds: null, person_seconds: null, ci_seconds: null, split_source: null };

/** The effort fields: the process's own, whatever the transcripts say. */
function effortFields(env: Ctx["env"]): Fields {
  const effort = env["CLAUDE_EFFORT"] ?? "";
  return effort === "" ? { effort: null, effort_source: NO_EFFORT_SOURCE } : { effort, effort_source: EFFORT_SOURCE };
}

/** The length of the overlap of [from, to] and the window, in ms. */
const overlap = (from: number, to: number, window: { from: number; to: number }): number => Math.max(0, Math.min(to, window.to) - Math.max(from, window.from));

/** Whether a line of the main thread is a person's prompt: text the person wrote, not a tool's result nor a line the runtime wrote. */
function isPrompt(line: Record<string, unknown>): boolean {
  if (line["type"] !== "user" || line["isMeta"] === true) return false;
  const message = line["message"];
  if (!isObj(message)) return false;
  const content = message["content"];
  if (typeof content === "string") return true;
  return Array.isArray(content) && !content.some((b) => isObj(b) && b["type"] === "tool_result");
}

/** The tools whose calls are edits of a file. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

export interface EditCount {
  calls: number;
  /** The calls that repeat a failed edit of the same file by the same tool. */
  repeated: number;
}

/** What one transcript has shown of its edits so far: the last edit of each file, and the calls that failed. */
interface EditMemory {
  readonly last: Map<string, { name: string; id: string }>;
  readonly failed: Set<string>;
}

const editMemory = (): EditMemory => ({ last: new Map(), failed: new Set() });

/** The file an edit names: `notebook_path` for NotebookEdit, `file_path` for the others. */
function editPath(name: string, input: unknown): string | null {
  if (!isObj(input)) return null;
  const path = input[name === "NotebookEdit" ? "notebook_path" : "file_path"];
  return typeof path === "string" && path !== "" ? path : null;
}

/**
 * Reads one tool_use or tool_result block of a transcript into `memory`, and when `counted` adds an edit to its model in `out`. An edit
 * is repeated when the previous edit of the same path in the transcript used the same tool and its result was an error. A block that
 * names no path counts but neither repeats nor is repeated. Every block is read, counted or not: the failed call may be before the window.
 */
function readEdit(memory: EditMemory, line: Record<string, unknown>, b: Record<string, unknown>, counted: boolean, out: Map<string, EditCount>): void {
  if (b["type"] === "tool_result") {
    if (b["is_error"] === true && typeof b["tool_use_id"] === "string") memory.failed.add(b["tool_use_id"]);
    return;
  }
  const name = b["name"];
  if (b["type"] !== "tool_use" || typeof name !== "string" || !EDIT_TOOLS.has(name)) return;
  const id = typeof b["id"] === "string" ? b["id"] : "";
  const path = editPath(name, b["input"]);
  const previous = path === null ? undefined : memory.last.get(path);
  if (counted) {
    const message = line["message"];
    const named = isObj(message) ? message["model"] : undefined;
    const model = typeof named === "string" && named !== "" && named !== "<synthetic>" ? named : "unknown";
    const mine = out.get(model) ?? { calls: 0, repeated: 0 };
    mine.calls += 1;
    if (previous !== undefined && previous.name === name && memory.failed.has(previous.id)) mine.repeated += 1;
    out.set(model, mine);
  }
  if (path !== null) memory.last.set(path, { name, id });
}

/** The counts by model, the models in byte order. */
const editsOf = (counts: ReadonlyMap<string, EditCount>): Record<string, EditCount> =>
  Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The edits of one transcript's text in the window [from, to), by model; `seen` holds the calls already counted elsewhere. */
export function countEdits(text: string, window: { from: number; to: number }, seen: Set<string> = new Set()): Record<string, EditCount> {
  const memory = editMemory();
  const out = new Map<string, EditCount>();
  for (const raw of text.split("\n")) {
    const line = parse(raw);
    if (line === undefined) continue;
    const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
    for (const b of blocks(line)) {
      const id = typeof b["id"] === "string" ? b["id"] : "";
      const fresh = b["type"] === "tool_use" && at >= window.from && at < window.to && !seen.has(id);
      if (fresh && id !== "") seen.add(id);
      if (b["type"] === "tool_result" || Number.isFinite(at)) readEdit(memory, line, b, fresh, out);
    }
  }
  return editsOf(out);
}

interface Tally {
  active: boolean;
  person: number;
  ci: number;
}

/** What the owned transcripts say of the window [from, to). */
function tally(files: readonly string[], q: { from: number; to: number }, calls: Map<string, number>, edits: Map<string, EditCount>): { subagents: number; errors: number; person: number; ci: number } {
  const seenUse = new Set<string>();
  const seenError = new Set<string>();
  const total = { subagents: 0, errors: 0, person: 0, ci: 0 };
  for (const file of files) {
    if ((mtimeMs(file) ?? 0) < q.from) continue;
    const main = !isSubagentFile(file);
    const t: Tally = { active: false, person: 0, ci: 0 };
    const stamped = (raw: string): number => {
      const m = /"timestamp":"([^"]*)"/.exec(raw);
      return m === null ? Number.NaN : Date.parse(m[1] as string);
    };
    const memory = editMemory();
    const waits = new Map<string, number>();
    const results = new Map<string, number>();
    let before = Number.NaN;
    for (const raw of (readText(file) ?? "").split("\n")) {
      const at = stamped(raw);
      const inside = at >= q.from && at < q.to;
      if (inside) t.active = true;
      if (raw.includes('"tool_use"') || raw.includes('"tool_result"') || (main && raw.includes('"type":"user"'))) {
        const line = parse(raw);
        if (line !== undefined) {
          if (main && Number.isFinite(at) && Number.isFinite(before) && isPrompt(line)) t.person += overlap(before, at, q);
          for (const b of blocks(line)) {
            const id = typeof b["id"] === "string" ? b["id"] : typeof b["tool_use_id"] === "string" ? b["tool_use_id"] : "";
            // A failed call marks the next edit of its file, whether or not its result is in the window.
            if (b["type"] === "tool_result") readEdit(memory, line, b, false, edits);
            if (b["type"] === "tool_use" && Number.isFinite(at)) {
              const fresh = inside && !seenUse.has(id);
              readEdit(memory, line, b, fresh, edits);
              if (fresh) {
                if (id !== "") seenUse.add(id);
                const name = typeof b["name"] === "string" ? b["name"] : "unknown";
                calls.set(name, (calls.get(name) ?? 0) + 1);
              }
              const input = b["input"];
              if (id !== "" && b["name"] === "Bash" && isObj(input) && typeof input["command"] === "string" && CI_COMMAND.test(input["command"])) waits.set(id, at);
            } else if (b["type"] === "tool_result" && Number.isFinite(at)) {
              if (id !== "" && !results.has(id)) results.set(id, at);
              if (inside && b["is_error"] === true && !seenError.has(id)) {
                if (id !== "") seenError.add(id);
                total.errors += 1;
              }
            }
          }
        }
      }
      if (Number.isFinite(at)) before = at;
    }
    // A wait counts when its result is in the file: a ship still running when the capture happens counts nowhere.
    for (const [id, start] of waits) {
      const end = results.get(id);
      if (end !== undefined) t.ci += overlap(start, end, q);
    }
    if (t.active && !main) total.subagents += 1;
    total.person += t.person;
    total.ci += t.ci;
  }
  return total;
}

/** The activity fields of a window over the transcripts `own` names; null for each of them when those are not known. Never throws. */
export function activityFields(ctx: Pick<Ctx, "env">, q: TokenQuery, seconds: number, own: Owned): Fields {
  const effort = effortFields(ctx.env);
  if ("source" in own) return { ...NULLS, ...effort };
  try {
    const window = { from: Date.parse(q.from), to: Date.parse(q.to) };
    const calls = new Map<string, number>();
    const edits = new Map<string, EditCount>();
    const got = tally(own.files, window, calls, edits);
    const person = Math.round(got.person / 1000);
    const ci = Math.round(got.ci / 1000);
    return {
      session: claudeSession(ctx.env),
      subagents: got.subagents,
      tool_calls: Object.fromEntries([...calls.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      tool_errors: got.errors,
      edits: editsOf(edits),
      agent_seconds: Math.max(0, seconds - person - ci),
      person_seconds: person,
      ci_seconds: ci,
      split_source: SPLIT_SOURCE,
      ...effort,
    };
  } catch {
    return { ...NULLS, ...effort };
  }
}

/** What a captured stretch holds from the transcripts: the tokens and the activity of the task's agents in the window. Never throws. */
export function windowFacts(ctx: Pick<Ctx, "env">, q: TokenQuery, seconds: number, kind: RootKind): { got: TokenResult; fields: Fields } {
  const own = ownedFiles(ctx, q, kind);
  return { got: ownedTokens(own, q), fields: activityFields(ctx, q, seconds, own) };
}
