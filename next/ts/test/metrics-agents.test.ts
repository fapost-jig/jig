// Each subagent of a stretch: its type, what it started with, its calls and the start it read again from the cache
// (core/metrics/agents.ts), on invented transcripts (convention-test-layers, layer 1).

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentRows } from "../src/core/metrics/agents.ts";
import type { AgentFile } from "../src/core/metrics/agents.ts";
import { assistant, iso } from "./metrics-helpers.ts";

const text = (...lines: string[]): string => `${lines.join("\n")}\n`;
const sub = (agent: string, type: string, ...lines: string[]): AgentFile => ({ agent, type, text: text(...lines) });
const all = { from: iso(0), to: iso(1000) };

/** A start of 100: 10 input, 60 read, 30 written. */
const first = assistant("a1", "claude-sonnet-5-6", 10, { input: 10, read: 60, write: { m5: 30, h1: 0 } });

test("a subagent's start is its first request, its calls are all of them, and the start read again leaves the first one and cache misses out", () => {
  const rows = agentRows([], [sub("a", "jig-reviewer", first, assistant("a2", "claude-sonnet-5-6", 20, { read: 100 }), assistant("a3", "claude-sonnet-5-6", 30, { input: 100, read: 40 }), assistant("a4", "claude-sonnet-5-6", 40, { read: 5000 }))], all);
  // 100 (a2) + 40 (a3, a miss of the rest) + 100 (a4, no more than the start); a1 read 60 and is no re-read.
  assert.deepEqual(rows, [{ agent: "a", type: "jig-reviewer", model: "claude-sonnet-5-6", speed: "standard", start: 100, calls: 4, reread: 240 }]);
});

test("a stretch after the agent began takes the start from the agent's first request, and counts every call in it", () => {
  const rows = agentRows([], [sub("a", "general-purpose", first, assistant("a2", "claude-sonnet-5-6", 500, { read: 300 }), assistant("a3", "claude-sonnet-5-6", 600, { read: 20 }))], { from: iso(400), to: iso(1000) });
  assert.deepEqual(rows.map((r) => [r.start, r.calls, r.reread]), [[100, 2, 120]]);
  assert.deepEqual(agentRows([], [sub("a", "general-purpose", first)], { from: iso(400), to: iso(1000) }), [], "no request in the stretch, no row");
});

test("one message on several lines, or copied from the main thread or another file, is counted once and is nobody else's start", () => {
  const copied = assistant("m1", "claude-sonnet-5-6", 5, { input: 900_000 });
  const a = sub("a", "general-purpose", first, first, assistant("a2", "claude-sonnet-5-6", 20, { read: 100 }), assistant("a2", "claude-sonnet-5-6", 20, { read: 100 }));
  // A later file that begins with a copy of the main thread and of agent a.
  const b = sub("b", "fork", copied, first, assistant("b1", "claude-sonnet-5-6", 50, { input: 7 }));
  const rows = agentRows([text(copied)], [b, a], all);
  assert.deepEqual(rows.map((r) => [r.agent, r.start, r.calls, r.reread]), [["a", 100, 2, 100], ["b", 7, 1, 0]]);
});

test("the main thread is no agent, and an agent has a row for each model it asked", () => {
  const rows = agentRows([text(assistant("m1", "claude-opus-5-6", 5, { input: 5 }))], [sub("a", "unknown", first, assistant("a2", "claude-opus-5-6", 20, { read: 10 }))], all);
  assert.deepEqual(rows.map((r) => [r.agent, r.model, r.start, r.calls, r.reread]), [["a", "claude-opus-5-6", 100, 1, 10], ["a", "claude-sonnet-5-6", 100, 1, 0]]);
});

/** The parent's message that starts a fork: a request of the parent's that the fork's transcript begins with a copy of. */
function launching(id: string, offset: number, toolUseId: string, input: number): string {
  const line = JSON.parse(assistant(id, "claude-sonnet-5-6", offset, { input })) as { message: { content: unknown[] } };
  line.message.content = [{ type: "tool_use", id: toolUseId, name: "Agent", input: {} }];
  return JSON.stringify(line);
}

const req = (id: string, offset: number, input: number): string => assistant(id, "claude-sonnet-5-6", offset, { input });
const fork = (agent: string, launch: string, ...lines: string[]): AgentFile => ({ ...sub(agent, "fork", ...lines), launch });
const figures = (rows: ReturnType<typeof agentRows>): unknown[] => rows.map((r) => [r.agent, r.start, r.calls]);

test("a fork that ends before its parent takes none of the parent's messages, and starts with its own first request", () => {
  const head = [req("p1", 10, 100), launching("p2", 20, "toolu_f", 200)];
  const parent = sub("parent", "general-purpose", ...head, req("p3", 500, 300));
  const child = fork("child", "toolu_f", ...head, req("f1", 30, 7000), req("f2", 40, 8000));
  assert.deepEqual(figures(agentRows([], [child, parent], all)), [["child", 7000, 2], ["parent", 100, 3]]);
});

test("the launching message a fork copies from a main thread that is not the task's is not the fork's call", () => {
  const child = fork("child", "toolu_f", launching("m1", 10, "toolu_f", 900_000), req("f1", 20, 50));
  assert.deepEqual(figures(agentRows([], [child], all)), [["child", 50, 1]]);
});

test("a fork of a fork starts after its own launching message, and leaves the first fork its calls", () => {
  const first = [req("p1", 10, 100), launching("p2", 20, "toolu_1", 200)];
  const second = [...first, req("f1", 30, 7000), launching("f2", 40, "toolu_2", 7100)];
  const parent = sub("p", "general-purpose", ...first, req("p3", 900, 300));
  const rows = agentRows([], [fork("f2", "toolu_2", ...second, req("g1", 50, 9000)), fork("f1", "toolu_1", ...second, req("f3", 600, 7200)), parent], all);
  assert.deepEqual(figures(rows), [["f1", 7000, 3], ["f2", 9000, 1], ["p", 100, 3]]);
});
