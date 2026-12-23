// What the forge says about the CI of a task's pull request, made into the task's `ci` and `pull_request` fields
// (core/metrics/ci-runs.ts): GitHub's runs and jobs, GitLab's pipelines and jobs, reruns, red runs and jobs, the time jobs ran and
// waited for a runner, the windows CI was in, the runs that are not this pull request's, a page that may be cut short refused rather
// than counted low, and the file housekeeping keeps the reading in.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { CI_RUNS_FILE, JOB_PAGES, NO_CI_RUNS, beforeOpening, chooseRuns, ciOf, githubCiFacts, githubPullRequest, githubPushRuns, githubRuns, gitlabCiFacts, gitlabPipelines, gitlabPullRequest, jobsPage, keepCiRuns, readCiRuns } from "../src/core/metrics/ci-runs.ts";
import type { CiFacts, RunRef } from "../src/core/metrics/ci-runs.ts";
import { tmpDir } from "./helpers.ts";

const at = (hms: string): string => `2026-12-01T${hms}Z`;
const facts = (f: CiFacts | { why: string }): CiFacts => {
  assert.ok(!("why" in f), `facts expected, got ${JSON.stringify(f)}`);
  return f;
};
const refs = (r: RunRef[] | { why: string }): RunRef[] => {
  assert.ok(!("why" in r), `runs expected, got ${JSON.stringify(r)}`);
  return r;
};

const run = (id: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, run_attempt: 1, pull_requests: [{ number: 7 }], head_repository: { full_name: "example/example" }, ...extra });
const runs = (...rs: Array<Record<string, unknown>>): string => JSON.stringify({ total_count: rs.length, workflow_runs: rs });
const job = (name: string, attempt: number, created: string, started: string | null, completed: string | null, conclusion: string | null): Record<string, unknown> => ({
  name, run_attempt: attempt, created_at: at(created), started_at: started === null ? null : at(started), completed_at: completed === null ? null : at(completed), conclusion,
});
const page = (jobs: Array<Record<string, unknown>>, total = jobs.length): string => JSON.stringify({ total_count: total, jobs });

const github = (runText: string, pages: string[][]): CiFacts => {
  const r = refs(githubRuns(runText, "7", "example/example"));
  return facts(githubCiFacts(r, pages));
};

test("a rerun, a red first attempt and overlapping attempts: runs, reruns, red runs and jobs, the time jobs ran and waited, the union of the windows", () => {
  // Run 1 ran twice: the first attempt failed one job, the second passed. Run 2 overlapped the first attempt.
  const first = [job("tests", 1, "10:00:00", "10:00:30", "10:10:00", "failure"), job("lint", 1, "10:00:00", "10:00:10", "10:02:00", "success"), job("tests", 2, "10:20:00", "10:20:20", "10:30:00", "success")];
  const second = [job("tests", 1, "10:05:00", "10:05:10", "10:15:00", "success")];
  const got = ciOf(github(runs(run(1, { run_attempt: 2 }), run(2)), [[page(first)], [page(second)]]));
  assert.deepEqual(got.value, {
    forge: "github",
    runs: 2,
    reruns: 1,
    red_runs: 1,
    red_jobs: 1,
    red_job_names: [{ name: "tests", failures: 1 }],
    // 10:00:10-10:10:00 (590), 10:20:20-10:30:00 (580), 10:05:10-10:15:00 (590).
    run_seconds: 1760,
    // 30 + 10 on the first attempt, 20 on the second, 10 on the other run.
    runner_wait_seconds: 70,
    // 10:00-10:10 and 10:05-10:15 are one stretch of 900 seconds; 10:20-10:30 is 600.
    wall_seconds: 1500,
  });
  assert.deepEqual(got.windows, [[at("10:00:00"), at("10:15:00")], [at("10:20:00"), at("10:30:00")]]);
});

test("a run that ran once and passed has no rerun and no red; a run with no jobs is a run with nothing to add up", () => {
  const got = ciOf(github(runs(run(1), run(2)), [[page([job("a", 1, "10:00:00", "10:00:01", "10:01:00", "success"), job("b", 1, "10:00:00", "10:00:02", "10:00:30", "cancelled")])], [page([])]]));
  assert.deepEqual([got.value.runs, got.value.reruns, got.value.red_runs, got.value.red_jobs, got.value.red_job_names, got.value.wall_seconds], [2, 0, 0, 0, [], 60]);
  const none = ciOf(github(runs(), []));
  assert.deepEqual([none.value.runs, none.value.reruns, none.value.run_seconds, none.value.wall_seconds, none.windows], [0, 0, 0, 0, []], "no runs is a count of none, not an unknown");
});

test("failure, timed_out and startup_failure are red; cancelled, skipped and neutral are not; the red jobs are named in byte order with their failures", () => {
  const jobs = [
    job("b", 1, "10:00:00", "10:00:01", "10:01:00", "failure"),
    job("B", 1, "10:00:00", "10:00:01", "10:01:00", "timed_out"),
    job("b", 2, "10:10:00", "10:10:01", "10:11:00", "startup_failure"),
    job("c", 1, "10:00:00", "10:00:01", "10:01:00", "cancelled"),
    job("d", 1, "10:00:00", null, "10:00:00", "skipped"),
    job("e", 1, "10:00:00", "10:00:01", "10:01:00", "neutral"),
  ];
  const got = ciOf(github(runs(run(1, { run_attempt: 2 })), [[page(jobs)]]));
  assert.deepEqual(got.value.red_job_names, [{ name: "B", failures: 1 }, { name: "b", failures: 2 }]);
  assert.equal(got.value.red_jobs, 3);
  assert.equal(got.value.red_runs, 2, "both attempts had a red job");
});

test("a skipped job and a job that never started give no wait for a runner", () => {
  const jobs = [job("skipped", 1, "10:00:00", "10:09:00", "10:09:00", "skipped"), job("never", 1, "10:00:00", null, null, null), job("ran", 1, "10:00:00", "10:00:15", "10:01:00", "success")];
  assert.equal(ciOf(github(runs(run(1)), [[page(jobs)]])).value.runner_wait_seconds, 15);
});

test("a run of another pull request, and a run of another repository's branch of the same name, are not counted; a run that names no pull request is", () => {
  const text = runs(
    run(1),
    run(2, { pull_requests: [{ number: 9 }] }),
    run(3, { head_repository: { full_name: "fork/example" } }),
    run(4, { pull_requests: [] }),
    run(5, { pull_requests: [{ number: 9 }, { number: 7 }] }),
    run(6, { head_repository: undefined }),
  );
  assert.deepEqual(refs(githubRuns(text, "7", "example/example")).map((r) => r.id), ["1", "4", "5", "6"]);
  assert.deepEqual(refs(githubRuns(text, "7", null)).map((r) => r.id), ["1", "3", "4", "5", "6"], "with no repository named by the pull request, the repository is not a filter");
});

test("a rerun of the failed jobs only: the jobs listed again under attempt 2 with attempt 1's times are not a run, so they add no run time, red or wait", () => {
  const first = [job("A", 1, "10:00:00", "10:00:10", "10:05:00", "failure"), job("B", 1, "10:00:00", "10:00:05", "10:08:00", "success")];
  // Attempt 2 was created at 10:20:00: A ran again, B was reused (created anew, but it started and completed in attempt 1).
  const second = [job("A", 2, "10:20:00", "10:20:10", "10:25:00", "success"), job("B", 2, "10:20:00", "10:00:05", "10:08:00", "success")];
  const got = ciOf(github(runs(run(1, { run_attempt: 2 })), [[page([...first, ...second])]]));
  // 10:00:05-10:08:00 (475) and 10:20:10-10:25:00 (290), not 10:00:05-10:25:00 for the second attempt.
  assert.equal(got.value.run_seconds, 765);
  assert.equal(got.value.red_runs, 1);
  assert.deepEqual(got.value.red_job_names, [{ name: "A", failures: 1 }]);
  // 10 (A) + 5 (B) in attempt 1, 10 (A) in attempt 2; the reused B waited for nothing.
  assert.equal(got.value.runner_wait_seconds, 25);
  assert.deepEqual(got.windows, [[at("10:00:00"), at("10:08:00")], [at("10:20:00"), at("10:25:00")]]);
  // A reused job that was red in attempt 1 does not count again.
  const redB = [job("B", 1, "10:00:00", "10:00:05", "10:08:00", "failure"), job("B", 2, "10:20:00", "10:00:05", "10:08:00", "failure")];
  assert.equal(ciOf(github(runs(run(1, { run_attempt: 2 })), [[page(redB)]])).value.red_jobs, 1);
});

test("a run created before the pull request was opened, and one created after it was closed or merged, are not the pull request's, whatever they name", () => {
  const stamped = (id: number, created: string): Record<string, unknown> => run(id, { pull_requests: [], created_at: at(created) });
  const text = runs(stamped(1, "08:00:00"), stamped(2, "09:00:00"), stamped(3, "10:30:00"), stamped(4, "12:00:00"), stamped(5, "12:00:01"), run(6));
  const window = { opened: at("09:00:00"), closed: at("12:00:00") };
  assert.deepEqual(refs(githubRuns(text, "7", null, window)).map((r) => r.id), ["2", "3", "4", "6"], "6 has no time and stays; 1 is of an earlier pull request, 5 came after the close");
  assert.deepEqual(refs(githubRuns(text, "7", null, { opened: at("09:00:00"), closed: null })).map((r) => r.id), ["2", "3", "4", "5", "6"], "an open pull request has no end");
  assert.equal(refs(githubRuns(text, "7", null)).length, 6, "no window, no filter");
});

const pushed = (id: number, sha: string, created: string | null, workflow = 1): Record<string, unknown> =>
  run(id, { pull_requests: [], head_sha: sha, workflow_id: workflow, ...(created === null ? {} : { created_at: at(created) }) });
/** A run of the pull_request event: GitHub names the branch's head commit on it. */
const asked = (id: number, sha: string, created: string, workflow = 1): Record<string, unknown> => run(id, { head_sha: sha, workflow_id: workflow, created_at: at(created) });
const OPENED = at("10:00:05");
const CLOSED = at("12:00:00");
const prRuns = (...rs: Array<Record<string, unknown>>): RunRef[] => refs(githubRuns(runs(...rs), "7", "example/example", { opened: OPENED, closed: CLOSED }));
const pushRuns = (...rs: Array<Record<string, unknown>>): RunRef[] => refs(githubPushRuns(runs(...rs), "7", "example/example", CLOSED));
const chosen = (pr: RunRef[], push: RunRef[], commits: string[] = []): string[] => refs(chooseRuns(pr, push, OPENED, new Set(commits))).map((r) => r.id);

test("push runs are the pull request's by their commit or by the time it was open: a force-pushed commit's run counts, an earlier pull request's run and a run after the close do not", () => {
  // 1 is the ship's own push, before the pull request opened; 2 ran on a commit that a rebase and force-push then replaced, 3 on the new one.
  const push = pushRuns(pushed(1, "c1", "10:00:02"), pushed(2, "c2", "10:10:00"), pushed(3, "c2b", "10:30:00"), pushed(4, "c0", "09:00:00"), pushed(5, "c2b", "12:30:00"), pushed(6, "c9", null), pushed(7, "c1", null));
  assert.deepEqual(chosen([], push, ["c1", "c2b"]), ["1", "2", "3", "7"], "a run with no time is placed by its commit alone");
  assert.deepEqual(chosen([], push, ["c2b"]), ["2", "3"], "the ship's push on a replaced commit, made before the opening, cannot be told from an earlier pull request's");
  const red = [job("tests", 1, "10:10:00", "10:10:10", "10:15:00", "failure")];
  const green = [job("tests", 1, "10:30:00", "10:30:10", "10:35:00", "success")];
  const got = ciOf(facts(githubCiFacts(refs(chooseRuns([], pushRuns(pushed(2, "c2", "10:10:00"), pushed(3, "c2b", "10:30:00")), OPENED, new Set(["c2b"]))), [[page(red)], [page(green)]])));
  assert.deepEqual([got.value.runs, got.value.red_runs, got.value.red_jobs], [2, 1, 1]);
  // The commits are asked for only when a run that no run of the other list stands for is not placed by its time.
  assert.equal(beforeOpening([], pushRuns(pushed(2, "c2", "10:10:00")), OPENED), false);
  assert.equal(beforeOpening([], pushRuns(pushed(1, "c1", "10:00:02")), OPENED), true);
  assert.equal(beforeOpening([], pushRuns(pushed(6, "c9", null)), OPENED), true);
  assert.equal(beforeOpening(prRuns(asked(8, "c1", "10:00:06")), pushRuns(pushed(1, "c1", "10:00:02")), OPENED), false, "dropped as a duplicate, so it is not asked about");
});

test("both lists are read as one: another workflow on push counts, a workflow on both events counts once, and nothing on either is a reason, not zeros", () => {
  // Workflow 1 runs on pull_request, workflow 2 on push.
  assert.deepEqual(chosen(prRuns(asked(10, "c1", "10:00:06", 1)), pushRuns(pushed(20, "c1", "10:00:02", 2)), ["c1"]), ["10", "20"]);
  // Workflow 1 runs on both: the push run of the same commit is the same work. On another commit it is not.
  assert.deepEqual(chosen(prRuns(asked(10, "c1", "10:00:06")), pushRuns(pushed(20, "c1", "10:00:07"), pushed(21, "c2", "10:30:00"))), ["10", "21"]);
  // A run that names no workflow or no commit is never taken for another's.
  assert.deepEqual(chosen(prRuns(run(10)), pushRuns(run(20, { pull_requests: [], created_at: at("10:30:00") }))), ["10", "20"]);
  assert.deepEqual(chooseRuns([], [], OPENED), { why: NO_CI_RUNS });
  assert.deepEqual(chooseRuns(prRuns(run(10)), { why: "the forge's answer was not JSON Jig can read" }, OPENED), { why: "the forge's answer was not JSON Jig can read" }, "a push list that cannot be read may hold runs");
  assert.deepEqual(chooseRuns({ why: "x" }, pushRuns(pushed(21, "c2", "10:30:00")), OPENED), { why: "x" });
  const full = JSON.stringify({ total_count: 100, workflow_runs: Array.from({ length: 100 }, (_v, i) => run(i + 1)) });
  assert.deepEqual(githubPushRuns(full, "7", null, CLOSED), { why: "the pull request has more CI runs than one page Jig reads (100)" });
});

test("the cap on runs is of the two lists joined: duplicates and an earlier pull request's push runs do not count towards it", () => {
  const many = (n: number, f: (i: number) => Record<string, unknown>): Array<Record<string, unknown>> => Array.from({ length: n }, (_v, i) => f(i));
  const pr = prRuns(...many(20, (i) => asked(i + 1, `s${i}`, "10:10:00")));
  const same = pushRuns(...many(20, (i) => pushed(100 + i, `s${i}`, "10:10:00")));
  assert.equal(chosen(pr, same).length, 20);
  assert.equal(chosen([], pushRuns(...many(40, (i) => pushed(100 + i, `old${i}`, "09:00:00")), pushed(1, "c1", "10:10:00"))).length, 1);
  const other = pushRuns(...many(11, (i) => pushed(200 + i, `s${i}`, "10:10:00", 2)));
  assert.deepEqual(chooseRuns(pr, other, OPENED), { why: "the pull request has more CI runs than Jig reads (30)" });
});

test("the attempts of a run are its run_attempt: the runs do not add, the reruns do", () => {
  const got = refs(githubRuns(runs(run(1, { run_attempt: 3 }), run(2, { run_attempt: 2 }), run(3)), "7", null));
  assert.deepEqual(got.map((r) => r.attempts), [3, 2, 1]);
  assert.deepEqual([facts(githubCiFacts(got, [[], [], []])).runs, facts(githubCiFacts(got, [[], [], []])).reruns], [3, 3]);
});

test("a full page of runs, a count the page does not hold, and more runs than Jig reads are a reason, not a low count", () => {
  const hundred = JSON.stringify({ total_count: 100, workflow_runs: Array.from({ length: 100 }, (_v, i) => run(i + 1)) });
  assert.deepEqual(githubRuns(hundred, "7", null), { why: "the pull request has more CI runs than one page Jig reads (100)" });
  const more = JSON.stringify({ total_count: 250, workflow_runs: [run(1)] });
  assert.deepEqual(githubRuns(more, "7", null), { why: "the pull request has more CI runs than one page Jig reads (100)" });
  const thirtyOne = JSON.stringify({ total_count: 31, workflow_runs: Array.from({ length: 31 }, (_v, i) => run(i + 1)) });
  assert.deepEqual(githubRuns(thirtyOne, "7", null), { why: "the pull request has more CI runs than Jig reads (30)" });
  const thirty = JSON.stringify({ total_count: 30, workflow_runs: Array.from({ length: 30 }, (_v, i) => run(i + 1)) });
  assert.equal(refs(githubRuns(thirty, "7", null)).length, 30);
  // Runs of other pull requests are filtered out before the cap is counted.
  const mixed = JSON.stringify({ total_count: 40, workflow_runs: Array.from({ length: 40 }, (_v, i) => run(i + 1, i < 20 ? {} : { pull_requests: [{ number: 9 }] })) });
  assert.equal(refs(githubRuns(mixed, "7", null)).length, 20);
  assert.deepEqual(githubRuns("nope", "7", null), { why: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual(githubRuns("{}", "7", null), { why: "the forge's answer was not JSON Jig can read" });
});

test("150 jobs of one run on two pages are counted whole; pages that stop short of the run's count are a reason", () => {
  const many = (from: number, n: number): Array<Record<string, unknown>> => Array.from({ length: n }, (_v, i) => job(`j${from + i}`, 1, "10:00:00", "10:00:05", "10:01:00", from + i === 120 ? "failure" : "success"));
  const r = refs(githubRuns(runs(run(1)), "7", null));
  const whole = ciOf(facts(githubCiFacts(r, [[page(many(0, 100), 150), page(many(100, 50), 150)]])));
  assert.equal(whole.value.runner_wait_seconds, 150 * 5);
  assert.deepEqual(whole.value.red_job_names, [{ name: "j120", failures: 1 }]);
  assert.deepEqual(githubCiFacts(r, [[page(many(0, 100), 150)]]), { why: `the pull request has more CI jobs than Jig reads (${100 * JOB_PAGES} a run)` });
  // A full page that names no count may be cut short as well.
  assert.deepEqual(githubCiFacts(r, [[JSON.stringify({ jobs: many(0, 100) })]]), { why: `the pull request has more CI jobs than Jig reads (${100 * JOB_PAGES} a run)` });
  assert.deepEqual(githubCiFacts(r, [["{ not json"]]), { why: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual([jobsPage(page(many(0, 3), 9)), jobsPage("[]")], [{ count: 3, total: 9 }, undefined]);
});

test("GitHub's pull request gives when it was opened and merged and the branch to ask for; an unusable one is a reason", () => {
  const body = { created_at: at("09:00:00"), merged_at: at("12:00:00"), closed_at: at("12:00:00"), head: { ref: "task/x", repo: { full_name: "example/example" } } };
  assert.deepEqual(githubPullRequest(JSON.stringify(body)), { pr: { forge: "github", opened: at("09:00:00"), merged: at("12:00:00") }, ref: "task/x", repo: "example/example", closed: at("12:00:00") });
  assert.deepEqual(githubPullRequest(JSON.stringify({ ...body, merged_at: null, head: { ref: "task/x", repo: null } })), { pr: { forge: "github", opened: at("09:00:00"), merged: null }, ref: "task/x", repo: null, closed: at("12:00:00") });
  assert.deepEqual(githubPullRequest("nope"), { why: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual(githubPullRequest("{}"), { why: "the forge gave no usable time or branch for the pull request" });
});

const pipeline = (id: number, sha: string, created: string): string => JSON.stringify({ id, sha, created_at: at(created) });
const glJob = (name: string, status: string, created: string, started: string | null, finished: string | null, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name, status, created_at: at(created), started_at: started === null ? null : at(started), finished_at: finished === null ? null : at(finished), ...extra });
const lines = (...ls: string[]): string => ls.join("\n");

test("GitLab: a pipeline on a commit that already ran and a job that ran again under its name are reruns; a failure that is allowed is not red", () => {
  const listed = gitlabPipelines(lines(pipeline(12, "b", "10:30:00"), pipeline(11, "a", "10:00:00"), pipeline(13, "b", "11:00:00")));
  assert.ok(!("why" in listed));
  assert.deepEqual(listed.map((p) => p.id), ["11", "12", "13"], "oldest first");
  const got = ciOf(
    facts(
      gitlabCiFacts(listed, [
        // Pipeline 11: `test` failed and was retried (two rows of one name), `lint` failed but is allowed to.
        lines(glJob("test", "failed", "10:00:00", "10:00:10", "10:05:00"), glJob("test", "success", "10:06:00", "10:06:05", "10:10:00"), glJob("lint", "failed", "10:00:00", "10:00:05", "10:01:00", { allow_failure: true })),
        // Pipeline 12 is on a new commit; pipeline 13 on the commit of 12 again.
        lines(glJob("test", "success", "10:30:00", "10:30:10", "10:40:00")),
        lines(glJob("test", "failed", "11:00:00", "11:00:20", "11:10:00"), glJob("deploy", "skipped", "11:00:00", null, null), glJob("manual", "manual", "11:00:00", null, null)),
      ]),
    ),
  );
  assert.deepEqual(got.value, {
    forge: "gitlab",
    runs: 3,
    // Pipeline 13 re-ran commit b; the retried `test` of pipeline 11.
    reruns: 2,
    red_runs: 2,
    red_jobs: 2,
    red_job_names: [{ name: "test", failures: 2 }],
    // 10:00:05-10:05:00 (295) and, the retry after a minute of nothing, 10:06:05-10:10:00 (235); 10:30:10-10:40:00 (590), 11:00:20-11:10:00 (580).
    run_seconds: 1700,
    // 10+5 and 5 in pipeline 11 (the allowed failure still waited), 10, 20.
    runner_wait_seconds: 10 + 5 + 5 + 10 + 20,
    wall_seconds: 300 + 240 + 600 + 600,
  });
  assert.deepEqual(got.windows, [[at("10:00:00"), at("10:05:00")], [at("10:06:00"), at("10:10:00")], [at("10:30:00"), at("10:40:00")], [at("11:00:00"), at("11:10:00")]]);
});

const oneRed = (rows: string[]): ReturnType<typeof ciOf> => ciOf(facts(gitlabCiFacts([{ id: "11", sha: "a" }], [lines(...rows)])));

test("GitLab: a job retried hours later is a second attempt, so the idle hours are in no time; a job of a later stage counts from when it was queued", () => {
  // Listed newest first, as GitLab does. `deploy` was created with the pipeline and queued only after the retry passed.
  const got = oneRed([
    glJob("deploy", "success", "10:00:00", "14:10:05", "14:12:00", { queued_duration: 5.2 }),
    glJob("test", "success", "14:00:00", "14:00:05", "14:10:00", { queued_duration: 4.6 }),
    glJob("test", "failed", "10:00:00", "10:00:10", "10:05:00", { queued_duration: 10 }),
    glJob("manual", "manual", "10:00:00", null, null),
  ]);
  assert.deepEqual([got.value.runs, got.value.reruns, got.value.red_runs], [1, 1, 1]);
  // 10:00:10-10:05:00 (290) and 14:00:05-14:12:00 (715).
  assert.equal(got.value.run_seconds, 1005);
  assert.equal(got.value.runner_wait_seconds, 10 + 5 + 5);
  assert.equal(got.value.wall_seconds, 300 + 720);
  assert.deepEqual(got.windows, [[at("10:00:00"), at("10:05:00")], [at("14:00:00"), at("14:12:00")]]);
});

test("GitLab: a stage queued a few seconds after the one before it ended is the same attempt, with its wait and the gap in the run's time", () => {
  const got = oneRed([
    glJob("test", "failed", "10:00:00", "10:06:01", "10:10:00", { queued_duration: 60 }),
    glJob("build", "success", "10:00:00", "10:00:05", "10:05:00", { queued_duration: 5 }),
  ]);
  // test was queued at 10:05:01, a second after build ended: one attempt, 10:00:05-10:10:00.
  assert.deepEqual([got.value.red_runs, got.value.run_seconds, got.value.runner_wait_seconds], [1, 595, 65]);
  assert.deepEqual(got.windows, [[at("10:00:00"), at("10:10:00")]]);
});

test("GitLab: two jobs retried at different times are two further attempts", () => {
  const got = oneRed([
    glJob("a", "failed", "10:00:00", "10:00:10", "10:05:00"),
    glJob("b", "failed", "10:00:00", "10:00:10", "10:05:00"),
    glJob("a", "success", "11:00:00", "11:00:10", "11:05:00"),
    glJob("b", "failed", "14:00:00", "14:00:10", "14:05:00"),
  ]);
  assert.deepEqual([got.value.reruns, got.value.red_runs, got.value.run_seconds, got.value.wall_seconds], [2, 2, 3 * 290, 3 * 300]);
});

test("GitLab: a job still queued while another is retried stays in that attempt and keeps its wait", () => {
  const got = oneRed([
    glJob("fast", "failed", "10:00:00", "10:00:10", "10:05:00", { queued_duration: 10 }),
    glJob("slow", "success", "10:00:00", "10:15:00", "10:20:00", { queued_duration: 900 }),
    glJob("fast", "success", "10:10:00", "10:10:10", "10:12:00", { queued_duration: 10 }),
  ]);
  assert.deepEqual([got.value.red_runs, got.value.run_seconds, got.value.runner_wait_seconds, got.value.wall_seconds], [1, 1190, 920, 1200]);
});

test("GitLab: more pipelines than Jig reads, or an answer that is not JSON, is a reason; the merge request gives when it was opened and merged", () => {
  const many = lines(...Array.from({ length: 31 }, (_v, i) => pipeline(i + 1, `s${i}`, "10:00:00")));
  assert.deepEqual(gitlabPipelines(many), { why: "the pull request has more CI runs than Jig reads (30)" });
  assert.deepEqual(gitlabPipelines("{ nope"), { why: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual(gitlabCiFacts([{ id: "1", sha: "a" }], ["{ nope"]), { why: "the forge's answer was not JSON Jig can read" });
  assert.deepEqual(gitlabPullRequest(JSON.stringify({ created_at: at("09:00:00"), merged_at: at("10:00:00") })), { forge: "gitlab", opened: at("09:00:00"), merged: at("10:00:00") });
  assert.deepEqual(gitlabPullRequest(JSON.stringify({ created_at: at("09:00:00"), merged_at: null })), { forge: "gitlab", opened: at("09:00:00"), merged: null });
  assert.deepEqual(gitlabPullRequest("{}"), { why: "the forge gave no usable time for the merge request" });
});

test("the reading is kept in the workspace and read back; a file that is not one, or no file, is nothing; keeping never throws", (t) => {
  const dir = tmpDir(t, "jig-ci-runs-");
  assert.equal(readCiRuns(dir), undefined);
  const reading = { pull_request: { forge: "github" as const, opened: at("09:00:00"), merged: null }, ci: ciOf(github(runs(run(1)), [[page([job("a", 1, "10:00:00", "10:00:05", "10:01:00", "success")])]])).value, windows: [[at("10:00:00"), at("10:01:00")] as [string, string]] };
  keepCiRuns(dir, reading);
  assert.deepEqual(readCiRuns(dir), reading);
  keepCiRuns(dir, { unavailable: "the forge did not answer: HTTP 502" });
  assert.deepEqual(readCiRuns(dir), { unavailable: "the forge did not answer: HTTP 502" });
  keepCiRuns(dir, { pull_request: { unavailable: "x" }, ci: { unavailable: "the pull request has more CI runs than Jig reads (30)" }, windows: [] });
  assert.deepEqual(readCiRuns(dir), { pull_request: { unavailable: "x" }, ci: { unavailable: "the pull request has more CI runs than Jig reads (30)" }, windows: [] });
  for (const bad of ["{ not json", "[]", "{}", '{"pull_request":{"forge":"github"}}']) {
    fs.writeFileSync(`${dir}/${CI_RUNS_FILE}`, bad);
    assert.equal(readCiRuns(dir), undefined, bad);
  }
  assert.doesNotThrow(() => keepCiRuns(`${dir}/${CI_RUNS_FILE}/inside`, { unavailable: "x" }));
});
