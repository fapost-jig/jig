// What `jig metrics` answers about the models within a stage from a store written by hand (core/metrics/report.ts;
// convention-test-layers, layer 2): the fields of a task and of its stages, their missing reasons, a row an older Jig wrote, the two
// summaries by model and the line a person reads. The core's `metricsData` and `metricsText` are called.

import assert from "node:assert/strict";
import { test } from "node:test";
import { metricsData, metricsText, toJson } from "../src/core/metrics/report.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { iso } from "./metrics-helpers.ts";

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const tokens = (model: string): Record<string, unknown> => ({ model, speed: "standard", messages: 1, input: 1e6, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });

const base = repoOnce("metrics-model-stage-store", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

const closed = (task: string, review_rounds: number): Record<string, unknown> => ({ v: 1, kind: "task", at: "2026-12-03T10:00:00Z", task, class: "T2", status: "consolidated", created: "2026-12-01", review_rounds, missing: {} });
/** `edits: undefined` is a line written before Jig counted them: the key is not there. */
const stage = (task: string, name: string, from: number, models: string[] | null, edits: unknown, source = "claude-code: 1 transcript"): Record<string, unknown> => ({
  v: 1, kind: "stage", at: iso(from + 60), task, stage: name, from: iso(from), to: iso(from + 60), seconds: 60,
  tokens: models === null ? null : models.map(tokens), tokens_source: source, ...(edits === undefined ? {} : { edits }),
});
const finding = (id: string, finder: string, round: number, severity: string, status = "open"): Record<string, unknown> => ({ v: 1, kind: "finding", at: "2026-12-03T10:00:00Z", task: "m-1", finding: id, severity, status, finder, round });
const calls = (model: string, n: number, repeated = 0): Record<string, unknown> => ({ [model]: { calls: n, repeated } });

const LINES = [
  closed("m-1", 1), closed("m-2", 1), closed("nt", 0), closed("old", 1),
  stage("m-1", "implement", 60, [SONNET, OPUS], { ...calls(SONNET, 3, 1), ...calls(OPUS, 1) }),
  stage("m-1", "review", 120, [OPUS], {}),
  stage("m-1", "implement", 180, [OPUS], calls(OPUS, 10)),
  stage("m-2", "implement", 60, [SONNET], calls(SONNET, 2)),
  stage("m-2", "review", 120, [OPUS], {}),
  stage("nt", "implement", 60, null, null, "unavailable: no session"),
  stage("old", "implement", 60, [SONNET], undefined),
  finding("F1", "review", 1, "P1"), finding("F2", "review", 1, "P2", "fixed"), finding("F3", "review", 1, "P3"), finding("F4", "verify", 1, "P1"),
  finding("F5", "review", 1, "P2", "dismissed"), finding("F6", "review", 2, "P0"),
];

const stat = (n: number, mean: number, median: number, p90: number): Record<string, number> => ({ n, mean, median, p90 });
const data = async (dir: string): Promise<{ tasks: Array<Record<string, any>>; summary: Record<string, any> }> => JSON.parse(toJson(await metricsData(coreCtx(dir), {}))) as never;

test("a task has its implement model and first-round findings, a stage its edits; what is not recorded is null with the reason", async (t) => {
  const dir = base(t);
  writeFile(dir, ".ai/runtime/extract.jsonl", `${LINES.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const got = await data(dir);
  const task = (id: string): Record<string, any> => got.tasks.find((x) => x["task"] === id) as Record<string, any>;
  const fields = (id: string): unknown[] => [task(id)["implement_model"], task(id)["first_review_findings"], task(id)["missing"]["implement_model"], task(id)["missing"]["first_review_findings"]];
  assert.deepEqual(fields("m-1"), [SONNET, 2, undefined, undefined]);
  assert.deepEqual(fields("m-2"), [SONNET, 0, undefined, undefined]);
  assert.deepEqual(fields("nt"), [null, null, "unavailable: no session", "the task had no review round"]);
  assert.deepEqual(fields("old"), [null, null, "an implement stretch was captured before Jig counted edits", "no ended review stretch was captured"]);
  const edits = (id: string): unknown[] => task(id)["stages_tokens"].map((s: Record<string, unknown>) => s["edits"]);
  assert.deepEqual(edits("m-1"), [{ ...calls(OPUS, 1), ...calls(SONNET, 3, 1) }, {}, calls(OPUS, 10)]);
  assert.deepEqual(edits("nt"), [null]);
  assert.deepEqual(edits("old"), [null]);

  assert.deepEqual(got.summary["by_implement_model"], { [SONNET]: { tasks: 2, first_review_findings: stat(2, 1, 0, 2), first_review_clean_share: 0.5 } });
  const usage = { tokens: stat(3, 1e6, 1e6, 1e6), cost_usd: stat(3, 2, 2, 2) };
  assert.deepEqual(got.summary["by_stage_model"]["implement"]?.[SONNET], { stages: 3, ...usage, edit_calls: 5, repeated_edits: 1, repeated_edit_share: 0.2, missing: {} });
  assert.deepEqual(got.summary["by_stage_model"]["implement"]?.[OPUS], { stages: 2, tokens: stat(2, 1e6, 1e6, 1e6), cost_usd: stat(2, 4, 4, 4), edit_calls: 11, repeated_edits: 0, repeated_edit_share: 0, missing: {} });
  assert.deepEqual(got.summary["by_stage_model"]["review"], { [OPUS]: { stages: 2, tokens: stat(2, 1e6, 1e6, 1e6), cost_usd: stat(2, 4, 4, 4), edit_calls: 0, repeated_edits: 0, repeated_edit_share: null, missing: {} } });

  const lines = (await metricsData(coreCtx(dir), {}).then(metricsText)).split("\n");
  const at = lines.indexOf(`implement on ${SONNET}: 2 task(s), first review P0-P2 median 0, without any 50%`);
  assert.ok(at > 0 && (lines[at + 1] as string).startsWith("spend:"), lines.join("\n"));
});

test("a clone with no task has both summaries empty and no line of them", async (t) => {
  const dir = base(t);
  const got = await data(dir);
  assert.deepEqual([got.summary["by_stage_model"], got.summary["by_implement_model"]], [{}, {}]);
  assert.ok(!(await metricsData(coreCtx(dir), {}).then(metricsText)).includes("implement on"));
});
