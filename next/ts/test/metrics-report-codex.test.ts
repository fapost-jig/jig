// What `jig metrics` answers of stages that ran in Codex (core/metrics/report.ts; convention-test-layers, layer 2): a task whose
// every stretch was Codex's, and a task with a Codex stretch and a stretch of both runtimes. Each task's object is compared whole, and
// the summaries by model, stage and stage model. The rows are written by hand, as the capture writes them: a Codex stretch holds the
// activity fields as null, since activity is read from Claude Code's transcripts only.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { isoWeek, metricsData, toJson } from "../src/core/metrics/report.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";
import { T0, iso } from "./metrics-helpers.ts";

const row = (model: string, input: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ model, speed: "standard", messages: 0, input, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...extra });
const GPT = row("gpt-6.1-sol", 1000, { runtime: "codex", effort: "high" });
const SONNET = { ...row("claude-sonnet-5-5", 1_000_000), messages: 1 };

const NO_ACTIVITY = { agents: null, session: null, subagents: null, tool_calls: null, tool_errors: null, edits: null, agent_seconds: null, person_seconds: null, ci_seconds: null, split_source: null, effort: null, effort_source: null };
const CLAUDE_ACTIVITY = { agents: [], session: "sess-1", subagents: 1, tool_calls: { Read: 2 }, tool_errors: 0, edits: {}, agent_seconds: 60, person_seconds: 0, ci_seconds: 0, split_source: "split", effort: "high", effort_source: "env" };
const CODEX_SOURCE = "codex: 1 session log";
const BOTH_SOURCE = "claude-code: 1 transcript; codex: 1 session log";

const stretch = (task: string, stage: string, from: number, tokens: unknown, source: string, activity: Record<string, unknown>, extra: Record<string, unknown> = {}): { kind: string; fields: Record<string, unknown> } => ({
  kind: "stage",
  fields: { task, stage, from: iso(from), to: iso(from + 60), seconds: 60, tokens, tokens_source: source, ...activity, source: "autopilot journal", ...extra },
});
const out = (l: { fields: Record<string, unknown> }): Record<string, unknown> => {
  const f = l.fields;
  return { stage: f["stage"], from: f["from"], to: f["to"], seconds: f["seconds"], tokens: f["tokens"], tokens_source: f["tokens_source"], source: f["source"], ...Object.fromEntries(Object.keys(NO_ACTIVITY).map((k) => [k, f[k]])) };
};

const CODEX_ONLY = [stretch("T-codex", "start", 0, [], CODEX_SOURCE, NO_ACTIVITY, { context_start: 9000, context_start_source: "codex" }), stretch("T-codex", "implement", 60, [GPT], CODEX_SOURCE, NO_ACTIVITY)];
const MIXED = [stretch("T-mixed", "implement", 0, [GPT], CODEX_SOURCE, NO_ACTIVITY), stretch("T-mixed", "review", 60, [SONNET, GPT], BOTH_SOURCE, CLAUDE_ACTIVITY)];

test("jig metrics: a task that ran in Codex, and one that ran in both runtimes", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "start");
  const journal = (id: string, ...lines: Array<[number, string, string]>): void => {
    writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T1\nstatus: active\ncreated_at: 2026-11-27\n`);
    writeFile(dir, `.ai/workspace/tasks/${id}/autopilot`, lines.map(([at, event, text]) => `${iso(at)}\t${event}\t${text}\n`).join(""));
  };
  journal("T-codex", [0, "start", "attended"], [60, "stage", "implement"], [120, "end", "done"]);
  journal("T-mixed", [0, "start", "attended"], [0, "stage", "implement"], [60, "stage", "review"], [120, "end", "done"]);
  recordLines({ root: dir, clock: fixedClock(T0 + 200) }, [...CODEX_ONLY, ...MIXED]);

  const data = JSON.parse(toJson(await metricsData(coreCtx(dir), {}))) as { tasks: Array<Record<string, unknown>>; summary: Record<string, unknown> };
  const [codex, mixed] = data.tasks;
  const WHY = "activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex";
  const NO_PR = "no pull request is recorded for the task";
  const IMPLEMENT_CODEX = "an implement stretch ran in Codex, whose edits Jig does not count";
  const NO_EDITS_CODEX = "edits are read from Claude Code's transcripts only, and this model's tokens came from Codex's session logs";
  const both = (v: unknown): Record<string, unknown> => ({ seconds: { total: 120, waiting_person: 0, waiting_ci: null, waiting_ci_source: WHY }, ...(v as Record<string, unknown>) });
  const MISSING = {
    "autopilot.runner": "the run's start named no runner (not a run of a set)", change: "the task has no branch and fork point", pr_url: NO_PR, gate: "not a T3 or T4 task with a design",
    external_review: NO_PR, ci: NO_PR, pull_request: NO_PR, cost_usd: "unknown model gpt-6.1-sol", verify: "no jig verify run was recorded for the task",
    subagents: WHY, tool_calls: WHY, after_pr: "no jig task ship was recorded for the task", implement_model: IMPLEMENT_CODEX,
    context_given: "no jig context resolve of a stage was recorded for the task", start_reread: WHY,
  };
  const common = {
    live: true, class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "active", created: "2026-11-27", closed: null, week: isoWeek("2026-11-27"),
    autopilot: { mode: "attended", started: iso(0), ended: iso(120), end_reason: "done", stops: [], repairs: 0, resumes: 0, decides: 0, approves: 0, runner: null, pickups: 0 },
    stages_source: "autopilot journal", external_review: null, ci: null, pull_request: null,
    findings: { by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 0, dismissed: 0 }, by_finder: { review: 0, verify: 0, ci: 0, "pull-request": 0, "after-merge": 0, unknown: 0 }, items: [] },
    implement_model: null, gate: null, change: null, pr_url: null, subagents: null, tool_calls: null, refusals: {}, verify: null, cost_usd: null, cost_note: null,
    ships: { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] }, after_pr: null,
    context_given: null, start_reread: null,
  };
  const stageRow = (stage: string, from: number): Record<string, unknown> => ({ stage, from: iso(from), to: iso(from + 60), seconds: 60 });

  assert.deepEqual(codex, both({
    ...common, task: "T-codex", review_rounds: 0, first_review_findings: null, sessions: null, context_start: 9000,
    stages: [stageRow("start", 0), stageRow("implement", 60)],
    tokens: [GPT], tokens_total: 1000, stages_tokens: CODEX_ONLY.map(out),
    missing: { ...MISSING, sessions: WHY, first_review_findings: "the task had no review round" },
  }));
  assert.deepEqual(mixed, both({
    ...common, task: "T-mixed", review_rounds: 1, first_review_findings: 0, sessions: ["sess-1"], context_start: null,
    stages: [stageRow("implement", 0), stageRow("review", 60)],
    tokens: [SONNET, { ...GPT, input: 2000 }], tokens_total: 1002000, stages_tokens: MIXED.map(out),
    missing: { ...MISSING, context_start: "no start stretch was captured" },
  }));

  const stat = (n: number, mean: number, median = mean, p90 = mean): Record<string, number> => ({ n, mean, median, p90 });
  const none = { n: 0, mean: null, median: null, p90: null };
  assert.deepEqual(data.summary["by_model"], {
    "claude-sonnet-5-5": { tasks: 1, tokens: stat(1, 1_000_000), cost_usd: stat(1, 2) },
    "gpt-6.1-sol": { tasks: 2, tokens: stat(2, 1500, 1000, 2000), cost_usd: none },
  });
  const noTime = { agent_seconds: none, person_seconds: none, ci_seconds: none };
  assert.deepEqual(data.summary["by_stage"], {
    implement: { stages: 2, seconds: stat(2, 60), tokens: stat(2, 1000), cost_usd: none, ...noTime },
    review: { stages: 1, seconds: stat(1, 60), tokens: stat(1, 1_001_000), cost_usd: none, agent_seconds: stat(1, 60), person_seconds: stat(1, 0), ci_seconds: stat(1, 0) },
    start: { stages: 1, seconds: stat(1, 60), tokens: stat(1, 0), cost_usd: stat(1, 0), ...noTime },
  });
  const noEdits = { cost_usd: none, edit_calls: null, repeated_edits: null, repeated_edit_share: null, missing: { edit_calls: NO_EDITS_CODEX, repeated_edits: NO_EDITS_CODEX } };
  assert.deepEqual(data.summary["by_stage_model"], {
    implement: { "gpt-6.1-sol": { stages: 2, tokens: stat(2, 1000), ...noEdits } },
    review: {
      "claude-sonnet-5-5": { stages: 1, tokens: stat(1, 1_000_000), cost_usd: stat(1, 2), edit_calls: 0, repeated_edits: 0, repeated_edit_share: null, missing: {} },
      "gpt-6.1-sol": { stages: 1, tokens: stat(1, 1000), ...noEdits },
    },
  });
});
