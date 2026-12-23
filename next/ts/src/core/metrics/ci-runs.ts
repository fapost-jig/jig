// What the forge says about the CI of a task's pull request, made into the task's `ci` and `pull_request` fields and the windows in
// which CI was queued or running: how many runs the pull request had, how many were reruns, how many runs and jobs were red, how
// long the jobs ran and waited for a runner, when the pull request was opened and merged. The forge's answers are read once, when
// housekeeping files the closed task (core/housekeeping/ci-runs.ts), and kept in the task's workspace as the `ci-runs` file, which
// `deriveTask` reads: `jig metrics` itself never asks the forge. The functions here are pure but for that file.
// A fact the forge did not give is `null` with its reason, never 0, and a page that may be cut short is a reason, never a count
// that is too low. `workflow_run` runs are not counted: the rerun of a workflow that reruns a workflow shows as the `run_attempt`
// of the original run. The runs of the `pull_request` and of the `push` event are read as one set, a push run dropped when a
// pull_request run of its workflow is on its commit. A pull_request run exists only once the pull request is open, so those runs are
// bound by its opening and close; a push run is the pull request's when it was created between the two, or before the opening on
// one of the pull request's commits (the ship's own push precedes the opening).
// On GitLab a job retried after its pipeline went idle is a further attempt, as GitHub's rerun is, so idle time is in no window.

import { paths } from "../os/paths.ts";
import { makeDirs, writeViaTemp } from "../storage/files.ts";
import { readText } from "../storage/taskfiles.ts";

/** The workspace file that keeps the reading: JSON, `{ pull_request, ci, windows }` or `{"unavailable": "<why>"}`. */
export const CI_RUNS_FILE = "ci-runs";

/** The most one page of the forge's REST answers holds; a full page may be cut short. */
export const PAGE = 100;
/** The most runs of one pull request Jig reads (and so the most jobs calls a task costs), and the most pages of jobs of one run. */
export const RUNS_CAP = 30;
export const JOB_PAGES = 10;

const FULL_PAGE = `the pull request has more CI runs than one page Jig reads (${PAGE})`;
const TOO_MANY_RUNS = `the pull request has more CI runs than Jig reads (${RUNS_CAP})`;
const TOO_MANY_JOBS = `the pull request has more CI jobs than Jig reads (${PAGE * JOB_PAGES} a run)`;
/** Why there is no CI to count when neither event's list holds a run: not a measured zero. */
export const NO_CI_RUNS = "no CI run of the pull_request or push event is on the pull request's branch";
const TOO_MANY_COMMITS = `the pull request has more commits than one page Jig reads (${PAGE})`;
const NOT_JSON = "the forge's answer was not JSON Jig can read";

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const time = (s: string | null): number => (s === null || s === "" ? Number.NaN : Date.parse(s));

/** A forge's JSON text as a value; undefined when it is not JSON. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The lines of an ndjson answer as objects, or undefined when one is not JSON. */
function ndjson(text: string): Json[] | undefined {
  const out: Json[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const v = parse(line);
    if (v === undefined) return undefined;
    out.push(obj(v));
  }
  return out;
}

/** One execution of one job. A job that was skipped, or never started, has no wait for a runner. */
export interface CiJob {
  name: string;
  /** The attempt of the run the job belongs to (1 for the first). */
  attempt: number;
  /** When the job was queued for a runner: on GitHub its creation; on GitLab its start less the time it was queued. */
  created: string | null;
  started: string | null;
  completed: string | null;
  red: boolean;
  skipped: boolean;
}

/** The jobs of one attempt of one run (GitHub), or of one stretch of a pipeline (GitLab). */
export interface CiAttempt {
  jobs: CiJob[];
}

/** What the forge holds of the CI of one pull request: counts of runs and reruns, and the jobs of every attempt. */
export interface CiFacts {
  forge: "github" | "gitlab";
  runs: number;
  reruns: number;
  attempts: CiAttempt[];
}

/** When the pull request was opened and merged. */
export interface PullRequest {
  forge: "github" | "gitlab";
  opened: string;
  merged: string | null;
}

/** The `ci` field of a task. */
export interface Ci {
  forge: "github" | "gitlab";
  runs: number;
  reruns: number;
  red_runs: number;
  red_jobs: number;
  red_job_names: Array<{ name: string; failures: number }>;
  run_seconds: number;
  runner_wait_seconds: number;
  wall_seconds: number;
}

/** One window of CI being queued or running: two instants, ISO. */
export type Window = [string, string];

/** The kept reading: each of the two parts is the field or why the forge gave none; `windows` belong to `ci`. */
export interface CiReading {
  pull_request: PullRequest | { unavailable: string };
  ci: Ci | { unavailable: string };
  windows: Window[];
}

// ---------------------------------------------------------------------------------------------------------------------------
// GitHub

/** One workflow run that is the pull request's, before its jobs are read. */
export interface RunRef {
  id: string;
  attempts: number;
  /** The workflow's id and the commit the run is on, which tell a push run that only repeats a pull_request run; "" when not said. */
  workflow: string;
  sha: string;
  /** When the run was created; "" when not said. */
  created: string;
}

/**
 * When the runs of a branch can be a pull request's: `closed` is when it was closed or merged, null while open, and no run is
 * created after it. A run of the `pull_request` event is created no earlier than `opened` either.
 */
export interface OpenWindow {
  opened: string;
  closed: string | null;
}

/** GitHub's pull request: when it was opened, merged and closed and the branch whose runs are asked for, or why not. */
export function githubPullRequest(prText: string): { pr: PullRequest; ref: string; repo: string | null; closed: string | null } | { why: string } {
  const v = parse(prText);
  if (v === undefined) return { why: NOT_JSON };
  const pr = obj(v);
  const opened = str(pr["created_at"]);
  const ref = str(obj(pr["head"])["ref"]);
  if (Number.isNaN(time(opened)) || ref === "") return { why: "the forge gave no usable time or branch for the pull request" };
  const repo = str(obj(obj(pr["head"])["repo"])["full_name"]);
  const closed = str(pr["closed_at"]);
  return { pr: { forge: "github", opened, merged: str(pr["merged_at"]) || null }, ref, repo: repo === "" ? null : repo, closed: Number.isNaN(time(closed)) ? null : closed };
}

/**
 * The runs of one list `actions/runs?branch=<ref>&event=<event>` that may be this pull request's, or why the list is not whole. A
 * run stays when it names no pull request or names this one, and, when both say where the branch lives, when it ran on the pull
 * request's own repository (a fork's branch of the same name is another pull request's). GitHub empties the pull requests of a run
 * once its pull request is closed, so a run created before `opened` or after `closed` is not its run either (a run with no usable
 * time stays, and so does every run when `opened` or `closed` is not given).
 */
function listedRuns(runsText: string, number: string, repo: string | null, opened: string | null, closed: string | null): RunRef[] | { why: string } {
  const v = parse(runsText);
  const runs = obj(v)["workflow_runs"];
  if (v === undefined || !Array.isArray(runs)) return { why: NOT_JSON };
  const total = obj(v)["total_count"];
  if (runs.length >= PAGE || (typeof total === "number" && total > runs.length)) return { why: FULL_PAGE };
  return list(runs)
    .filter((r) => {
      const named = list(r["pull_requests"]);
      if (named.length > 0 && !named.some((p) => String(p["number"]) === number)) return false;
      const where = str(obj(r["head_repository"])["full_name"]);
      if (repo !== null && where !== "" && where !== repo) return false;
      const created = time(str(r["created_at"]));
      if (Number.isNaN(created)) return true;
      if (opened !== null && created < time(opened)) return false;
      return closed === null || created <= time(closed);
    })
    .map((r) => ({
      id: String(r["id"]),
      attempts: Math.max(1, Number(r["run_attempt"]) || 1),
      workflow: String(r["workflow_id"] ?? ""),
      sha: str(r["head_sha"]),
      created: str(r["created_at"]),
    }));
}

/** The runs of the `pull_request` event's list that are this pull request's; more of them than Jig reads is a reason. */
export function githubRuns(runsText: string, number: string, repo: string | null, window?: OpenWindow): RunRef[] | { why: string } {
  const mine = listedRuns(runsText, number, repo, window?.opened ?? null, window?.closed ?? null);
  return !("why" in mine) && mine.length > RUNS_CAP ? { why: TOO_MANY_RUNS } : mine;
}

/**
 * The runs of the `push` event's list that may be this pull request's: not bound by its opening, and not capped, since an earlier
 * pull request of the same branch is among them until `chooseRuns` has placed them.
 */
export function githubPushRuns(runsText: string, number: string, repo: string | null, closed: string | null): RunRef[] | { why: string } {
  return listedRuns(runsText, number, repo, null, closed);
}

/** The push runs that no pull_request run of the same workflow on the same commit stands for. */
function ownPushRuns(pullRequestRuns: readonly RunRef[], pushRuns: readonly RunRef[]): RunRef[] {
  const key = (r: RunRef): string => `${r.workflow} ${r.sha}`;
  const seen = new Set(pullRequestRuns.filter((r) => r.workflow !== "" && r.sha !== "").map(key));
  return pushRuns.filter((r) => !seen.has(key(r)));
}

/** Whether a run was created while the pull request was open (`listedRuns` has dropped those after its close). */
const sinceOpening = (r: RunRef, opened: string): boolean => time(r.created) >= time(opened);

/** Whether some push run is placed only by its commit, so the pull request's commits are asked for. */
export function beforeOpening(pullRequestRuns: readonly RunRef[], pushRuns: readonly RunRef[], opened: string): boolean {
  return ownPushRuns(pullRequestRuns, pushRuns).some((r) => !sinceOpening(r, opened));
}

/** The shas of the commits of the pull request from `pulls/<n>/commits?per_page=100`, or why not: a full page may be cut short. */
export function pullCommits(text: string): ReadonlySet<string> | { why: string } {
  const v = parse(text);
  if (!Array.isArray(v)) return { why: NOT_JSON };
  if (v.length >= PAGE) return { why: TOO_MANY_COMMITS };
  return new Set(list(v).map((c) => str(c["sha"])).filter((sha) => sha !== ""));
}

/**
 * The pull request's runs of both events: those of the `pull_request` list, and the runs of the `push` list that are not the same
 * work and were created since the opening or are on one of `commits`. A list that is a reason is the reason, since it may hold runs.
 * More runs than Jig reads is a reason, and no run at all is `NO_CI_RUNS`, not a measured zero.
 */
export function chooseRuns(pullRequestRuns: RunRef[] | { why: string }, pushRuns: RunRef[] | { why: string }, opened: string, commits: ReadonlySet<string> = new Set()): RunRef[] | { why: string } {
  if ("why" in pullRequestRuns) return pullRequestRuns;
  if ("why" in pushRuns) return pushRuns;
  const pushed = ownPushRuns(pullRequestRuns, pushRuns).filter((r) => sinceOpening(r, opened) || commits.has(r.sha));
  const runs = [...pullRequestRuns, ...pushed];
  if (runs.length > RUNS_CAP) return { why: TOO_MANY_RUNS };
  return runs.length > 0 ? runs : { why: NO_CI_RUNS };
}

/** What one page of a run's jobs says: how many jobs it holds and how many the run has, or undefined when it is not JSON. */
export function jobsPage(text: string): { count: number; total: number | null } | undefined {
  const v = parse(text);
  const jobs = obj(v)["jobs"];
  if (v === undefined || !Array.isArray(jobs)) return undefined;
  const total = obj(v)["total_count"];
  return { count: jobs.length, total: typeof total === "number" ? total : null };
}

const RED_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "timed_out", "startup_failure"]);

/** The jobs of every attempt of one run from the pages the forge gave (`filter=all`), or why they are not whole. */
function githubJobs(pages: readonly string[]): CiJob[] | { why: string } {
  const jobs: CiJob[] = [];
  let total: number | null = null;
  // The jobs the forge listed, the reused ones included: the page limit is about what it listed, not what is kept.
  let listed = 0;
  for (const text of pages) {
    const page = jobsPage(text);
    if (page === undefined) return { why: NOT_JSON };
    total ??= page.total;
    for (const j of list(obj(parse(text))["jobs"])) {
      listed += 1;
      const conclusion = str(j["conclusion"]);
      const started = str(j["started_at"]) || null;
      const attempt = Math.max(1, Number(j["run_attempt"]) || 1);
      // After a rerun of the failed jobs only, `filter=all` lists the jobs that were not rerun again under the new attempt, created
      // anew but with the times of their first execution: an execution that started before it was created is not this attempt's.
      if (attempt > 1 && time(started) < time(str(j["created_at"]))) continue;
      jobs.push({
        name: str(j["name"]),
        attempt,
        created: str(j["created_at"]) || null,
        started,
        completed: str(j["completed_at"]) || null,
        red: RED_CONCLUSIONS.has(conclusion),
        skipped: conclusion === "skipped" || started === null,
      });
    }
  }
  // Fewer jobs than the run has, or a last page that is full with no count to say it was the last: the page limit cut the answer.
  if ((total !== null && listed < total) || (total === null && listed > 0 && listed % PAGE === 0)) return { why: TOO_MANY_JOBS };
  return jobs;
}

/** The facts of the runs `githubRuns` named and the pages of jobs read for each, in the same order, or why they are not whole. */
export function githubCiFacts(runs: readonly RunRef[], jobPages: ReadonlyArray<readonly string[]>): CiFacts | { why: string } {
  const attempts: CiAttempt[] = [];
  let reruns = 0;
  for (const [i, run] of runs.entries()) {
    const jobs = githubJobs(jobPages[i] ?? []);
    if ("why" in jobs) return jobs;
    reruns += run.attempts - 1;
    const byAttempt = new Map<number, CiJob[]>();
    for (const j of jobs) byAttempt.set(j.attempt, [...(byAttempt.get(j.attempt) ?? []), j]);
    for (const k of [...byAttempt.keys()].sort((a, b) => a - b)) attempts.push({ jobs: byAttempt.get(k) as CiJob[] });
  }
  return { forge: "github", runs: runs.length, reruns, attempts };
}

// ---------------------------------------------------------------------------------------------------------------------------
// GitLab

/** GitLab's merge request: when it was opened and merged, or why not. */
export function gitlabPullRequest(mrText: string): PullRequest | { why: string } {
  const v = parse(mrText);
  if (v === undefined) return { why: NOT_JSON };
  const mr = obj(v);
  const opened = str(mr["created_at"]);
  if (Number.isNaN(time(opened))) return { why: "the forge gave no usable time for the merge request" };
  return { forge: "gitlab", opened, merged: str(mr["merged_at"]) || null };
}

/** The pipelines of the merge request, oldest first (one JSON object a line), or why they are not usable. */
export function gitlabPipelines(text: string): Array<{ id: string; sha: string }> | { why: string } {
  const rows = ndjson(text);
  if (rows === undefined) return { why: NOT_JSON };
  if (rows.length > RUNS_CAP) return { why: TOO_MANY_RUNS };
  return rows
    .map((r) => ({ id: String(r["id"]), sha: str(r["sha"]), at: time(str(r["created_at"])) }))
    .sort((a, b) => (Number.isNaN(a.at) || Number.isNaN(b.at) ? 0 : a.at - b.at))
    .map(({ id, sha }) => ({ id, sha }));
}

/**
 * When a GitLab job was queued for a runner: its start less `queued_duration`, so a job of a later stage, or a manual one, does not
 * count from the creation of its pipeline. Without it (a job that never started, a GitLab that does not say) its creation.
 */
function queuedAt(job: Json): string | null {
  const started = time(str(job["started_at"]));
  const queued = job["queued_duration"];
  if (!Number.isNaN(started) && typeof queued === "number" && Number.isFinite(queued) && queued >= 0) return new Date(Math.round((started - queued * 1000) / 1000) * 1000).toISOString();
  return str(job["created_at"]) || null;
}

/** Less time than this with nothing of a pipeline queued or running is no break: GitLab queues a stage a moment after the last ended. */
const IDLE_MS = 30_000;

/**
 * A pipeline's jobs as its attempts. A retry runs in the same pipeline, hours later perhaps, so the attempts are the stretches in
 * which some job was queued or running, apart by `IDLE_MS` or more; a job that never ran or has not finished joins the stretch it was
 * queued in, else the first.
 */
function pipelineAttempts(jobs: CiJob[]): CiAttempt[] {
  const spanOf = (j: CiJob): [number, number] | undefined => {
    const from = time(j.created ?? j.started);
    const to = time(j.completed);
    return !Number.isNaN(from) && to >= from ? [from, to] : undefined;
  };
  const stretches: Array<[number, number]> = [];
  for (const s of unite(jobs.map(spanOf).filter((x): x is [number, number] => x !== undefined))) {
    const last = stretches[stretches.length - 1];
    if (last !== undefined && s[0] - last[1] < IDLE_MS) last[1] = Math.max(last[1], s[1]);
    else stretches.push([s[0], s[1]]);
  }
  if (stretches.length === 0) return [{ jobs }];
  const attempts: CiAttempt[] = stretches.map(() => ({ jobs: [] }));
  for (const j of jobs) {
    const at = spanOf(j)?.[0] ?? time(j.created);
    const i = stretches.findIndex(([from, to]) => at >= from && at <= to);
    (attempts[Math.max(0, i)] as CiAttempt).jobs.push(j);
  }
  return attempts;
}

/**
 * The facts of the merge request's pipelines and the jobs of each (one JSON object a line, retried jobs included). A rerun is a
 * pipeline on a commit an earlier pipeline already ran on, and a job that ran again under the same name in its pipeline. A job
 * that failed but is allowed to is not red.
 */
export function gitlabCiFacts(pipelines: ReadonlyArray<{ id: string; sha: string }>, jobsTexts: readonly string[]): CiFacts | { why: string } {
  const attempts: CiAttempt[] = [];
  const seen = new Set<string>();
  let reruns = 0;
  for (const [i, p] of pipelines.entries()) {
    const rows = ndjson(jobsTexts[i] ?? "");
    if (rows === undefined) return { why: NOT_JSON };
    if (p.sha !== "" && seen.has(p.sha)) reruns += 1;
    seen.add(p.sha);
    const names = new Map<string, number>();
    const jobs = rows.map((j): CiJob => {
      const name = str(j["name"]);
      names.set(name, (names.get(name) ?? 0) + 1);
      const status = str(j["status"]);
      const started = str(j["started_at"]) || null;
      return {
        name,
        attempt: 1,
        created: queuedAt(j),
        started,
        completed: str(j["finished_at"]) || null,
        red: status === "failed" && j["allow_failure"] !== true,
        skipped: status === "skipped" || started === null,
      };
    });
    for (const n of names.values()) reruns += n - 1;
    attempts.push(...pipelineAttempts(jobs));
  }
  return { forge: "gitlab", runs: pipelines.length, reruns, attempts };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The field

/** The window of one attempt in milliseconds: from its first job's creation to its last job's completion, or undefined. */
function windowOf(a: CiAttempt): [number, number] | undefined {
  const from = Math.min(...a.jobs.map((j) => time(j.created ?? j.started)).filter((n) => !Number.isNaN(n)));
  const to = Math.max(...a.jobs.map((j) => time(j.completed)).filter((n) => !Number.isNaN(n)));
  return Number.isFinite(from) && Number.isFinite(to) && to >= from ? [from, to] : undefined;
}

/** Windows (milliseconds) joined where they touch or overlap, oldest first. */
function unite(ws: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const w of [...ws].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last !== undefined && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else out.push([w[0], w[1]]);
  }
  return out;
}

const seconds = (ms: number): number => Math.round(ms / 1000);

/** The `ci` field of the facts and the windows CI was queued or running in (a window of two ISO instants, joined where they overlap). */
export function ciOf(facts: CiFacts): { value: Ci; windows: Window[] } {
  let runMs = 0;
  let waitMs = 0;
  let redRuns = 0;
  const redNames = new Map<string, number>();
  const spans: Array<[number, number]> = [];
  for (const a of facts.attempts) {
    if (a.jobs.some((j) => j.red)) redRuns += 1;
    for (const j of a.jobs) {
      if (j.red) redNames.set(j.name, (redNames.get(j.name) ?? 0) + 1);
      const wait = time(j.started) - time(j.created);
      if (!j.skipped && !Number.isNaN(wait)) waitMs += Math.max(0, wait);
    }
    // The run's time: from the start of its first job to the end of its last.
    const starts = a.jobs.map((j) => time(j.started)).filter((n) => !Number.isNaN(n));
    const ends = a.jobs.map((j) => time(j.completed)).filter((n) => !Number.isNaN(n));
    if (starts.length > 0 && ends.length > 0) runMs += Math.max(0, Math.max(...ends) - Math.min(...starts));
    const w = windowOf(a);
    if (w !== undefined) spans.push(w);
  }
  const united = unite(spans);
  const names = [...redNames.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([name, failures]) => ({ name, failures }));
  const iso = (n: number): string => new Date(n).toISOString().replace(/\.000Z$/, "Z");
  return {
    value: {
      forge: facts.forge,
      runs: facts.runs,
      reruns: facts.reruns,
      red_runs: redRuns,
      red_jobs: names.reduce((n, x) => n + x.failures, 0),
      red_job_names: names,
      run_seconds: seconds(runMs),
      runner_wait_seconds: seconds(waitMs),
      wall_seconds: seconds(united.reduce((n, w) => n + (w[1] - w[0]), 0)),
    },
    windows: united.map(([a, b]) => [iso(a), iso(b)]),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The file

/** Keeps the reading in the workspace `dir`: both parts, or why the forge gave none at all. Never throws. */
export function keepCiRuns(dir: string, what: CiReading | { unavailable: string }): void {
  try {
    makeDirs(dir);
    writeViaTemp(paths.join(dir, CI_RUNS_FILE), `${JSON.stringify(what)}\n`);
  } catch {
    // The measurement is not what housekeeping is for.
  }
}

/** Whether a part of the file is a field (it names its forge) or the reason there is none. */
const part = (v: unknown): boolean => typeof obj(v)["unavailable"] === "string" || typeof obj(v)["forge"] === "string";

/** The kept reading: both parts, `{ unavailable }`, or undefined when there is no file or it cannot be read. Never throws. */
export function readCiRuns(dir: string): CiReading | { unavailable: string } | undefined {
  try {
    const text = readText(paths.join(dir, CI_RUNS_FILE));
    if (text === undefined) return undefined;
    const v = parse(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
    const o = v as Json;
    if (typeof o["unavailable"] === "string") return { unavailable: o["unavailable"] };
    const windows = Array.isArray(o["windows"]) ? o["windows"].filter((w): w is Window => Array.isArray(w) && w.length === 2 && typeof w[0] === "string" && typeof w[1] === "string") : [];
    if (!part(o["pull_request"]) || !part(o["ci"])) return undefined;
    return { pull_request: o["pull_request"] as CiReading["pull_request"], ci: o["ci"] as CiReading["ci"], windows };
  } catch {
    return undefined;
  }
}
