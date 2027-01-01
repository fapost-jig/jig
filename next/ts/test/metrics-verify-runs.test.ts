// What `jig verify` leaves in the metrics store (core/metrics/verify-runs.ts): one `verify_run` event per run of a checkout that has one
// current task, written silently, and what `jig metrics --json` makes of those events: the `verify` field of a task and the
// `verify_runs`, `verify_red` and `verify_seconds` statistics of the summaries. Layer 2: the core functions on a project built once;
// what the command line itself does around them is test/scenario/verify.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import { metricsData, metricsText, toJson } from "../src/core/metrics/report.ts";
import { readEvents, recordLines } from "../src/core/metrics/store.ts";
import { recordVerifyRun, verifyOf } from "../src/core/metrics/verify-runs.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const STORE = ".ai/runtime/jig.db";

/** The store as `jig metrics` and the writer see it: the clone's root and a clock the reader does not use. */
const events = (dir: string): ReturnType<typeof readEvents> => readEvents({ root: dir, clock: fixedClock(0) }, "verify_run");

const nothingPending = (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] });

/** A task's workspace with a state, as a task filed (and, on a branch, started) leaves it. */
function task(dir: string, id: string, extra: string): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T2\nstatus: active\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n${extra}`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** A project of two profiles, committed so the tree is clean; T-1 is on the branch checked out. */
const project = repoOnce("metrics-verify-runs", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\nprofiles: [alpha]\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const [name, yaml] of [["generic", "detect: always\nverifies: nothing\n"], ["alpha", "detect: always\nscope: [changed]\n"]] as const) {
    writeFile(dir, `.ai/profiles/${name}/profile.yaml`, yaml);
    writeFile(dir, `.ai/profiles/${name}/verify.sh`, "#!/usr/bin/env bash\nexit 0\n");
  }
  commitAll(dir, "init");
  task(dir, "T-1", "branch: main\n");
  return dir;
});

/** `recordVerifyRun` as a run of its own (a new context) hands it what happened: one run that took the clone and waited for nothing. */
const record = (dir: string, code = 0): Promise<void> => recordVerifyRun(coreCtx(dir), { args: [], code, from: 0, to: 0, waited: 0 });

test("a verify run of a started task writes one verify_run event", async (t) => {
  const dir = project(t);
  await record(dir);
  const got = events(dir);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.task, "T-1");
  const d = got[0]?.data ?? {};
  assert.deepEqual([d["result"], d["code"], d["checked"], d["scope"], d["seconds"], d["seconds_waiting"]], ["pass", 0, true, "default", 0, 0]);
});

test("a failing profile is a fail with its exit code, and only exit 0, 1 and 3 have a name of their own", async (t) => {
  const dir = project(t);
  for (const code of [1, 3, 4]) await record(dir, code);
  assert.deepEqual(events(dir).map((e) => [e.data["result"], e.data["code"]]), [["fail", 1], ["incomplete", 3], ["other", 4]]);
});

test("two runs in one pinned second are two events", async (t) => {
  const dir = project(t);
  await record(dir);
  await record(dir);
  const got = events(dir);
  assert.equal(got.length, 2);
  assert.equal(got[0]?.at, got[1]?.at);
});

/**
 * One run of `jig verify` as the command does it: the core's run, then the record with what `onClone` told. Each call is a run of
 * its own (a new context); no script is started, the profile passes.
 */
async function verified(dir: string): Promise<{ code: number; out: string }> {
  const ctx = coreCtx(dir);
  const args: readonly string[] = [];
  let out = "";
  let waited: number | undefined;
  const code = await cmdVerify({
    ctx,
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: (x) => (out += x) },
    runEnvIo: { exec: ctx.exec, onPath: () => false, environment: () => Promise.reject(new Error("no environment here")) },
    pending: nothingPending,
    runScript: (script) =>
      Promise.resolve({ code: path.basename(path.dirname(script)) === "alpha" ? 0 : 2, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    onClone: (seconds) => {
      waited = seconds;
    },
  });
  await recordVerifyRun(ctx, { args, code, from: ctx.clock.epoch(), to: ctx.clock.epoch(), waited });
  return { code, out };
}

test("a green run carried over is not a check: it never takes the clone, so checked is false and there is no waiting", async (t) => {
  const dir = project(t);
  assert.equal((await verified(dir)).code, 0);
  assert.equal(events(dir)[0]?.data["checked"], true);
  const again = await verified(dir);
  assert.equal(again.code, 0);
  assert.match(again.out, /verify: carried the green run of /);
  const got = events(dir);
  assert.equal(got.length, 2);
  const d = got[1]?.data ?? {};
  assert.deepEqual([d["result"], d["checked"], d["seconds_waiting"]], ["pass", false, null]);
});

test("without a task with state nothing is written, no store is made and git is not asked", async (t) => {
  const dir = project(t);
  fs.rmSync(path.join(dir, ".ai", "workspace"), { recursive: true });
  const ctx = coreCtx(dir);
  await recordVerifyRun(ctx, { args: [], code: 0, from: 0, to: 0, waited: 0 });
  assert.ok(!fs.existsSync(path.join(dir, STORE)));
  assert.deepEqual(ctx.gitCalls, []);
});

test("--list and --explain are not runs", async (t) => {
  const dir = project(t);
  for (const args of [["--list"], ["--explain"], ["--files", "a", "--explain"]]) {
    await recordVerifyRun(coreCtx(dir), { args, code: 0, from: 0, to: 0, waited: undefined });
  }
  assert.deepEqual(events(dir), []);
});

test("the scope of the arguments: files, full, changed (--changed or --base) or the default", async (t) => {
  const dir = project(t);
  for (const args of [["--files", "a.txt"], ["--full"], ["--changed"], ["--base", "main"], []]) {
    await recordVerifyRun(coreCtx(dir), { args, code: 0, from: 0, to: 0, waited: undefined });
  }
  assert.deepEqual(events(dir).map((e) => e.data["scope"]), ["files", "full", "changed", "changed", "default"]);
});

test("a store that cannot be written is no failure of the run", async (t) => {
  const dir = project(t);
  fs.mkdirSync(path.join(dir, STORE), { recursive: true });
  await recordVerifyRun(coreCtx(dir), { args: [], code: 0, from: 0, to: 0, waited: 0 });
  assert.deepEqual(events(dir), []);
});

test("recordVerifyRun: the duration is the wall time of the run and the waiting is what the clone took", async (t) => {
  const dir = project(t);
  await recordVerifyRun(coreCtx(dir), { args: [], code: 3, from: 100, to: 130, waited: 5, tests: { passed: 118, failed: 2, first: { name: "keeps the name", at: 111 } } });
  await recordVerifyRun(coreCtx(dir), { args: ["--files", "x"], code: 0, from: 130, to: 120, waited: undefined });
  const [a, b] = events(dir);
  assert.deepEqual([a?.data["seconds"], a?.data["seconds_waiting"], a?.data["result"], a?.data["checked"]], [30, 5, "incomplete", true]);
  assert.deepEqual([b?.data["seconds"], b?.data["seconds_waiting"], b?.data["checked"], b?.data["scope"]], [0, null, false, "files"]);
  // How many tests passed and failed, where they were counted; not known is not none.
  assert.deepEqual([a, b].map((e) => [e?.data["tests_passed"], e?.data["tests_failed"]]), [[118, 2], [null, null]]);
  assert.deepEqual([a, b].map((e) => [e?.data["first_failed"], e?.data["first_failed_at"]]), [["keeps the name", 111], [null, null]]);
  // What the runs of a task add up to: the seconds and the waits are sums, a run that knew no wait adds none.
  await recordVerifyRun(coreCtx(dir), { args: [], code: 1, from: 0, to: 10, waited: 2 });
  assert.deepEqual(verifyOf(coreCtx(dir)).get("T-1"), { runs: 3, red: 1, incomplete: 1, seconds: 40, seconds_waiting: 7 });
});

test("every run says whether it named only test files and whether it skipped the queue, false where it was told nothing", async (t) => {
  const dir = project(t);
  await record(dir);
  await recordVerifyRun(coreCtx(dir), { args: ["--files", "a.test.ts"], code: 0, from: 0, to: 0, waited: 0, testFilesOnly: true, skipped: false });
  await recordVerifyRun(coreCtx(dir), { args: ["--files", "a.test.ts"], code: 0, from: 0, to: 0, waited: 0, testFilesOnly: true, skipped: true });
  assert.deepEqual(events(dir).map((e) => [e.data["test_files_only"], e.data["queue_skipped"]]), [[false, false], [true, false], [true, true]]);
});

// --- the report ----------------------------------------------------------------------------------------------------------------

interface Data {
  tasks: Array<Record<string, unknown>>;
  summary: Record<string, Record<string, Record<string, unknown>>>;
}

async function metrics(dir: string, id?: string): Promise<{ data: Data; text: string }> {
  const fields = await metricsData(coreCtx(dir), { task: id, since: undefined });
  return { data: JSON.parse(toJson(fields)) as Data, text: metricsText(fields) };
}

const stat = (n: number, mean: number, median: number, p90: number): Record<string, number> => ({ n, mean, median, p90 });

test("jig metrics shows the verify runs of a task, null for a task with none, and a closed task from its events", async (t) => {
  const dir = project(t);
  await record(dir, 1);
  await record(dir, 1);
  const ctx = coreCtx(dir);
  recordLines(ctx, [{ kind: "verify_run", fields: { task: "T-1", result: "incomplete", code: 3, seconds: 10, seconds_waiting: null, checked: true, scope: "default" } }]);
  // A closed task is only a `task` row and its events; no workspace.
  recordLines(ctx, [
    { kind: "task", fields: { task: "old-1", class: "T2", status: "consolidated", created: "2026-12-01" } },
    { kind: "verify_run", fields: { task: "old-1", result: "pass", code: 0, seconds: 40, seconds_waiting: 4, checked: true, scope: "full" } },
  ]);
  task(dir, "T-2", "");

  const { data, text } = await metrics(dir);
  const by = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  // The two real runs took no time; the incomplete one added ten.
  assert.deepEqual(by("T-1")["verify"], { runs: 3, red: 2, incomplete: 1, seconds: 10, seconds_waiting: 0 });
  assert.deepEqual(by("old-1")["verify"], { runs: 1, red: 0, incomplete: 0, seconds: 40, seconds_waiting: 4 });
  assert.equal(by("T-2")["verify"], null);
  assert.equal((by("T-2")["missing"] as Record<string, string>)["verify"], "no jig verify run was recorded for the task");
  assert.ok(!("verify" in (by("T-1")["missing"] as Record<string, string>)));
  assert.ok(!("verify" in (by("old-1")["missing"] as Record<string, string>)));

  // The summary counts the tasks with runs only: T-2 is absent, not a zero.
  const t2 = data.summary["by_class"]?.["T2"] ?? {};
  assert.equal(t2["tasks"], 3);
  assert.deepEqual(t2["verify_runs"], stat(2, 2, 1, 3));
  assert.deepEqual(t2["verify_red"], stat(2, 1, 0, 2));
  assert.deepEqual(t2["verify_seconds"], stat(2, 25, 10, 40));
  const week = Object.values(data.summary["by_week"] ?? {}).find((g) => g["verify_runs"] !== undefined && (g["verify_runs"] as { n: number }).n > 0);
  assert.ok(week !== undefined, "by_week carries the statistics");

  assert.match(text, /T-1 .*verify 3 \(red 2, 10s\)/);
  assert.match(text, /T-2 .*verify -/);
  assert.match(text, /^T2: .*verify runs 1, verify time 10s$/m);

  // `--task` limits the figures to the task.
  const one = (await metrics(dir, "T-1")).data;
  assert.deepEqual(one.tasks.map((x) => x["task"]), ["T-1"]);
  assert.deepEqual(one.summary["by_class"]?.["T2"]?.["verify_runs"], stat(1, 3, 3, 3));

  // A task whose runs all knew no wait says why its `seconds_waiting` is null.
  recordLines(coreCtx(dir), [{ kind: "verify_run", fields: { task: "T-3", result: "pass", code: 0, seconds: 0, seconds_waiting: null, checked: false, scope: "default" } }]);
  task(dir, "T-3", "");
  const t3 = (await metrics(dir, "T-3")).data.tasks[0] as Record<string, unknown>;
  assert.equal((t3["verify"] as Record<string, unknown>)["seconds_waiting"], null);
  assert.equal((t3["missing"] as Record<string, string>)["verify.seconds_waiting"], "no run of the task took the clone, so none started its checks");
  assert.ok(!("verify.seconds_waiting" in (by("T-1")["missing"] as Record<string, string>)));
});
