// The stretches another runtime's own process worked in (core/metrics/executor.ts; convention-test-layers, layers 1 and 2): which
// executor a stretch had, what a stretch whose executor was not read becomes, and the setting read the same way as `jig task route`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sumStageTokens } from "../src/core/metrics/derive.ts";
import { EXECUTOR_SOURCE_PREFIX, executorGap, repairedSince, stretchExecutors } from "../src/core/metrics/executor.ts";
import type { TokenResult } from "../src/core/metrics/transcripts.ts";
import { PICKUP_SOURCE_PREFIX } from "../src/core/metrics/transcripts.ts";
import { taskRoute } from "../src/core/task/route.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const codexImplement = { runtime: "codex", key: "executor.implement_runtime", what: "implement" };
const counted: TokenResult = { tokens: [], source: "claude-code: 1 transcript" };

test("a stretch whose executor's logs did not show the task becomes unknown, with the reason; otherwise it stands", () => {
  const gap = executorGap(counted, [codexImplement], new Set(["claude"]));
  assert.equal(gap.tokens, null);
  assert.ok(gap.source.startsWith(EXECUTOR_SOURCE_PREFIX), gap.source);
  assert.match(gap.source, /codex.*executor\.implement_runtime/);
  assert.equal(executorGap(counted, [codexImplement], new Set(["claude", "codex"])), counted, "the executor's own logs found the task");
  assert.equal(executorGap(counted, [], new Set()), counted, "no executor");
});

test("a stretch with no tokens keeps its own reason, a pickup's included", () => {
  const pickup: TokenResult = { tokens: null, source: `${PICKUP_SOURCE_PREFIX}, whose tokens are not the task's` };
  assert.equal(executorGap(pickup, [codexImplement], new Set()), pickup);
});

test("the task's sum names the executor's reason", () => {
  const source = executorGap(counted, [codexImplement], new Set(["claude"])).source;
  const got = sumStageTokens([{ kind: "stage", tokens: [], tokens_source: "claude-code: 1 transcript" }, { kind: "stage", tokens: null, tokens_source: source }] as never);
  assert.deepEqual(got, { tokens: null, why: source });
});

test("a repair since the stage was entered counts, across a stop and a resume, until the next stage", () => {
  const run = ["start", "stage", "repair", "stop", "resume", "stage", "end"].map((event, i) => ({ at: `2026-11-27T14:0${i}:00Z`, event, text: "" }));
  assert.equal(repairedSince(run, 3), true, "the stretch the repair is in");
  assert.equal(repairedSince(run, 5), true, "after the resume");
  assert.equal(repairedSince(run, 6), false, "after the next stage");
  assert.equal(repairedSince(run, 2 - 1), false, "before it");
});

const base = repoOnce("executor", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  commitAll(dir, "init");
  return dir;
});

test("the executors of a stretch are the task's frozen setting, else the clone's, as jig task route reads them", async (t) => {
  const dir = base(t);
  writeFile(dir, ".ai/config.local.yaml", "executor.implement_runtime: codex\nexecutor.review_runtime: codex\n");
  writeFile(
    dir,
    ".ai/workspace/tasks/T-1/state",
    "task_id: T-1\nclass: T2\nstatus: in-progress\nbranch: main\nexecutor_implement_runtime: claude\nexecutor_implement_runtime_source: task\nexecutor_review_runtime: \nexecutor_review_runtime_source: task\n",
  );
  const ctx = coreCtx(dir);
  assert.deepEqual(
    stretchExecutors(ctx, "T-1", "implement", false).map((e) => [e.runtime, e.key]),
    [["claude", "executor.implement_runtime"]],
  );
  assert.deepEqual(
    stretchExecutors(ctx, "T-1", "review", true).map((e) => [e.runtime, e.what]),
    [["codex", "review"], ["claude", "a repair"]],
  );
  assert.deepEqual(stretchExecutors(ctx, "T-1", "implement", true).length, 1, "named once");
  assert.deepEqual(stretchExecutors(ctx, "T-1", "analyze", false), []);
  const route = await taskRoute(ctx, ["T-1"], () => {});
  assert.match(route, /executor: implement -> claude /);
  assert.match(route, /executor: review -> codex /);
});
