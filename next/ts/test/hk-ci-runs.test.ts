// What housekeeping reads of the CI of a closed task's pull request when it moves the workspace to the trash, and what `jig metrics`
// then shows (core/housekeeping/ci-runs.ts, core/metrics/ci-runs.ts): `gh` and `glab` answered from a table that records every call,
// the task `landed` of metrics-derive.test.ts given a pull request and an autopilot run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { forgeRead } from "../src/core/exec.ts";
import { SCHEMA_VERSION } from "../src/core/metrics/store.ts";
import { housekeeping } from "./hk-policy-helpers.ts";
import { tabs, withPrograms } from "./hk-tree-helpers.ts";
import { setConfig } from "./config-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { fixtureTask, installed, PATH_NO_JIG } from "./status-head-helpers.ts";
import { forge, git, jig, writeFile } from "./task-helpers.ts";
import type { Forge, ForgeRule } from "./task-helpers.ts";
import { storeLines } from "./metrics-helpers.ts";

const GH_PR = "https://github.com/example/example/pull/7";
const GL_MR = "https://gitlab.com/example/example/-/merge_requests/7";
const WS = ".ai/workspace/tasks/landed";
const BASE = "repos/example/example";
const day = (hms: string): string => `2026-12-01T${hms}Z`;

/** The `landed` task of metrics-derive.test.ts, with a pull request recorded for it and an autopilot run from 09:00 to 11:00. */
async function landed(t: TestContext, prUrl: string | null): Promise<string> {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T3", "knowledge_consolidated:true", ...(prUrl === null ? [] : [`pr_url:${prUrl}`]));
  writeFile(dir, `${WS}/autopilot`, `${day("09:00:00")}\tstart\tunattended\n${day("11:00:00")}\tend\t\n`);
  return dir;
}

const PR = { created_at: day("10:00:00"), merged_at: day("12:00:00"), closed_at: day("12:00:00"), user: { login: "author", type: "User" }, head: { ref: "task/ci", repo: { full_name: "example/example" } } };
const run = (id: number, attempt: number): Record<string, unknown> => ({ id, run_attempt: attempt, pull_requests: [{ number: 7 }], head_repository: { full_name: "example/example" } });
const job = (name: string, attempt: number, created: string, started: string, completed: string, conclusion: string): Record<string, unknown> => ({
  name, run_attempt: attempt, created_at: day(created), started_at: day(started), completed_at: day(completed), conclusion,
});
// Run 101 ran twice (the first attempt had a red job); run 102 has 150 jobs, on two pages.
const JOBS_101 = [job("tests", 1, "10:05:00", "10:05:30", "10:15:00", "failure"), job("tests", 2, "10:16:00", "10:16:10", "10:25:00", "success")];
const JOBS_102 = Array.from({ length: 150 }, (_v, i) => job(`j${i}`, 1, "10:40:00", "10:40:05", "10:50:00", "success"));
const jobsAnswer = (jobs: Array<Record<string, unknown>>, total = jobs.length): { code: number; stdout: string } => ({ code: 0, stdout: JSON.stringify({ total_count: total, jobs }) });
const EXPECTED_CI = {
  forge: "github",
  runs: 2,
  reruns: 1,
  red_runs: 1,
  red_jobs: 1,
  red_job_names: [{ name: "tests", failures: 1 }],
  // 10:05:30-10:15:00 (570), 10:16:10-10:25:00 (530), 10:40:05-10:50:00 (595).
  run_seconds: 1695,
  // 30 + 10 on run 101, 5 for each of the 150 jobs of run 102.
  runner_wait_seconds: 40 + 750,
  // 10:05-10:15 (600), 10:16-10:25 (540), 10:40-10:50 (600).
  wall_seconds: 1740,
};
const EXPECTED_PR = { forge: "github", opened: day("10:00:00"), merged: day("12:00:00"), seconds_to_open: 3600, seconds_to_merge: 10800 };
const RUNS_PATH = `^api ${BASE}/actions/runs\\?branch=task%2Fci&event=pull_request&per_page=100$`;
const PUSH_PATH = `^api ${BASE}/actions/runs\\?branch=task%2Fci&event=push&per_page=100$`;
const COMMITS_PATH = `^api ${BASE}/pulls/7/commits\\?per_page=100$`;
const COMMITS_CALL = `gh api ${BASE}/pulls/7/commits?per_page=100`;
const NO_RUNS = { code: 0, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }) };

/** GitHub as the project's forge: the pull request, its runs and their jobs; `over` replaces what a rule answers, by its pattern. */
function onGithub(t: TestContext, dir: string, over: Record<string, ForgeRule["answer"]> = {}): { f: Forge; env: Record<string, string> } {
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const rule = (match: string, answer: ForgeRule["answer"]): ForgeRule => ({ cmd: "gh", match: new RegExp(match), answer: over[match] ?? answer });
  const f = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    rule(`^api ${BASE}/pulls/7$`, { code: 0, stdout: JSON.stringify(PR) }),
    rule(`^api ${BASE}/pulls/7/reviews\\?per_page=100$`, { code: 0, stdout: "[]" }),
    rule(`^api ${BASE}/pulls/7/comments\\?per_page=100$`, { code: 0, stdout: "[]" }),
    rule(`^api ${BASE}/issues/7/events\\?per_page=100$`, { code: 0, stdout: "[]" }),
    rule(RUNS_PATH, { code: 0, stdout: JSON.stringify({ total_count: 2, workflow_runs: [run(101, 2), run(102, 1)] }) }),
    rule(PUSH_PATH, NO_RUNS),
    rule(COMMITS_PATH, { code: 0, stdout: JSON.stringify([{ sha: "c1" }, { sha: "c2" }]) }),
    rule(`^api ${BASE}/actions/runs/101/jobs\\?filter=all&per_page=100&page=1$`, jobsAnswer(JOBS_101)),
    rule(`^api ${BASE}/actions/runs/102/jobs\\?filter=all&per_page=100&page=1$`, jobsAnswer(JOBS_102.slice(0, 100), 150)),
    rule(`^api ${BASE}/actions/runs/102/jobs\\?filter=all&per_page=100&page=2$`, jobsAnswer(JOBS_102.slice(100), 150)),
    { cmd: "gh", match: /^pr list/, answer: { code: 0, stdout: `${tabs("ff-merged", "main", "MERGED", "abc", GH_PR)}\n` } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);
  return { f, env: withPrograms(t) };
}

/** The calls the CI reading made: every `api` call but the three of the reviews. */
const ciCalls = (f: Forge): string[] => f.calls.filter((c) => /^(gh|glab) api/.test(c) && !/\/(reviews|comments|events)\?/.test(c) && !/notes\?/.test(c));

/** An argument-shape pin, not a proof of how Git Bash behaves: only reads, no filter of gh's, no leading slash. */
function assertReads(calls: readonly string[]): void {
  for (const call of calls) {
    const [cmd, ...args] = call.split(" ");
    assert.ok(forgeRead(cmd as "gh" | "glab", args), `a read: ${call}`);
    for (const arg of args.slice(1)) {
      assert.ok(!["-f", "-F", "--input", "-X", "--jq", "--method", "--field", "--raw-field"].includes(arg), call);
      assert.ok(!arg.startsWith("/"), call);
      if (cmd === "gh") assert.ok(!(arg.includes("/") && arg.includes(":")), call);
    }
  }
}

/** `jig metrics --json --task landed`: the task, asked of a forge that answers nothing (the call is refused when it asks). */
async function metrics(dir: string): Promise<Record<string, unknown>> {
  const silent = forge([]);
  const out = JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { forge: silent, env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } };
  assert.deepEqual(silent.calls, [], "jig metrics does not ask the forge");
  return out.data.tasks[0] as Record<string, unknown>;
}

const taskRow = (dir: string): Record<string, unknown> => storeLines(dir).find((l) => l.kind === "task") as Record<string, unknown>;
const missingOf = (task: Record<string, unknown>): Record<string, string> => task["missing"] as Record<string, string>;

test("housekeeping reads the CI of the pull request with GETs, a page of jobs at a time, and jig metrics shows it", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")), "the workspace was moved");

  const calls = ciCalls(f);
  // The reviews ask for the pull request too; the run remembers the answer, so the forge is asked once.
  assert.deepEqual(calls, [
    `gh api ${BASE}/pulls/7`,
    `gh api ${BASE}/actions/runs?branch=task%2Fci&event=pull_request&per_page=100`,
    `gh api ${BASE}/actions/runs/101/jobs?filter=all&per_page=100&page=1`,
    `gh api ${BASE}/actions/runs/102/jobs?filter=all&per_page=100&page=1`,
    `gh api ${BASE}/actions/runs/102/jobs?filter=all&per_page=100&page=2`,
  ]);
  assertReads(f.calls.filter((c) => c.startsWith("gh api")));

  const row = taskRow(dir);
  assert.deepEqual(row["ci"], EXPECTED_CI);
  assert.deepEqual(row["pull_request"], EXPECTED_PR);
  // The forge's CI is not the time split's: seconds.waiting_ci is the agents' own waits, from the transcripts (none captured here).
  assert.deepEqual(row["seconds"], { total: 7200, waiting_person: 0, waiting_ci: null, waiting_ci_source: "no stage was captured" });
  assert.equal(missingOf(row)["ci"], undefined);
  assert.equal(missingOf(row)["pull_request"], undefined);
  assert.equal(SCHEMA_VERSION, 1, "no migration: the fields are in the row's extra and in the columns it already had");

  const task = await metrics(dir);
  assert.deepEqual(task["ci"], EXPECTED_CI);
  assert.deepEqual(task["pull_request"], EXPECTED_PR);
  const text = (await jig(dir, ["metrics", "--task", "landed"], { forge: forge([]), env: { PATH: PATH_NO_JIG } })).out;
  assert.match(text, /ci 2 runs, 1 reruns, 1 red/);
});

test("a list of runs the forge does not give leaves the pull request's times: ci is null with the reason", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { [RUNS_PATH]: { code: 1, stderr: "\nHTTP 502\nmore\n" } });
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")), "the workspace was moved");
  const row = taskRow(dir);
  assert.equal(row["ci"], null);
  assert.equal(missingOf(row)["ci"], "the forge did not answer: HTTP 502");
  assert.deepEqual(row["pull_request"], EXPECTED_PR);
  assert.equal(missingOf(row)["pull_request"], undefined);
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("/jobs")), [], "no jobs are asked for when there is no list of runs");
});

test("a jobs call that fails is the CI unavailable, not a count of the jobs read so far", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { [`^api ${BASE}/actions/runs/102/jobs\\?filter=all&per_page=100&page=2$`]: { code: 1, stderr: "HTTP 500" } });
  await housekeeping(dir, [], { forge: f, env });
  assert.equal(taskRow(dir)["ci"], null);
  assert.equal(missingOf(taskRow(dir))["ci"], "the forge did not answer: HTTP 500");
  assert.deepEqual(taskRow(dir)["pull_request"], EXPECTED_PR);
});

test("more runs than Jig reads is a reason and no jobs are asked for", async (t) => {
  const dir = await landed(t, GH_PR);
  const many = Array.from({ length: 31 }, (_v, i) => run(200 + i, 1));
  const { f, env } = onGithub(t, dir, { [RUNS_PATH]: { code: 0, stdout: JSON.stringify({ total_count: 31, workflow_runs: many }) } });
  await housekeeping(dir, [], { forge: f, env });
  assert.equal(taskRow(dir)["ci"], null);
  assert.equal(missingOf(taskRow(dir))["ci"], "the pull request has more CI runs than Jig reads (30)");
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("/jobs")), []);
});

test("a pull request the forge does not give leaves ci and pull_request null with the reason, and the workspace still goes to the trash", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { [`^api ${BASE}/pulls/7$`]: { code: 1, stderr: "HTTP 404" } });
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")), "the workspace was moved");
  const row = taskRow(dir);
  assert.deepEqual([row["ci"], row["pull_request"]], [null, null]);
  assert.deepEqual([missingOf(row)["ci"], missingOf(row)["pull_request"]], ["the forge did not answer: HTTP 404", "the forge did not answer: HTTP 404"]);
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("/actions/")), []);
});

test("with no forge the fields are null with the reason and the forge is not asked", async (t) => {
  const dir = await landed(t, GH_PR);
  const f = forge([]);
  await housekeeping(dir, [], { forge: f, env: { PATH: PATH_NO_JIG } });
  assert.deepEqual(f.calls, []);
  assert.equal(taskRow(dir)["ci"], null);
  assert.equal(missingOf(taskRow(dir))["ci"], "no forge configured (forge: none)");
  assert.equal(missingOf(taskRow(dir))["pull_request"], "no forge configured (forge: none)");
});

test("a pull request of another forge than this clone's is not asked about; a task with no pull request has no file", async (t) => {
  const other = await landed(t, GL_MR);
  const g = onGithub(t, other);
  await housekeeping(other, [], { forge: g.f, env: g.env });
  assert.deepEqual(ciCalls(g.f), []);
  assert.equal(missingOf(taskRow(other))["ci"], "the pull request is on gitlab, not on this clone's forge github");

  const dir = await landed(t, null);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, [], { forge: f, env });
  assert.deepEqual(ciCalls(f), []);
  assert.equal(taskRow(dir)["ci"], null);
  assert.equal(missingOf(taskRow(dir))["ci"], "no pull request is recorded for the task");
});

test("an answer that is not JSON is the CI unavailable, not a thrown error", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { [`^api ${BASE}/pulls/7$`]: { code: 0, stdout: "" } });
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")));
  assert.equal(missingOf(taskRow(dir))["ci"], "the forge's answer was not JSON Jig can read");
});

test("a dry run asks the forge nothing about the CI and writes no file", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, ["--dry-run"], { forge: f, env });
  assert.deepEqual(ciCalls(f), []);
  assert.ok(!fs.existsSync(path.join(dir, WS, "ci-runs")));
  assert.ok(fs.existsSync(path.join(dir, WS, "state")), "the workspace stays");
});

test("a live task is not asked about: its CI is null until housekeeping files it", async (t) => {
  const dir = await landed(t, GH_PR);
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const task = await metrics(dir);
  assert.equal(task["live"], true);
  assert.deepEqual([task["ci"], task["pull_request"]], [null, null]);
  assert.equal(missingOf(task)["ci"], "read from the forge when housekeeping files the closed task");
});

test("GitLab is asked for the merge request, its pipelines and the jobs of each, with reads only, and the fields come out", async (t) => {
  const dir = await landed(t, GL_MR);
  setConfig(dir, "forge", "gitlab");
  git(dir, "remote", "add", "origin", "https://gitlab.com/example/example.git");
  const pipe = (id: number, sha: string, at: string): string => JSON.stringify({ id, sha, created_at: day(at) });
  const gj = (name: string, status: string, created: string, started: string, finished: string): string => JSON.stringify({ name, status, created_at: day(created), started_at: day(started), finished_at: day(finished) });
  const f = forge([
    { cmd: "glab", match: /^auth/, answer: { code: 0 } },
    { cmd: "glab", match: /^api projects\/:id\/merge_requests\/7$/, answer: { code: 0, stdout: JSON.stringify({ created_at: day("10:00:00"), merged_at: day("12:00:00"), author: { username: "author" } }) } },
    { cmd: "glab", match: /^api --paginate --output ndjson projects\/:id\/merge_requests\/7\/notes\?/, answer: { code: 0, stdout: "" } },
    { cmd: "glab", match: /^api --paginate --output ndjson projects\/:id\/merge_requests\/7\/pipelines\?per_page=100$/, answer: { code: 0, stdout: [pipe(31, "a", "10:00:00"), pipe(32, "a", "10:30:00")].join("\n") } },
    { cmd: "glab", match: /^api --paginate --output ndjson projects\/:id\/pipelines\/31\/jobs\?include_retried=true&per_page=100$/, answer: { code: 0, stdout: [gj("test", "failed", "10:00:00", "10:00:10", "10:05:00"), gj("test", "success", "10:06:00", "10:06:05", "10:10:00")].join("\n") } },
    { cmd: "glab", match: /^api --paginate --output ndjson projects\/:id\/pipelines\/32\/jobs\?include_retried=true&per_page=100$/, answer: { code: 0, stdout: gj("test", "success", "10:30:00", "10:30:20", "10:40:00") } },
    { cmd: "glab", match: /^mr list/, answer: { code: 0, stdout: `[{"iid":7,"source_branch":"ff-merged","target_branch":"main","state":"merged","sha":"abc","web_url":"${GL_MR}"}]\n` } },
    { cmd: "glab", match: /^/, answer: { code: 0 } },
  ]);
  await housekeeping(dir, [], { forge: f, env: withPrograms(t) });
  assert.deepEqual(ciCalls(f), [
    "glab api projects/:id/merge_requests/7",
    "glab api --paginate --output ndjson projects/:id/merge_requests/7/pipelines?per_page=100",
    "glab api --paginate --output ndjson projects/:id/pipelines/31/jobs?include_retried=true&per_page=100",
    "glab api --paginate --output ndjson projects/:id/pipelines/32/jobs?include_retried=true&per_page=100",
  ]);
  assertReads(f.calls.filter((c) => c.startsWith("glab api")));
  const row = taskRow(dir);
  assert.deepEqual(row["ci"], {
    forge: "gitlab",
    runs: 2,
    // Pipeline 32 re-ran commit a; the retried `test` of pipeline 31.
    reruns: 2,
    red_runs: 1,
    red_jobs: 1,
    red_job_names: [{ name: "test", failures: 1 }],
    // 10:00:10-10:10:00 (590) and 10:30:20-10:40:00 (580).
    run_seconds: 1170,
    runner_wait_seconds: 10 + 5 + 20,
    wall_seconds: 600 + 600,
  });
  assert.deepEqual(row["pull_request"], { forge: "gitlab", opened: day("10:00:00"), merged: day("12:00:00"), seconds_to_open: 3600, seconds_to_merge: 10800 });
});

test("CI that runs on push: with no run of the pull_request event the push runs of the branch that are on the pull request's commits are read instead, never both lists together", async (t) => {
  const dir = await landed(t, GH_PR);
  // 101 is the ship's own push, created before the pull request was opened; 103 is on a commit of an earlier pull request, 104 came after the merge.
  const on = (id: number, attempt: number, sha: string, created: string): Record<string, unknown> => ({ ...run(id, attempt), pull_requests: [], head_sha: sha, created_at: day(created) });
  const listed = [on(101, 2, "c1", "09:59:58"), on(102, 1, "c2", "10:40:00"), on(103, 1, "c0", "10:41:00"), on(104, 1, "c2", "12:30:00")];
  const pushed = { code: 0, stdout: JSON.stringify({ total_count: 4, workflow_runs: listed }) };
  const { f, env } = onGithub(t, dir, { [RUNS_PATH]: NO_RUNS, [PUSH_PATH]: pushed });
  await housekeeping(dir, [], { forge: f, env });
  assert.deepEqual(ciCalls(f), [
    `gh api ${BASE}/pulls/7`,
    `gh api ${BASE}/actions/runs?branch=task%2Fci&event=pull_request&per_page=100`,
    `gh api ${BASE}/actions/runs?branch=task%2Fci&event=push&per_page=100`,
    COMMITS_CALL,
    `gh api ${BASE}/actions/runs/101/jobs?filter=all&per_page=100&page=1`,
    `gh api ${BASE}/actions/runs/102/jobs?filter=all&per_page=100&page=1`,
    `gh api ${BASE}/actions/runs/102/jobs?filter=all&per_page=100&page=2`,
  ]);
  assertReads(f.calls.filter((c) => c.startsWith("gh api")));
  const row = taskRow(dir);
  assert.deepEqual(row["ci"], EXPECTED_CI);
});

test("a commits call that fails, an answer that is not JSON and a full page of commits are the CI unavailable, with the forge's first line or the reason", async (t) => {
  const failing = await landed(t, GH_PR);
  const pushed = { code: 0, stdout: JSON.stringify({ total_count: 1, workflow_runs: [{ ...run(101, 1), pull_requests: [], head_sha: "c1" }] }) };
  const one = onGithub(t, failing, { [RUNS_PATH]: NO_RUNS, [PUSH_PATH]: pushed, [COMMITS_PATH]: { code: 1, stderr: "\nHTTP 502\nmore\n" } });
  await housekeeping(failing, [], { forge: one.f, env: one.env });
  assert.equal(taskRow(failing)["ci"], null);
  assert.equal(missingOf(taskRow(failing))["ci"], "the forge did not answer: HTTP 502");
  assert.deepEqual(taskRow(failing)["pull_request"], EXPECTED_PR);
  assert.deepEqual(ciCalls(one.f).filter((c) => c.includes("/jobs")), []);

  const junk = await landed(t, GH_PR);
  const two = onGithub(t, junk, { [RUNS_PATH]: NO_RUNS, [PUSH_PATH]: pushed, [COMMITS_PATH]: { code: 0, stdout: "nope" } });
  await housekeeping(junk, [], { forge: two.f, env: two.env });
  assert.equal(missingOf(taskRow(junk))["ci"], "the forge's answer was not JSON Jig can read");

  const full = await landed(t, GH_PR);
  const hundred = JSON.stringify(Array.from({ length: 100 }, (_v, i) => ({ sha: `c${i}` })));
  const three = onGithub(t, full, { [RUNS_PATH]: NO_RUNS, [PUSH_PATH]: pushed, [COMMITS_PATH]: { code: 0, stdout: hundred } });
  await housekeeping(full, [], { forge: three.f, env: three.env });
  assert.equal(missingOf(taskRow(full))["ci"], "the pull request has more commits than one page Jig reads (100)");
});

test("with no run of either event the CI is unavailable with that reason, not a measured zero", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { [RUNS_PATH]: NO_RUNS });
  await housekeeping(dir, [], { forge: f, env });
  const why = "no CI run of the pull_request or push event is on the pull request's branch";
  const row = taskRow(dir);
  assert.equal(row["ci"], null);
  assert.equal(missingOf(row)["ci"], why);
  assert.deepEqual(row["pull_request"], EXPECTED_PR);
  assert.equal(ciCalls(f).filter((c) => c.includes("event=push")).length, 1);
  assert.ok(!ciCalls(f).includes(COMMITS_CALL), "no push run, no commits to ask for");
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("/jobs")), []);
});

test("a push list the forge does not give is the CI unavailable, and the pull_request list that held runs is not followed by a push call", async (t) => {
  const dir = await landed(t, GH_PR);
  const failing = onGithub(t, dir, { [RUNS_PATH]: NO_RUNS, [PUSH_PATH]: { code: 1, stderr: "HTTP 502" } });
  await housekeeping(dir, [], { forge: failing.f, env: failing.env });
  assert.equal(missingOf(taskRow(dir))["ci"], "the forge did not answer: HTTP 502");
  assert.deepEqual(taskRow(dir)["pull_request"], EXPECTED_PR);

  const other = await landed(t, GH_PR);
  const { f, env } = onGithub(t, other);
  await housekeeping(other, [], { forge: f, env });
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("event=push")), []);
  assert.ok(!ciCalls(f).includes(COMMITS_CALL), "the pull_request event's runs are bound by the time, not by commits");
});

test("a closed pull request's runs: those created before it was opened or after it was merged are not counted, though the forge no longer names the pull request on them", async (t) => {
  const dir = await landed(t, GH_PR);
  const stamped = (id: number, created: string): Record<string, unknown> => ({ ...run(id, 1), pull_requests: [], created_at: day(created) });
  const listed = [stamped(90, "09:00:00"), { ...run(101, 2), pull_requests: [], created_at: day("10:05:00") }, { ...run(102, 1), pull_requests: [], created_at: day("10:40:00") }, stamped(91, "12:30:00")];
  const { f, env } = onGithub(t, dir, { [RUNS_PATH]: { code: 0, stdout: JSON.stringify({ total_count: 4, workflow_runs: listed }) } });
  await housekeeping(dir, [], { forge: f, env });
  assert.deepEqual(ciCalls(f).filter((c) => c.includes("/jobs")).map((c) => c.split("/")[c.split("/").length - 2]).filter((v, i, a) => a.indexOf(v) === i), ["101", "102"]);
  assert.deepEqual(taskRow(dir)["ci"], EXPECTED_CI);
});
