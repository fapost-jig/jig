// What `jig metrics` says of the models within a stage (core/metrics/report.ts; convention-test-layers, layer 1): the model of a
// task's implement stage, the findings of its first review round, and the two summaries by model, on rows written in the test.

import assert from "node:assert/strict";
import { test } from "node:test";
import { byImplementModel, byStageModel, firstReviewFindings, implementModel } from "../src/core/metrics/report.ts";

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";

type Edits = Record<string, { calls: number; repeated: number }>;
const edits = (model: string, calls: number, repeated = 0): Edits => ({ [model]: { calls, repeated } });
const row = (stage: string, minute: number, e: Edits | null | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  stage,
  from: `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`,
  ...(e === undefined ? {} : { edits: e }),
  tokens_source: "claude-code: 1 transcript",
  ...extra,
});

test("the model of implement is the one with the most edits of the implement stretches before the first review", () => {
  assert.deepEqual(implementModel([row("implement", 1, edits(SONNET, 3)), row("implement", 2, edits(OPUS, 2))]), { value: SONNET, why: null }, "summed over the stretches");
  assert.deepEqual(implementModel([row("implement", 1, edits(SONNET, 3)), row("review", 2, {}), row("implement", 3, edits(OPUS, 10))]), { value: SONNET, why: null }, "the repair after the review does not count");
  assert.deepEqual(implementModel([row("analyze", 1, edits(OPUS, 9)), row("implement", 2, edits(SONNET, 1))]), { value: SONNET, why: null }, "another stage does not count");
  assert.deepEqual(implementModel([row("implement", 3, edits(OPUS, 1)), row("architecture-review", 2, {}), row("implement", 1, edits(SONNET, 1))]), { value: SONNET, why: null }, "any review stage, and by time not by order");
});

test("the model of implement is null, with its reason, when it is not known: no stretch, a stretch without edits, no edit, a tie", () => {
  const why = (lines: Array<Record<string, unknown>>): unknown[] => [implementModel(lines).value, implementModel(lines).why];
  assert.deepEqual(why([row("verify", 1, edits(SONNET, 1))]), [null, "no implement stretch was captured"]);
  assert.deepEqual(why([row("review", 1, {}), row("implement", 2, edits(SONNET, 1))]), [null, "no implement stretch was captured before the first review"]);
  assert.deepEqual(why([row("implement", 1, edits(SONNET, 5)), row("implement", 2, undefined)]), [null, "an implement stretch was captured before Jig counted edits"], "never a partial sum");
  assert.deepEqual(why([row("implement", 1, null, { tokens_source: "unavailable: no session" })]), [null, "unavailable: no session"]);
  assert.deepEqual(why([row("implement", 1, {})]), [null, "no edit was made in implement"]);
  assert.deepEqual(why([row("implement", 1, edits(SONNET, 2)), row("implement", 2, edits(OPUS, 2))]), [null, "the edits of implement are split evenly between models"]);
});

const finding = (finder: string | null, round: number | null, severity: string, status = "open"): Record<string, unknown> => ({ finder, round, severity, status });
const REVIEWED = [row("implement", 1, {}), row("review", 2, {})];
const first = (items: Array<Record<string, unknown>>, rounds: unknown = 1, lines: Array<Record<string, unknown>> = REVIEWED): unknown[] => {
  const got = firstReviewFindings(rounds, lines, items);
  return [got.value, got.why];
};

test("the first-round findings are the review's P0 to P2 of round 1 that were not dismissed", () => {
  assert.deepEqual(
    first([finding("review", 1, "P0"), finding("review", 1, "P1", "fixed"), finding("review", 1, "P2", "closed"), finding("review", 1, "P3"), finding("review", 1, "P2", "dismissed"), finding("review", 2, "P1"), finding("verify", 1, "P1"), finding("ci", null, "P0")], 2),
    [3, null],
  );
  assert.deepEqual(first([]), [0, null], "a clean round is a measured zero");
  // A finding that could not count anyway is not a reason: a P3, a dismissed one, another finder, a later round.
  assert.deepEqual(first([finding(null, null, "P3"), finding(null, null, "P1", "dismissed"), finding("review", 2, "P1"), finding("verify", null, "P1"), finding(null, 2, "P1")]), [0, null]);
});

test("the first-round findings are null, with the reason, in the order rounds unknown, no round, no review captured, an unknown finding", () => {
  const unknown = [finding(null, null, "P1")];
  assert.deepEqual(first(unknown, null, []), [null, "the task's review rounds are not known"]);
  assert.deepEqual(first(unknown, 0, []), [null, "the task had no review round"]);
  assert.deepEqual(first(unknown, 1, [row("implement", 1, {})]), [null, "no ended review stretch was captured"]);
  const why = "a finding's finder or review round is not known";
  assert.deepEqual(first([finding("review", null, "P1")]), [null, why]);
  assert.deepEqual(first([finding(null, 1, "P2")]), [null, why]);
  assert.deepEqual(first([finding("review", 1, "P1"), finding(null, null, "P0")]), [null, why]);
});

const tokens = (model: string, input: number, speed = "standard"): Record<string, unknown> => ({ model, speed, messages: 1, input, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });
const stage = (name: string, t: Array<Record<string, unknown>> | null, e: Edits | null): { stage: string; tokens: never; edits: Edits | null } => ({ stage: name, tokens: t as never, edits: e });
const none = { n: 0, mean: null, median: null, p90: null };
const stat = (n: number, mean: number, median: number, p90: number): Record<string, number> => ({ n, mean, median, p90 });

test("by stage and model: tokens and cost of each model in each stage, its edits and the share of repeated ones", () => {
  const got = byStageModel([
    stage("implement", [tokens(SONNET, 1e6), tokens(OPUS, 2e6)], { [SONNET]: { calls: 3, repeated: 1 } }),
    stage("implement", [tokens(SONNET, 3e6)], { [SONNET]: { calls: 4, repeated: 1 } }),
    stage("implement", null, { [OPUS]: { calls: 1, repeated: 0 } }),
    stage("review", [tokens(OPUS, 1e6)], null),
    stage("verify", [tokens(SONNET, 1e6)], {}),
    stage("plan", null, null),
  ]);
  assert.deepEqual(Object.keys(got), ["implement", "review", "verify"], "stages in byte order, rows with neither tokens nor edits add nothing");
  assert.deepEqual(got["implement"], {
    [OPUS]: { stages: 2, tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 8, 8, 8), edit_calls: 1, repeated_edits: 0, repeated_edit_share: 0, missing: {} },
    [SONNET]: { stages: 2, tokens: stat(2, 2e6, 1e6, 3e6), cost_usd: stat(2, 4, 2, 6), edit_calls: 7, repeated_edits: 2, repeated_edit_share: 0.285714, missing: {} },
  });
  assert.deepEqual(Object.keys(got["implement"] as object), [OPUS, SONNET]);
  assert.deepEqual((got["review"] as Record<string, unknown>)[OPUS], { stages: 1, tokens: stat(1, 1e6, 1e6, 1e6), cost_usd: stat(1, 4, 4, 4), edit_calls: null, repeated_edits: null, repeated_edit_share: null, missing: { edit_calls: "no stretch of it recorded edits", repeated_edits: "no stretch of it recorded edits" } }, "no row recorded edits");
  assert.deepEqual((got["verify"] as Record<string, unknown>)[SONNET], { stages: 1, tokens: stat(1, 1e6, 1e6, 1e6), cost_usd: stat(1, 2, 2, 2), edit_calls: 0, repeated_edits: 0, repeated_edit_share: null, missing: {} }, "edits recorded and none made");
  assert.deepEqual((byStageModel([stage("implement", null, { [OPUS]: { calls: 1, repeated: 0 } })])["implement"] as Record<string, unknown>)[OPUS], { stages: 1, tokens: none, cost_usd: none, edit_calls: 1, repeated_edits: 0, repeated_edit_share: 0, missing: {} }, "no tokens to total");
});

test("by the model of implement: the tasks with both figures, their first-round findings and the share of clean ones", () => {
  const got = byImplementModel([
    { model: SONNET, findings: 0 },
    { model: SONNET, findings: 3 },
    { model: SONNET, findings: 2 },
    { model: OPUS, findings: 0 },
    { model: null, findings: 4 },
    { model: OPUS, findings: null },
  ]);
  assert.deepEqual(Object.keys(got), [OPUS, SONNET]);
  assert.deepEqual(got[SONNET], { tasks: 3, first_review_findings: stat(3, 1.666667, 2, 3), first_review_clean_share: 0.333333 });
  assert.deepEqual(got[OPUS], { tasks: 1, first_review_findings: stat(1, 0, 0, 0), first_review_clean_share: 1 });
  assert.deepEqual(byImplementModel([{ model: null, findings: null }]), {});
});

// A Codex row of a stage (runtime "codex", read from Codex's session logs) has its tokens but no edits: Jig reads edits from Claude
// Code's transcripts only. Its model is never shown a measured zero, and its stretch never reads as one captured before edits were counted.
const GPT = "gpt-6.1-sol";
const codex = (model: string, input: number): Record<string, unknown> => ({ ...tokens(model, input), runtime: "codex", effort: "high" });
const CODEX_WHY = "edits are read from Claude Code's transcripts only, and this model's tokens came from Codex's session logs";

test("Codex: a model whose tokens came from Codex has no edit figures, with the reason, and an implement stretch in Codex gives no model of implement", () => {
  const got = byStageModel([stage("implement", [tokens(SONNET, 1e6), codex(GPT, 2e6)], { [SONNET]: { calls: 3, repeated: 1 } }), stage("implement", [codex(GPT, 1e6)], {})]);
  const implement = got["implement"] as Record<string, Record<string, unknown>>;
  assert.deepEqual(
    [implement[GPT]?.["edit_calls"], implement[GPT]?.["repeated_edits"], implement[GPT]?.["repeated_edit_share"], implement[GPT]?.["missing"]],
    [null, null, null, { edit_calls: CODEX_WHY, repeated_edits: CODEX_WHY }],
    "never a measured 0",
  );
  assert.deepEqual([implement[SONNET]?.["edit_calls"], implement[SONNET]?.["repeated_edits"], implement[SONNET]?.["missing"]], [3, 1, {}], "the Claude model beside it keeps its edits");
  assert.deepEqual(implement[GPT]?.["stages"], 2);
  const why = "an implement stretch ran in Codex, whose edits Jig does not count";
  const codexRow = (e: Edits | null, source: string, minute = 1): Record<string, unknown> => row("implement", minute, e, { tokens: [codex(GPT, 1e6)], tokens_source: source });
  assert.deepEqual(implementModel([codexRow(null, "codex: 1 session log")]), { value: null, why }, "not the tokens' source, nor 'captured before Jig counted edits'");
  assert.deepEqual(implementModel([row("implement", 1, null, { tokens: [], tokens_source: "codex: 1 session log" })]), { value: null, why }, "a Codex stretch with no request has no token row to tell it by");
  assert.deepEqual(implementModel([row("implement", 1, edits(SONNET, 3), { tokens: [tokens(SONNET, 1e6), codex(GPT, 1e6)] })]), { value: null, why }, "never a model from the Claude part alone");
  assert.deepEqual(implementModel([row("implement", 1, edits(SONNET, 3), { tokens: [tokens(SONNET, 1e6)] }), row("review", 2, {}), codexRow({}, "codex: 1 session log", 3)]).value, SONNET, "a Codex repair after the review does not count");
});
