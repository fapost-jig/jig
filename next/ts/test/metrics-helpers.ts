// Shared by the metrics-*.test.ts files: synthetic Claude Code transcripts in a throwaway configuration directory, and the
// instants the scenarios run at. No test reads a real transcript.

import fs from "node:fs";
import path from "node:path";
import { readFindingLines, readStageLines, readTaskLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";

/** Every row of the metrics store of the project at `root`, as the journal lines the readers get: tasks, then stages, then findings. */
export function storeLines(root: string): JournalLine[] {
  const ctx = { root, clock: { epoch: () => 0 } };
  return [...readTaskLines(ctx).values(), ...[...readStageLines(ctx).values()].flat(), ...readFindingLines(ctx)];
}

/** 2026-11-27T14:00:00Z, seconds since the epoch: the start of every scenario. */
export const T0 = 1795788000;
export const iso = (offset: number): string => new Date((T0 + offset) * 1000).toISOString().replace(/\.000Z$/, "Z");
export const at = (offset: number): Record<string, string> => ({ JIG_NOW: String(T0 + offset) });

export interface Usage {
  readonly input?: number;
  readonly output?: number;
  readonly read?: number;
  /** `cache_creation.ephemeral_5m/1h`; absent means the old shape, with `cache_creation_input_tokens` only. */
  readonly write?: { readonly m5: number; readonly h1: number };
  readonly oldWrite?: number;
  readonly speed?: string;
}

/** One transcript line of an assistant message. */
export function assistant(id: string, model: string, offset: number, u: Usage): string {
  const usage: Record<string, unknown> = {
    input_tokens: u.input ?? 0,
    output_tokens: u.output ?? 0,
    cache_read_input_tokens: u.read ?? 0,
    cache_creation_input_tokens: u.write === undefined ? (u.oldWrite ?? 0) : u.write.m5 + u.write.h1,
  };
  if (u.write !== undefined) usage["cache_creation"] = { ephemeral_5m_input_tokens: u.write.m5, ephemeral_1h_input_tokens: u.write.h1 };
  if (u.speed !== undefined) usage["speed"] = u.speed;
  return JSON.stringify({ type: "assistant", timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: "sess-1", message: { id, model, role: "assistant", content: [], usage } });
}

/** A line of an assistant message whose content is the given tool_use blocks. */
export function toolUse(id: string, offset: number, blocks: ReadonlyArray<{ id: string; command?: string }>): string {
  const content = blocks.map((b) => ({ type: "tool_use", id: b.id, name: b.command === undefined ? "Agent" : "Bash", input: b.command === undefined ? { prompt: "x" } : { command: b.command } }));
  return JSON.stringify({ type: "assistant", timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: "sess-1", message: { id, model: "<synthetic>", role: "assistant", content } });
}

export interface Transcripts {
  /** CLAUDE_CONFIG_DIR. */
  readonly config: string;
  readonly main: string;
  readonly project: string;
}

/** An empty configuration directory with one project directory. */
export function configDir(root: string): Transcripts {
  const config = path.join(root, "claude-config");
  const project = path.join(config, "projects", "-some-project");
  fs.mkdirSync(project, { recursive: true });
  return { config, project, main: path.join(project, "sess-1.jsonl") };
}

export function writeMain(tr: Transcripts, lines: readonly string[], session = "sess-1"): string {
  const file = path.join(tr.project, `${session}.jsonl`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** A subagent of the session: its transcript and the meta file naming the tool_use that started it. */
export function writeSub(tr: Transcripts, agent: string, toolUseId: string, lines: readonly string[], session = "sess-1"): string {
  const dir = path.join(tr.project, session, "subagents");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `agent-${agent}.jsonl`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, `agent-${agent}.meta.json`), JSON.stringify({ toolUseId, agentType: "general-purpose" }));
  return file;
}

/** Sets the modification time of a file to an offset from T0. */
export function touch(file: string, offset: number): void {
  const d = new Date((T0 + offset) * 1000);
  fs.utimesSync(file, d, d);
}

/** A person's prompt in the main thread; `meta` makes it a line the runtime wrote on the person's behalf. */
export function prompt(offset: number, text: string, meta = false): string {
  return JSON.stringify({ type: "user", timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: "sess-1", ...(meta ? { isMeta: true } : {}), message: { role: "user", content: text } });
}

/** The line holding the result of a tool_use. */
export function toolResult(offset: number, toolUseId: string, isError = false): string {
  const block = { type: "tool_result", tool_use_id: toolUseId, content: "x", ...(isError ? { is_error: true } : {}) };
  return JSON.stringify({ type: "user", timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: "sess-1", message: { role: "user", content: [block] } });
}

/** A line of an assistant message holding one tool_use of any tool. */
export function toolCall(offset: number, toolUseId: string, name: string, input: Record<string, unknown>): string {
  const content = [{ type: "tool_use", id: toolUseId, name, input }];
  return JSON.stringify({ type: "assistant", timestamp: new Date((T0 + offset) * 1000).toISOString(), sessionId: "sess-1", message: { id: `msg-${toolUseId}`, model: "<synthetic>", role: "assistant", content } });
}
