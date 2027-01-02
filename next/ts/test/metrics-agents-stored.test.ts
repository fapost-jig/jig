// The agents of a stretch reach its stored row (core/metrics/activity.ts, capture.ts): a run's capture over invented
// transcripts, an agent that worked in two stages, one without a type, and an executor's stretch (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { windowFacts } from "../src/core/metrics/activity.ts";
import { metricsData, toJson } from "../src/core/metrics/report.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { assistant, configDir, storeLines, T0, toolUse, touch, writeMain, writeSub, iso } from "./metrics-helpers.ts";

const base = repoOnce("metrics-agents-stored", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

function project(t: TestCtx, local = ""): string {
  const dir = base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  if (local !== "") writeFile(dir, ".ai/config.local.yaml", local);
  return dir;
}

function transcripts(t: TestCtx): string {
  const tr = configDir(tmpDir(t));
  const main = writeMain(tr, [
    toolUse("l1", 1, [{ id: "toolu_stage", command: ".ai/scripts/jig task autopilot T-1 stage implement" }]),
    assistant("m1", "claude-sonnet-5-6", 10, { input: 50_000 }),
    toolUse("l2", 12, [{ id: "toolu_a" }, { id: "toolu_b" }]),
  ]);
  const a = writeSub(tr, "a", "toolu_a", [assistant("a1", "claude-sonnet-5-6", 20, { input: 1000 }), assistant("a2", "claude-sonnet-5-6", 150, { read: 1000 })]);
  const b = writeSub(tr, "b", "toolu_b", [assistant("b1", "claude-sonnet-5-6", 130, { input: 70 })]);
  fs.writeFileSync(path.join(path.dirname(b), "agent-b.meta.json"), JSON.stringify({ toolUseId: "toolu_b" }));
  for (const f of [main, a, b]) touch(f, 900);
  return tr.config;
}

async function autopilot(dir: string, offset: number, config: string, ...args: string[]): Promise<void> {
  const ctx = { ...coreCtx(dir, { env: { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: config } }), clock: fixedClock(T0 + offset) };
  assert.equal(await taskAutopilot(() => Promise.resolve(ctx), ["T-1", ...args], { out: () => {}, err: () => {} }), 0);
}

async function run(dir: string, config: string): Promise<void> {
  await autopilot(dir, 0, config, "start");
  await autopilot(dir, 5, config, "stage", "implement");
  await autopilot(dir, 100, config, "stage", "verify");
  await autopilot(dir, 300, config, "end", "--reason", "done");
}

const row = (agent: string, type: string, start: number, reread: number) => ({ agent, type, model: "claude-sonnet-5-6", speed: "standard", start, calls: 1, reread });

test("a run's stretches keep their subagents; one that worked in two stages is one agent, its start from its own first request", async (t) => {
  const dir = project(t);
  await run(dir, transcripts(t));
  const stages = Object.fromEntries(storeLines(dir).filter((l) => l.kind === "stage").map((l) => [l["stage"], l["agents"]]));
  assert.deepEqual(stages["implement"], [row("a", "general-purpose", 1000, 0)]);
  assert.deepEqual(stages["verify"], [row("a", "general-purpose", 1000, 1000), row("b", "unknown", 70, 0)]);
  const data = JSON.parse(toJson(await metricsData(coreCtx(dir), { task: "T-1", since: undefined }))) as { tasks: Array<Record<string, unknown>> };
  const task = data.tasks[0] as Record<string, unknown>;
  // 1000 tokens of claude-sonnet-5-6 read from the cache at $0.10 a million.
  assert.deepEqual([(task["start_reread"] as Record<string, unknown>)["agents"], (task["start_reread"] as Record<string, unknown>)["tokens"], (task["start_reread"] as Record<string, unknown>)["cost_usd"]], [2, 1000, 0.0001]);
});

test("a stretch whose executor's work was not read keeps no agents, not the coordinator's", async (t) => {
  const dir = project(t, "executor.implement_runtime: codex\n");
  await run(dir, transcripts(t));
  const implement = storeLines(dir).find((l) => l.kind === "stage" && l["stage"] === "implement");
  assert.deepEqual([implement?.["tokens"], implement?.["agents"]], [null, null]);
});

test("what a fork copied from its parent is no token, call or subagent of the task's", (t) => {
  const tr = configDir(tmpDir(t));
  const launch = JSON.parse(assistant("m1", "claude-sonnet-5-6", 10, { input: 900_000 })) as { message: { content: unknown[] } };
  launch.message.content = [{ type: "tool_use", id: "toolu_f", name: "Agent", input: {} }];
  const copied = JSON.stringify(launch);
  const main = writeMain(tr, [copied]);
  // The fork runs the stage, so it is the task's, and the thread it was forked from is not.
  const f = writeSub(tr, "f", "toolu_f", [copied, toolUse("s", 100, [{ id: "toolu_s", command: "jig task autopilot T-1 stage implement" }]), assistant("f1", "claude-sonnet-5-6", 110, { input: 10 })]);
  for (const file of [main, f]) touch(file, 900);
  const ctx = { env: { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config } };
  const facts = (from: number, to: number) => windowFacts(ctx, { task: "T-1", from: iso(from), to: iso(to) }, to - from, "autopilot");
  const whole = facts(0, 200);
  assert.deepEqual([whole.got.tokens?.map((r) => [r.input, r.messages]), whole.fields["tool_calls"]], [[[10, 1]], { Bash: 1 }]);
  assert.equal(facts(0, 50).fields["subagents"], 0, "the copy's old times make no subagent of a stretch before the fork");
});
