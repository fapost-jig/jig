// What `jig metrics` says of the knowledge given by stage and of the subagents' start read again (core/metrics/report.ts,
// report-context.ts): known, unknown with its reason, never a zero or a part of a sum. Rows written by hand (layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { metricsData, metricsText, toJson } from "../src/core/metrics/report.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { iso } from "./metrics-helpers.ts";

const base = repoOnce("metrics-report-context", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

const tokens = (model = "claude-sonnet-5-6", extra: Record<string, unknown> = {}) => [{ model, speed: "standard", messages: 1, input: 0, output: 0, cache_read: 1_000_000, cache_write_5m: 0, cache_write_1h: 0, ...extra }];
const agent = (id: string, o: Record<string, unknown> = {}) => ({ agent: id, type: "general-purpose", model: "claude-sonnet-5-6", speed: "standard", start: 80_000, calls: 3, reread: 150_000, ...o });

let minute = 0;
const stage = (task: string, o: Record<string, unknown>) => {
  minute += 1;
  return { kind: "stage", fields: { task, stage: "implement", from: iso(minute * 60), to: iso(minute * 60 + 30), seconds: 30, tokens: tokens(), tokens_source: "claude-code: 2 transcripts", ...o } };
};
const given = (task: string, at: string, documents: Array<[string, number]>) => ({ kind: "context_given", fields: { task, stage: at, documents: documents.map(([path, bytes]) => ({ path, bytes })) } });
const closed = (task: string, created = "2026-11-27") => ({ kind: "task", fields: { task, class: "T1", status: "consolidated", created, tokens: tokens(), missing: {} } });

function store(t: TestCtx, lines: ReadonlyArray<{ kind: string; fields: Record<string, unknown> }>): string {
  const dir = base(t);
  assert.equal(recordLines({ root: dir, clock: { epoch: () => 1795788000 } }, lines), true);
  return dir;
}

async function report(dir: string, task?: string, since?: string) {
  const data = await metricsData(coreCtx(dir), { task, since });
  const json = JSON.parse(toJson(data)) as { tasks: Array<Record<string, unknown>>; summary: Record<string, Record<string, unknown>> };
  return { data, tasks: Object.fromEntries(json.tasks.map((x) => [x["task"] as string, x])), summary: json.summary };
}

const PICKUP = "unavailable: after a pickup, closed by the coordinator, whose tokens are not the task's";
const EXECUTOR = "unavailable: an executor's work was not read: implement ran in codex's own process";

test("start re-read counts each subagent once, prices it, and a pickup's stretch leaves no hole", async (t) => {
  const dir = store(t, [
    closed("T-1"),
    stage("T-1", { agents: [agent("a")] }),
    stage("T-1", { stage: "review", agents: [agent("a", { reread: 50_000 }), agent("b", { type: "jig-reviewer", start: 16_000, calls: 1, reread: 0 })] }),
    stage("T-1", { stage: "verify", tokens: null, tokens_source: PICKUP, agents: null }),
  ]);
  const { tasks, summary } = await report(dir);
  // 200k tokens at $0.10 a million; the task's 1M cache read is $0.10.
  assert.deepEqual(tasks["T-1"]?.["start_reread"], { agents: 2, tokens: 200_000, cost_usd: 0.02, cost_share: 0.2 });
  assert.deepEqual(summary["by_agent_type"], {
    "general-purpose": { agents: 1, start: { n: 1, mean: 80_000, median: 80_000, p90: 80_000 }, calls: 6, reread_tokens: 200_000, cost_usd: 0.02 },
    "jig-reviewer": { agents: 1, start: { n: 1, mean: 16_000, median: 16_000, p90: 16_000 }, calls: 1, reread_tokens: 0, cost_usd: 0 },
  });
});

test("an old row, a Codex stretch, an executor's one and one with no session are null with the reason, never zero or part of the sum", async (t) => {
  const known = (task: string) => stage(task, { agents: [agent(`a-${task}`)] });
  const dir = store(t, [
    closed("old"), known("old"), stage("old", {}),
    closed("codex"), known("codex"), stage("codex", { tokens: tokens("gpt-5", { runtime: "codex" }), tokens_source: "codex: 1 log", agents: null }),
    closed("executor"), known("executor"), stage("executor", { tokens: null, tokens_source: EXECUTOR, agents: null }),
    closed("nosession"), stage("nosession", { tokens: null, tokens_source: "unavailable: no Claude Code session id", agents: null }),
    closed("nothing"),
  ]);
  const { tasks, summary } = await report(dir);
  const why = (task: string) => {
    assert.equal(tasks[task]?.["start_reread"], null, task);
    return (tasks[task]?.["missing"] as Record<string, string>)["start_reread"];
  };
  assert.equal(why("old"), "not recorded");
  assert.equal(why("codex"), "activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex");
  assert.equal(why("executor"), EXECUTOR);
  assert.equal(why("nosession"), "unavailable: no Claude Code session id");
  assert.equal(why("nothing"), "no stage was captured");
  assert.deepEqual(summary["by_agent_type"], {});
  assert.equal(tasks["nothing"]?.["context_given"], null);
  assert.equal((tasks["nothing"]?.["missing"] as Record<string, string>)["context_given"], "no jig context resolve of a stage was recorded for the task");
});

test("a model with no price makes the cost null, not zero; 5.6 models have one", async (t) => {
  const dir = store(t, [closed("T-1"), stage("T-1", { agents: [agent("a", { model: "claude-mystery-9" }), agent("b", { model: "claude-opus-5-6" })] })]);
  const { tasks, summary } = await report(dir);
  assert.deepEqual(tasks["T-1"]?.["start_reread"], { agents: 2, tokens: 300_000, cost_usd: null, cost_share: null });
  const missing = tasks["T-1"]?.["missing"] as Record<string, string>;
  assert.equal(missing["start_reread.cost_usd"], "unknown model claude-mystery-9");
  assert.equal(missing["start_reread.cost_share"], "unknown model claude-mystery-9");
  assert.equal((summary["by_agent_type"]?.["general-purpose"] as Record<string, unknown>)["cost_usd"], null);
});

test("the summary by stage and the text lines, narrowed by --task and --since", async (t) => {
  const dir = store(t, [
    closed("T-1"), stage("T-1", { agents: [agent("a")] }),
    given("T-1", "implement", [["a.md", 1024], ["b.md", 2048]]), given("T-1", "implement", [["a.md", 1024], ["c.md", 1024]]), given("T-1", "review", [["a.md", 1024]]),
    closed("T-2", "2020-01-01"), given("T-2", "implement", [["a.md", 10_240]]),
  ]);
  const one = await report(dir, "T-1");
  assert.deepEqual(one.tasks["T-1"]?.["context_given"], [{ stage: "implement", documents: 3, bytes: 4096 }, { stage: "review", documents: 1, bytes: 1024 }]);
  const stat = (n: number, mean: number, median: number, p90: number) => ({ n, mean, median, p90 });
  assert.deepEqual(one.summary["by_context_stage"], {
    implement: { tasks: 1, documents: stat(1, 3, 3, 3), bytes: stat(1, 4096, 4096, 4096) },
    review: { tasks: 1, documents: stat(1, 1, 1, 1), bytes: stat(1, 1024, 1024, 1024) },
  });
  const text = metricsText(one.data).split("\n");
  const at = text.indexOf("context given at implement: 1 task(s), median 3 documents, 4 KB");
  assert.deepEqual(text.slice(at, at + 3), ["context given at implement: 1 task(s), median 3 documents, 4 KB", "context given at review: 1 task(s), median 1 documents, 1 KB", "agents general-purpose: 1 started, median start 80k tokens, start re-read 150k tokens, $0.01"]);
  assert.match(text[at + 3] ?? "", /^spend: /);
  assert.equal(((await report(dir)).summary["by_context_stage"]?.["implement"] as Record<string, unknown>)["tasks"], 2);
  // Both closed at the store's clock, 2026-11-27.
  assert.deepEqual((await report(dir, undefined, "2030-01-01")).summary["by_context_stage"], {});
});
