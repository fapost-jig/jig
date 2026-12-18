// What `jig verify` leaves in the metrics store (core/metrics/verify-runs.ts): one `verify_run` event per run of a checkout that has one
// current task, written silently, and what `jig metrics --json` makes of those events: the `verify` field of a task and the
// `verify_runs`, `verify_red` and `verify_seconds` statistics of the summaries.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock, systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { recordVerifyRun } from "../src/core/metrics/verify-runs.ts";
import { readEvents, recordLines } from "../src/core/metrics/store.ts";
import type { JigCtx } from "../src/core/context.ts";
import { git, jig, ok, started, taskProject } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

// The PATH of a run here: this one without a directory that holds docker, so no detector asks this machine's containers.
const NO_DOCKER_PATH = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "docker")))
  .join(path.delimiter);
const ENV = { PATH: NO_DOCKER_PATH };

const STORE = ".ai/runtime/jig.db";

/** The store as `jig metrics` and the writer see it: the clone's root and a clock the reader does not use. */
const events = (dir: string): ReturnType<typeof readEvents> => readEvents({ root: dir, clock: fixedClock(0) }, "verify_run");

/** A project whose one profile runs `script`, with T-1 started, the profile committed so the tree is clean. */
async function project(t: TestCtx, script = "exit 0\n", task: string | null = "T-1"): Promise<string> {
  const dir = taskProject(t, "git.base_branch: main\nprofiles: [alpha]\n");
  for (const [name, yaml, body] of [
    ["generic", "detect: always\nverifies: nothing\n", "exit 0\n"],
    ["alpha", "detect: always\nscope: [changed]\n", script],
  ] as const) {
    const p = path.join(dir, ".ai", "profiles", name);
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, "profile.yaml"), yaml);
    fs.writeFileSync(path.join(p, "verify.sh"), `#!/usr/bin/env bash\n${body}`);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "profiles");
  if (task !== null) await started(dir, task);
  return dir;
}

const verify = (dir: string, ...args: string[]): Promise<Result> => jig(dir, ["verify", ...args], { env: ENV });

const ctxOf = (root: string): JigCtx => ({ root, exec, clock: systemClock({}), env: { HOME: root, PATH: NO_DOCKER_PATH }, keys: KEY_LISTS, lib: undefined });

test("a verify run of a started task writes one verify_run event and prints what it always printed", async (t) => {
  const dir = await project(t);
  const r = await verify(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!/metrics/.test(r.out + r.err), "the measurement says nothing");
  const got = events(dir);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.task, "T-1");
  const d = got[0]?.data ?? {};
  assert.deepEqual([d["result"], d["code"], d["checked"], d["scope"], d["seconds"]], ["pass", 0, true, "default", 0]);
  assert.equal(typeof d["seconds_waiting"], "number");
});

test("a failing profile is a fail with its exit code", async (t) => {
  const dir = await project(t, "echo bad\nexit 1\n");
  const r = await verify(dir);
  assert.equal(r.code, 1, r.out + r.err);
  const d = events(dir)[0]?.data ?? {};
  assert.deepEqual([d["result"], d["code"], d["checked"]], ["fail", 1, true]);
});

test("two runs in one pinned second are two events", async (t) => {
  const dir = await project(t);
  assert.equal((await verify(dir)).code, 0);
  assert.equal((await verify(dir, "--rerun")).code, 0);
  const got = events(dir);
  assert.equal(got.length, 2);
  assert.equal(got[0]?.at, got[1]?.at);
});

test("a green run carried over is not a check: checked false and no waiting", async (t) => {
  const dir = await project(t);
  assert.equal((await verify(dir)).code, 0);
  const again = await verify(dir);
  assert.equal(again.code, 0);
  assert.match(again.out, /verify: carried the green run of /);
  const got = events(dir);
  assert.equal(got.length, 2);
  const d = got[1]?.data ?? {};
  assert.deepEqual([d["result"], d["checked"], d["seconds_waiting"]], ["pass", false, null]);
});

test("without a task with state nothing is written and no store is made", async (t) => {
  const dir = await project(t, "exit 0\n", null);
  const r = await verify(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!fs.existsSync(path.join(dir, STORE)));
});

test("--list, --explain and a refused argument are not runs", async (t) => {
  const dir = await project(t);
  assert.equal((await verify(dir, "--list")).code, 0);
  await verify(dir, "--explain");
  const bad = await verify(dir, "--bogus");
  assert.deepEqual([bad.code, bad.err], [1, "jig: error: verify: unknown argument: --bogus\n"]);
  assert.deepEqual(events(dir), []);
});

test("the scope of the arguments: files, full, changed or the default", async (t) => {
  const dir = await project(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "x\n");
  for (const args of [["--files", "a.txt"], ["--full"], ["--changed"], []]) {
    const r = await verify(dir, ...args);
    assert.ok(r.code === 0 || r.code === 3, `${args.join(" ")}: ${r.out}${r.err}`);
  }
  assert.deepEqual(events(dir).map((e) => e.data["scope"]), ["files", "full", "changed", "default"]);
});

test("a store that cannot be written changes neither the output nor the exit code of verify", async (t) => {
  const good = await project(t);
  const bad = await project(t);
  fs.mkdirSync(path.join(bad, STORE), { recursive: true });
  const a = await verify(good);
  const b = await verify(bad);
  const norm = (r: Result, dir: string): Result => ({ code: r.code, out: r.out.split(dir).join("<root>"), err: r.err.split(dir).join("<root>") });
  assert.deepEqual(norm(b, bad), norm(a, good));
  assert.equal(b.err, a.err);
  assert.equal(events(good).length, 1);
});

test("recordVerifyRun: the duration is the wall time of the run and the waiting is what the clone took", async (t) => {
  const dir = await project(t);
  await recordVerifyRun(ctxOf(dir), { args: [], code: 3, from: 100, to: 130, waited: 5 });
  await recordVerifyRun(ctxOf(dir), { args: ["--files", "x"], code: 0, from: 130, to: 120, waited: undefined });
  const [a, b] = events(dir);
  assert.deepEqual([a?.data["seconds"], a?.data["seconds_waiting"], a?.data["result"], a?.data["checked"]], [30, 5, "incomplete", true]);
  assert.deepEqual([b?.data["seconds"], b?.data["seconds_waiting"], b?.data["checked"], b?.data["scope"]], [0, null, false, "files"]);
});

// --- the report ----------------------------------------------------------------------------------------------------------------

interface Data {
  tasks: Array<Record<string, unknown>>;
  summary: Record<string, Record<string, Record<string, unknown>>>;
}

async function metrics(dir: string, ...args: string[]): Promise<Data> {
  const r = await jig(dir, ["metrics", "--json", ...args]);
  assert.equal(r.code, 0, r.err);
  return (JSON.parse(r.out) as { data: Data }).data;
}

const stat = (n: number, mean: number, median: number, p90: number): Record<string, number> => ({ n, mean, median, p90 });

test("jig metrics shows the verify runs of a task, null for a task with none, and a closed task from its events", async (t) => {
  const dir = await project(t, "exit 1\n");
  await ok(dir, ["task", "set", "T-1", "class", "T2"]);
  assert.equal((await verify(dir)).code, 1);
  assert.equal((await verify(dir, "--rerun")).code, 1);
  const ctx = ctxOf(dir);
  recordLines(ctx, [{ kind: "verify_run", fields: { task: "T-1", result: "incomplete", code: 3, seconds: 10, seconds_waiting: null, checked: true, scope: "default" } }]);
  // A closed task is only a `task` row and its events; no workspace.
  recordLines(ctx, [
    { kind: "task", fields: { task: "old-1", class: "T2", status: "consolidated", created: "2026-12-01" } },
    { kind: "verify_run", fields: { task: "old-1", result: "pass", code: 0, seconds: 40, seconds_waiting: 4, checked: true, scope: "full" } },
  ]);
  await ok(dir, ["task", "new", "T-2"]);
  await ok(dir, ["task", "set", "T-2", "class", "T2"]);

  const data = await metrics(dir);
  const by = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  // The two real runs ran on the pinned clock: no seconds, no waiting; the incomplete one added ten.
  assert.deepEqual(by("T-1")["verify"], { runs: 3, red: 2, incomplete: 1, seconds: 10, seconds_waiting: 0 });
  assert.deepEqual(by("old-1")["verify"], { runs: 1, red: 0, incomplete: 0, seconds: 40, seconds_waiting: 4 });
  assert.equal(by("T-2")["verify"], null);
  assert.equal((by("T-2")["missing"] as Record<string, string>)["verify"], "no jig verify run was recorded for the task");
  assert.ok(!("verify" in (by("T-1")["missing"] as Record<string, string>)));
  assert.ok(!("verify" in (by("old-1")["missing"] as Record<string, string>)));
  // A task whose runs all knew no wait says why its `seconds_waiting` is null.
  recordLines(ctx, [{ kind: "verify_run", fields: { task: "T-3", result: "pass", code: 0, seconds: 0, seconds_waiting: null, checked: false, scope: "default" } }]);
  await ok(dir, ["task", "new", "T-3"]);
  const t3 = (await metrics(dir, "--task", "T-3")).tasks[0] as Record<string, unknown>;
  assert.equal((t3["verify"] as Record<string, unknown>)["seconds_waiting"], null);
  assert.equal((t3["missing"] as Record<string, string>)["verify.seconds_waiting"], "no run of the task took the clone, so none started its checks");
  assert.ok(!("verify.seconds_waiting" in (by("T-1")["missing"] as Record<string, string>)));

  // The summary counts the tasks with runs only: T-2 is absent, not a zero.
  const t2 = data.summary["by_class"]?.["T2"] ?? {};
  assert.equal(t2["tasks"], 3);
  assert.deepEqual(t2["verify_runs"], stat(2, 2, 1, 3));
  assert.deepEqual(t2["verify_red"], stat(2, 1, 0, 2));
  assert.deepEqual(t2["verify_seconds"], stat(2, 25, 10, 40));
  const week = Object.values(data.summary["by_week"] ?? {}).find((g) => g["verify_runs"] !== undefined && (g["verify_runs"] as { n: number }).n > 0);
  assert.ok(week !== undefined, "by_week carries the statistics");

  const text = await jig(dir, ["metrics"]);
  assert.match(text.out, /T-1 .*verify 3 \(red 2, 10s\)/);
  assert.match(text.out, /T-2 .*verify -/);
  assert.match(text.out, /^T2: .*verify runs 1, verify time 10s$/m);

  // `--task` limits the figures to the task.
  const one = await metrics(dir, "--task", "T-1");
  assert.deepEqual(one.tasks.map((x) => x["task"]), ["T-1"]);
  assert.deepEqual(one.summary["by_class"]?.["T2"]?.["verify_runs"], stat(1, 3, 3, 3));
});
