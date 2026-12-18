// What a task's transcripts say of one stretch of its work, worked out when the stretch is captured and kept on its `stage` row, so that
// `jig metrics` never opens a transcript: the session that closed it, how many subagents worked in it, the calls its agents made and how many
// failed, and how its time divides between the agent, a person who was asked and a wait for CI. Nothing here throws; what is not known is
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

const NULLS: Fields = { session: null, subagents: null, tool_calls: null, tool_errors: null, agent_seconds: null, person_seconds: null, ci_seconds: null, split_source: null };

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

interface Tally {
  active: boolean;
  person: number;
  ci: number;
}

/** What the owned transcripts say of the window [from, to). */
function tally(files: readonly string[], q: { from: number; to: number }, calls: Map<string, number>): { subagents: number; errors: number; person: number; ci: number } {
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
            if (b["type"] === "tool_use" && Number.isFinite(at)) {
              if (inside && !seenUse.has(id)) {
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
    const got = tally(own.files, window, calls);
    const person = Math.round(got.person / 1000);
    const ci = Math.round(got.ci / 1000);
    return {
      session: claudeSession(ctx.env),
      subagents: got.subagents,
      tool_calls: Object.fromEntries([...calls.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      tool_errors: got.errors,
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
