// What `jig metrics` answers of a live task's pull request from the files housekeeping keeps in its workspace (core/metrics/derive.ts
// over `external-review` and `ci-runs`; convention-test-layers, layer 2): the external review, the CI and the pull request's times, and
// why each is null. The files are written by hand and the forge is never asked; who writes them is hk-external-review.test.ts and
// hk-ci-runs.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { WS, landed, metricsOf, missingOf } from "./hk-capture-kit.ts";
import { writeFile } from "./kit.ts";
import { iso } from "./metrics-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const get = async (dir: string): Promise<Record<string, unknown>> => (await metricsOf(dir)).task;

test("a task's external review is read from the file housekeeping kept: not there yet, a value, or why the forge gave none", async (t: TestContext) => {
  const dir = landed(t);
  const why = async (): Promise<unknown> => missingOf(await get(dir))["external_review"];

  const none = await get(dir);
  assert.equal(none["external_review"], null);
  assert.equal(missingOf(none)["external_review"], "read from the forge when housekeeping files the closed task");

  const value = { forge: "github", reviews: 0, by_kind: { human: 0, bot: 0 }, reviewers: [], comments: 0, changes_requested: 0, approvals: 0, rounds: 0, first_review_seconds: null };
  writeFile(dir, `${WS}/external-review`, `${JSON.stringify(value)}\n`);
  const read = await get(dir);
  assert.deepEqual(read["external_review"], value);
  assert.equal(missingOf(read)["external_review"], undefined);
  assert.equal(missingOf(read)["external_review.first_review_seconds"], "nobody but the author reviewed the pull request");

  writeFile(dir, `${WS}/external-review`, `${JSON.stringify({ unavailable: "the forge did not answer: HTTP 502" })}\n`);
  const refused = await get(dir);
  assert.equal(refused["external_review"], null);
  assert.equal(missingOf(refused)["external_review"], "the forge did not answer: HTTP 502");

  writeFile(dir, `${WS}/external-review`, "{ not json");
  assert.equal(await why(), "read from the forge when housekeeping files the closed task", "a file that cannot be read is no file");
});

test("a task's CI and pull request times are read from the ci-runs file, counted from the first start; the wait for CI is not taken from it", async (t: TestContext) => {
  const dir = landed(t);
  // A captured stretch that has no wait for CI: the task's wait is then "not recorded", whatever the forge's file says.
  writeFile(dir, ".ai/runtime/extract.jsonl", `${JSON.stringify({ v: 1, kind: "stage", at: iso(160), task: "landed", stage: "review", from: iso(100), to: iso(160), seconds: 60, tokens: null, tokens_source: "claude-code: 1 transcript" })}\n`);
  // Two runs: the pull request was opened in the first, and the last run is [1000, 1600].
  writeFile(dir, `${WS}/autopilot`, [tab(iso(0), "start", "attended"), tab(iso(600), "end", "stopped"), tab(iso(1000), "start", "attended"), tab(iso(1600), "end", "done")].join(""));
  const READ = "read from the forge when housekeeping files the closed task";

  const none = await get(dir);
  assert.deepEqual([none["ci"], none["pull_request"], missingOf(none)["ci"], missingOf(none)["pull_request"]], [null, null, READ, READ]);

  const ci = { forge: "github", runs: 2, reruns: 0, red_runs: 0, red_jobs: 0, red_job_names: [], run_seconds: 500, runner_wait_seconds: 10, wall_seconds: 600 };
  const pull = { forge: "github", opened: iso(500), merged: null };
  // CI ran [900, 1200] and [1500, 2000], inside the last run in part: seconds.waiting_ci is the transcripts' measure, not this one.
  writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci, windows: [[iso(900), iso(1200)], [iso(1500), iso(2000)]] })}\n`);
  const got = await get(dir);
  assert.deepEqual(got["ci"], ci);
  assert.deepEqual(got["pull_request"], { ...pull, seconds_to_open: 500, seconds_to_merge: null });
  assert.deepEqual(got["seconds"], { total: 600, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.equal(missingOf(got)["ci"], undefined);
  assert.equal(missingOf(got)["pull_request"], undefined);
  assert.equal(missingOf(got)["pull_request.merged"], "the pull request was not merged");
  assert.equal(missingOf(got)["pull_request.seconds_to_merge"], "the pull request was not merged");
  assert.equal(missingOf(got)["pull_request.seconds_to_open"], undefined);

  // Merged at 4000: counted from the first start too. Opened before it: no number, and the reason.
  writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ pull_request: { ...pull, opened: iso(-50), merged: iso(4000) }, ci, windows: [] })}\n`);
  const merged = await get(dir);
  assert.deepEqual(merged["pull_request"], { forge: "github", opened: iso(-50), merged: iso(4000), seconds_to_open: null, seconds_to_merge: 4000 });
  assert.equal(missingOf(merged)["pull_request.seconds_to_open"], "the pull request was opened before the task's first autopilot run started");

  // The forge gave the pull request but not the CI: the times stay.
  writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci: { unavailable: "the pull request has more CI runs than Jig reads (30)" }, windows: [] })}\n`);
  const noCi = await get(dir);
  assert.equal(noCi["ci"], null);
  assert.equal(missingOf(noCi)["ci"], "the pull request has more CI runs than Jig reads (30)");
  assert.equal(missingOf(noCi)["pull_request"], undefined);
  assert.equal((noCi["pull_request"] as Record<string, unknown>)["seconds_to_open"], 500);

  // The whole reading refused, and a task that never ran.
  writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ unavailable: "the forge did not answer: HTTP 502" })}\n`);
  const refused = await get(dir);
  assert.deepEqual([refused["ci"], refused["pull_request"], missingOf(refused)["pull_request"]], [null, null, "the forge did not answer: HTTP 502"]);
  writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci, windows: [] })}\n`);
  fs.rmSync(path.join(dir, WS, "autopilot"));
  const never = await get(dir);
  assert.equal(missingOf(never)["pull_request.seconds_to_open"], "the task has no autopilot run to count from");
});

test("the pull request's seconds of a task with no run count from its first stage mark; a run, when there is one, from its start", async (t: TestContext) => {
  const dir = landed(t);
  writeFile(dir, `${WS}/stages`, `${tab(iso(0), "stage", "implement")}${tab(iso(10800), "end", "")}`);
  const pull = (opened: string, merged: string): void => writeFile(dir, `${WS}/ci-runs`, `${JSON.stringify({ pull_request: { forge: "github", opened, merged }, ci: { unavailable: "no run" }, windows: [] })}\n`);
  const seconds = async (): Promise<unknown[]> => {
    const task = await get(dir);
    const pr = task["pull_request"] as Record<string, unknown>;
    return [pr["seconds_to_open"], pr["seconds_to_merge"], missingOf(task)["pull_request.seconds_to_open"]];
  };

  pull(iso(7200), iso(14400));
  assert.deepEqual(await seconds(), [7200, 14400, undefined]);
  pull(iso(-60), iso(14400));
  assert.deepEqual(await seconds(), [null, 14400, "the pull request was opened before the task's first stage mark"]);
  // A mark made before `autopilot start` does not move the count of a task that has a run.
  writeFile(dir, `${WS}/autopilot`, `${tab(iso(3600), "start", "attended")}${tab(iso(10800), "end", "done")}`);
  pull(iso(7200), iso(14400));
  assert.deepEqual(await seconds(), [3600, 10800, undefined]);
});
