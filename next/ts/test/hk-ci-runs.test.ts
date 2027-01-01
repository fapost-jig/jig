// What housekeeping reads of the CI of a closed task's pull request (core/housekeeping/ci-runs.ts) when it moves the workspace
// to the trash, and what `jig metrics` then shows: which calls the forge is asked, in which order, with GETs only, what is kept
// in the workspace and when nothing is asked. The parsing of the forge's answers is tested on data in metrics-ci-runs.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeRead } from "../src/core/exec.ts";
import { captureCiRuns } from "../src/core/housekeeping/ci-runs.ts";
import { NO_CI_RUNS, readCiRuns } from "../src/core/metrics/ci-runs.ts";
import { metricsText } from "../src/core/metrics/report.ts";
import { SCHEMA_VERSION } from "../src/core/metrics/store.ts";
import { GH_PR, GL_MR, WS, brokenOrigin, capture, day, exists, hk, landed, metricsOf, missingOf, ok, onGithub, rest, taskRow, workspace, world } from "./hk-capture-kit.ts";
import { forge, git, writeFile } from "./kit.ts";
import type { Forge, ForgeRule, TestCtx } from "./kit.ts";

const PR = { created_at: day("10:00:00"), merged_at: day("12:00:00"), closed_at: day("12:00:00"), user: { login: "author", type: "User" }, head: { ref: "task/ci", repo: { full_name: "example/example" } } };
const run = (id: number, attempt: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, run_attempt: attempt, pull_requests: [{ number: 7 }], head_repository: { full_name: "example/example" }, ...extra });
const runList = (...rs: Array<Record<string, unknown>>): { code: number; stdout: string } => ok({ total_count: rs.length, workflow_runs: rs });
const job = (name: string, attempt: number, created: string, started: string, completed: string, conclusion: string): Record<string, unknown> => ({
  name, run_attempt: attempt, created_at: day(created), started_at: day(started), completed_at: day(completed), conclusion,
});
// Run 101 ran twice (the first attempt had a red job); run 102 has 150 jobs, on two pages.
const JOBS_101 = [job("tests", 1, "10:05:00", "10:05:30", "10:15:00", "failure"), job("tests", 2, "10:16:00", "10:16:10", "10:25:00", "success")];
const JOBS_102 = Array.from({ length: 150 }, (_v, i) => job(`j${i}`, 1, "10:40:00", "10:40:05", "10:50:00", "success"));
const jobs = (list: Array<Record<string, unknown>>, total = list.length): { code: number; stdout: string } => ok({ total_count: total, jobs: list });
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
const KEPT_PR = { forge: "github", opened: day("10:00:00"), merged: day("12:00:00") };
const SHOWN_PR = { ...KEPT_PR, seconds_to_open: 3600, seconds_to_merge: 10800 };

const PULL = "pulls/7";
const RUNS = "actions/runs\\?branch=task%2Fci&event=pull_request&per_page=100";
const PUSH = "actions/runs\\?branch=task%2Fci&event=push&per_page=100";
const COMMITS = "pulls/7/commits\\?per_page=100";
const JOB_PAGE = (id: number, page: number): string => `actions/runs/${id}/jobs\\?filter=all&per_page=100&page=${page}`;
const BASE = "gh api repos/example/example";
const PULL_CALL = `${BASE}/pulls/7`;
const RUNS_CALL = `${BASE}/actions/runs?branch=task%2Fci&event=pull_request&per_page=100`;
const PUSH_CALL = `${BASE}/actions/runs?branch=task%2Fci&event=push&per_page=100`;
const COMMITS_CALL = `${BASE}/pulls/7/commits?per_page=100`;
const JOB_CALLS = [101, 102, 102].map((id, i) => `${BASE}/actions/runs/${id}/jobs?filter=all&per_page=100&page=${i === 2 ? 2 : 1}`);

/** The answers of GitHub about pull request 7; `over` replaces what a rule answers, by its path. */
function rules(over: Record<string, ForgeRule["answer"]> = {}): ForgeRule[] {
  const rule = (path: string, answer: ForgeRule["answer"]): ForgeRule => rest(path, over[path] ?? answer);
  return [
    rule(PULL, ok(PR)),
    rule(RUNS, runList(run(101, 2), run(102, 1))),
    rule(PUSH, runList()),
    rule(COMMITS, ok([{ sha: "c1" }, { sha: "c2" }])),
    rule(JOB_PAGE(101, 1), jobs(JOBS_101)),
    rule(JOB_PAGE(102, 1), jobs(JOBS_102.slice(0, 100), 150)),
    rule(JOB_PAGE(102, 2), jobs(JOBS_102.slice(100), 150)),
  ];
}

/** The CI read for the closed task of a fresh copy: the forge's calls and what was kept. */
async function read(t: TestCtx, over: Record<string, ForgeRule["answer"]> = {}, prUrl = GH_PR): Promise<{ dir: string; f: Forge; kept: ReturnType<typeof readCiRuns> }> {
  const dir = landed(t, prUrl);
  const f = forge(rules(over));
  await capture(dir, captureCiRuns, f);
  return { dir, f, kept: readCiRuns(`${dir}/${WS}`) };
}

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

/** The task's `ci`, `pull_request` and why they are null, as `jig metrics` answers them from the file in the workspace. */
async function shown(dir: string): Promise<{ live: unknown; ci: unknown; pr: unknown; why: Record<string, string> }> {
  const { task } = await metricsOf(dir);
  const why = missingOf(task);
  return { live: task["live"], ci: task["ci"], pr: task["pull_request"], why };
}

const unavailable = (why: string): unknown => ({ pull_request: KEPT_PR, ci: { unavailable: why }, windows: [] });

test("GitHub is asked for the pull request, the runs of its branch and every page of each run's jobs, with GETs, and the CI is kept", async (t) => {
  const { dir, f, kept } = await read(t);
  assert.deepEqual(f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL, ...JOB_CALLS]);
  assertReads(f.calls);
  assert.ok(kept !== undefined && !("unavailable" in kept));
  assert.deepEqual([kept.pull_request, kept.ci], [KEPT_PR, EXPECTED_CI]);

  // `jig metrics` counts the pull request's seconds from the start of the task's autopilot run.
  writeFile(dir, `${WS}/autopilot`, `${day("09:00:00")}\tstart\tunattended\n${day("11:00:00")}\tend\t\n`);
  const s = await shown(dir);
  assert.deepEqual([s.ci, s.pr], [EXPECTED_CI, SHOWN_PR]);
  assert.deepEqual([s.why["ci"], s.why["pull_request"]], [undefined, undefined]);
});

test("a list of runs the forge does not give leaves the pull request's times: ci is null with the forge's first line, and no jobs are asked for", async (t) => {
  const { dir, f, kept } = await read(t, { [RUNS]: { code: 1, stderr: "\nHTTP 502\nmore\n" } });
  assert.deepEqual(kept, unavailable("the forge did not answer: HTTP 502"));
  assert.deepEqual(f.calls, [PULL_CALL, RUNS_CALL]);
  const s = await shown(dir);
  assert.equal(s.ci, null);
  assert.equal(s.why["ci"], "the forge did not answer: HTTP 502");
  assert.equal(s.why["pull_request"], undefined);
  assert.equal((s.pr as { opened: string }).opened, day("10:00:00"));
});

test("a jobs call that fails is the CI unavailable, not a count of the jobs read so far, and more runs than Jig reads asks for no jobs", async (t) => {
  const failing = await read(t, { [JOB_PAGE(102, 2)]: { code: 1, stderr: "HTTP 500" } });
  assert.deepEqual(failing.kept, unavailable("the forge did not answer: HTTP 500"));
  assert.deepEqual(failing.f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL, ...JOB_CALLS]);

  const many = await read(t, { [RUNS]: runList(...Array.from({ length: 31 }, (_v, i) => run(200 + i, 1))) });
  assert.deepEqual(many.kept, unavailable("the pull request has more CI runs than Jig reads (30)"));
  assert.deepEqual(many.f.calls, [PULL_CALL, RUNS_CALL]);
});

test("a pull request the forge does not give, and an answer that is not JSON, leave both fields unavailable with the reason and no runs asked for", async (t) => {
  const refused = await read(t, { [PULL]: { code: 1, stderr: "HTTP 404" } });
  assert.deepEqual(refused.kept, { unavailable: "the forge did not answer: HTTP 404" });
  assert.deepEqual(refused.f.calls, [PULL_CALL]);
  const s = await shown(refused.dir);
  assert.deepEqual([s.ci, s.pr], [null, null]);
  assert.deepEqual([s.why["ci"], s.why["pull_request"]], ["the forge did not answer: HTTP 404", "the forge did not answer: HTTP 404"]);

  const junk = await read(t, { [PULL]: ok("") });
  assert.deepEqual(junk.kept, { unavailable: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual(junk.f.calls, [PULL_CALL]);
});

test("a forge program that cannot run is kept as the forge not answering", async (t) => {
  const dir = landed(t);
  // The rule throws, so the call rejects, as it does for a program that does not start.
  const cannotStart = (): never => {
    throw new Error("spawn gh ENOENT");
  };
  await capture(dir, captureCiRuns, forge([rest("pulls/7", cannotStart)]));
  assert.deepEqual(readCiRuns(`${dir}/${WS}`), { unavailable: "the forge did not answer: gh: spawn gh ENOENT" });
});

test("a step that throws is kept as the forge not answering, with its first line, and never thrown", async (t) => {
  const dir = landed(t);
  // With no forge the guard asks git for the origin to say why.
  writeFile(dir, ".ai/config.yaml", "forge: auto\n");
  await capture(dir, captureCiRuns, forge(), world("none"), brokenOrigin);
  assert.deepEqual(readCiRuns(`${dir}/${WS}`), { unavailable: "the forge did not answer: git: cannot start" });
});

test("with no forge, a forge whose list failed, another forge or no pull request, the forge is not asked", async (t) => {
  const none = landed(t);
  writeFile(none, ".ai/config.yaml", "forge: none\n");
  const f = forge();
  await capture(none, captureCiRuns, f, world("none"));
  assert.deepEqual(readCiRuns(`${none}/${WS}`), { unavailable: "no forge configured (forge: none)" });
  const s = await shown(none);
  assert.deepEqual([s.why["ci"], s.why["pull_request"]], ["no forge configured (forge: none)", "no forge configured (forge: none)"]);

  const failed = landed(t);
  await capture(failed, captureCiRuns, f, world("none", "github"));
  assert.deepEqual(readCiRuns(`${failed}/${WS}`), { unavailable: "the forge did not answer housekeeping's list of pull requests" });

  const other = landed(t, GL_MR);
  await capture(other, captureCiRuns, f);
  assert.deepEqual(readCiRuns(`${other}/${WS}`), { unavailable: "the pull request is on gitlab, not on this clone's forge github" });

  const bare = landed(t, null);
  await capture(bare, captureCiRuns, f);
  assert.ok(!exists(bare, `${WS}/ci-runs`), "no pull request, no file");
  const b = await shown(bare);
  assert.deepEqual([b.ci, b.why["ci"]], [null, "no pull request is recorded for the task"]);
  assert.deepEqual(f.calls, []);
});

test("a task whose CI housekeeping has not read yet says so, and jig metrics does not ask the forge", async (t) => {
  const dir = landed(t);
  // With an origin on GitHub there is a forge that could be asked.
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const s = await shown(dir);
  assert.deepEqual([s.live, s.ci, s.pr], [true, null, null]);
  assert.equal(s.why["ci"], "read from the forge when housekeeping files the closed task");
});

test("GitLab is asked for the merge request, its pipelines and the jobs of each, with reads only, and the fields come out", async (t) => {
  const dir = landed(t, GL_MR);
  const pipe = (id: number, sha: string, at: string): string => JSON.stringify({ id, sha, created_at: day(at) });
  const gj = (name: string, status: string, created: string, started: string, finished: string): string => JSON.stringify({ name, status, created_at: day(created), started_at: day(started), finished_at: day(finished) });
  const glab = (match: RegExp, stdout: string): ForgeRule => ({ cmd: "glab", match, answer: ok(stdout) });
  const f = forge([
    glab(/^api projects\/example%2Fexample\/merge_requests\/7$/, JSON.stringify({ created_at: day("10:00:00"), merged_at: day("12:00:00"), author: { username: "author" } })),
    glab(/^api --paginate --output ndjson projects\/example%2Fexample\/merge_requests\/7\/pipelines\?per_page=100$/, [pipe(31, "a", "10:00:00"), pipe(32, "a", "10:30:00")].join("\n")),
    glab(/^api --paginate --output ndjson projects\/example%2Fexample\/pipelines\/31\/jobs\?include_retried=true&per_page=100$/, [gj("test", "failed", "10:00:00", "10:00:10", "10:05:00"), gj("test", "success", "10:06:00", "10:06:05", "10:10:00")].join("\n")),
    glab(/^api --paginate --output ndjson projects\/example%2Fexample\/pipelines\/32\/jobs\?include_retried=true&per_page=100$/, gj("test", "success", "10:30:00", "10:30:20", "10:40:00")),
  ]);
  await capture(dir, captureCiRuns, f, world("gitlab"));
  assert.deepEqual(f.calls, [
    "glab api projects/example%2Fexample/merge_requests/7",
    "glab api --paginate --output ndjson projects/example%2Fexample/merge_requests/7/pipelines?per_page=100",
    "glab api --paginate --output ndjson projects/example%2Fexample/pipelines/31/jobs?include_retried=true&per_page=100",
    "glab api --paginate --output ndjson projects/example%2Fexample/pipelines/32/jobs?include_retried=true&per_page=100",
  ]);
  assertReads(f.calls);
  const kept = readCiRuns(`${dir}/${WS}`);
  assert.ok(kept !== undefined && !("unavailable" in kept));
  assert.deepEqual(kept.ci, {
    forge: "gitlab",
    runs: 2,
    // Pipeline 32 re-ran commit a; the retried `test` of pipeline 31.
    reruns: 2,
    red_runs: 1,
    red_jobs: 1,
    red_job_names: [{ name: "test", failures: 1 }],
    // 10:00:10-10:05:00 (290), the retry 10:06:05-10:10:00 (235) and 10:30:20-10:40:00 (580).
    run_seconds: 1105,
    runner_wait_seconds: 10 + 5 + 20,
    wall_seconds: 300 + 240 + 600,
  });
  assert.deepEqual(kept.pull_request, { forge: "gitlab", opened: day("10:00:00"), merged: day("12:00:00") });
});

test("CI that runs on push: with no run of the pull_request event the push runs on the pull request's commits or made while it was open are counted", async (t) => {
  // 101 is the ship's own push, created before the pull request was opened; 103 is on a commit of an earlier pull request, 104 came after the merge.
  const on = (id: number, attempt: number, sha: string, created: string): Record<string, unknown> => run(id, attempt, { pull_requests: [], head_sha: sha, created_at: day(created) });
  const pushed = runList(on(101, 2, "c1", "09:59:58"), on(102, 1, "c2", "10:40:00"), on(103, 1, "c0", "09:00:00"), on(104, 1, "c2", "12:30:00"));
  const { f, kept } = await read(t, { [RUNS]: runList(), [PUSH]: pushed });
  assert.deepEqual(f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL, COMMITS_CALL, ...JOB_CALLS]);
  assertReads(f.calls);
  assert.ok(kept !== undefined && !("unavailable" in kept));
  assert.deepEqual(kept.ci, EXPECTED_CI);
});

test("a commits call that fails, an answer that is not JSON and a full page of commits are the CI unavailable, and no jobs are asked for", async (t) => {
  const pushed = runList(run(101, 1, { pull_requests: [], head_sha: "c1" }));
  const cases: Array<[ForgeRule["answer"], string]> = [
    [{ code: 1, stderr: "\nHTTP 502\nmore\n" }, "the forge did not answer: HTTP 502"],
    [ok("nope"), "the forge's answer was not JSON Jig can read"],
    [ok(Array.from({ length: 100 }, (_v, i) => ({ sha: `c${i}` }))), "the pull request has more commits than one page Jig reads (100)"],
  ];
  for (const [answer, why] of cases) {
    const { f, kept } = await read(t, { [RUNS]: runList(), [PUSH]: pushed, [COMMITS]: answer });
    assert.deepEqual(kept, unavailable(why));
    assert.deepEqual(f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL, COMMITS_CALL]);
  }
});

test("with no run of either event the CI is unavailable, not a measured zero, and a push list the forge does not give is a reason", async (t) => {
  const none = await read(t, { [RUNS]: runList() });
  assert.deepEqual(none.kept, unavailable(NO_CI_RUNS));
  assert.deepEqual(none.f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL], "no push run, no commits to ask for");

  const failing = await read(t, { [RUNS]: runList(), [PUSH]: { code: 1, stderr: "HTTP 502" } });
  assert.deepEqual(failing.kept, unavailable("the forge did not answer: HTTP 502"));
  assert.deepEqual(failing.f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL]);
});

test("a closed pull request's runs created before it was opened or after it was merged are not counted, though the forge no longer names the pull request on them", async (t) => {
  const stamped = (id: number, created: string, attempt = 1): Record<string, unknown> => run(id, attempt, { pull_requests: [], created_at: day(created) });
  const listed = runList(stamped(90, "09:00:00"), stamped(101, "10:05:00", 2), stamped(102, "10:40:00"), stamped(91, "12:30:00"));
  const { f, kept } = await read(t, { [RUNS]: listed });
  assert.deepEqual(f.calls, [PULL_CALL, RUNS_CALL, PUSH_CALL, ...JOB_CALLS]);
  assert.ok(kept !== undefined && !("unavailable" in kept));
  assert.deepEqual(kept.ci, EXPECTED_CI);
});

test("a housekeeping run reads the reviews and then the CI of the closed task's pull request before it trashes the workspace, asks nothing of a live task, and jig metrics shows the row", async (t) => {
  const dir = landed(t);
  writeFile(dir, `${WS}/autopilot`, `${day("09:00:00")}\tstart\tunattended\n${day("11:00:00")}\tend\t\n`);
  workspace(dir, "live", "https://github.com/example/example/pull/8", { status: "active", knowledge_consolidated: "false", branch: "not-merged" });
  const f = onGithub(dir, [...rules(), rest("pulls/7/reviews\\?per_page=100", ok([])), rest("pulls/7/comments\\?per_page=100", ok([])), rest("issues/7/events\\?per_page=100", ok([]))]);
  await hk(dir, f);
  assert.ok(!exists(dir, `${WS}/state`), "the workspace was moved");
  assert.ok(exists(dir, ".ai/workspace/tasks/live/state") && !exists(dir, ".ai/workspace/tasks/live/ci-runs"), "a live task is not asked about");

  // The reviews ask for the pull request too; the run remembers the answer, so the forge is asked once.
  assert.deepEqual(f.calls.filter((c) => c.startsWith("gh api")), [
    PULL_CALL,
    `${BASE}/pulls/7/reviews?per_page=100`,
    `${BASE}/pulls/7/comments?per_page=100`,
    `${BASE}/issues/7/events?per_page=100`,
    RUNS_CALL,
    PUSH_CALL,
    ...JOB_CALLS,
  ]);
  assertReads(f.calls.filter((c) => c.startsWith("gh api")));
  const row = taskRow(dir);
  assert.deepEqual([row["ci"], row["pull_request"]], [EXPECTED_CI, SHOWN_PR]);
  // The forge's CI is not the time split's: seconds.waiting_ci is the agents' own waits, from the transcripts (none captured here).
  assert.deepEqual(row["seconds"], { total: 7200, waiting_person: 0, waiting_ci: null, waiting_ci_source: "no stage was captured" });
  assert.deepEqual([missingOf(row)["ci"], missingOf(row)["pull_request"]], [undefined, undefined]);
  assert.equal(SCHEMA_VERSION, 1, "no migration: the fields are in the row's extra and in the columns it already had");

  const { data, task } = await metricsOf(dir);
  assert.deepEqual([task["ci"], task["pull_request"]], [EXPECTED_CI, SHOWN_PR]);
  assert.match(metricsText(data), /ci 2 runs, 1 reruns, 1 red/);
});

test("a dry run asks the forge nothing about the CI, writes no file and leaves the workspace", async (t) => {
  const dir = landed(t);
  const f = onGithub(dir, rules());
  await hk(dir, f, ["--dry-run"]);
  assert.deepEqual(f.calls.filter((c) => c.startsWith("gh api")), []);
  assert.ok(!exists(dir, `${WS}/ci-runs`));
  assert.ok(exists(dir, `${WS}/state`), "the workspace stays");
});
