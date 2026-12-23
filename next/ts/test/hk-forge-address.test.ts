// Which forge host and project the readers of a closed task's pull request ask (core/housekeeping/external-review.ts, ci-runs.ts):
// a self-hosted GitHub by --hostname, a GitLab project by the address's own path, another host not at all; and which calls the
// two lists of workflow runs cost.

import assert from "node:assert/strict";
import { test } from "node:test";
import { captureCiRuns } from "../src/core/housekeeping/ci-runs.ts";
import { captureExternalReview } from "../src/core/housekeeping/external-review.ts";
import { readCiRuns } from "../src/core/metrics/ci-runs.ts";
import { readExternalReview } from "../src/core/metrics/external-review.ts";
import { WS, capture, day, landed, ok, world } from "./hk-capture-kit.ts";
import { forge, git } from "./kit.ts";
import type { CoreCtxOpts, Forge, ForgeRule, TestCtx } from "./kit.ts";

const HOST = "code.corp.com";
const PR_URL = `https://${HOST}/example/example/pull/7`;
const PR = { created_at: day("10:00:00"), merged_at: day("12:00:00"), closed_at: day("12:00:00"), user: { login: "author", type: "User" }, head: { ref: "task/ci", repo: { full_name: "example/example" } } };
const run = (id: number, workflow: number, sha: string, at: string): Record<string, unknown> => ({ id, run_attempt: 1, pull_requests: [], workflow_id: workflow, head_sha: sha, created_at: day(at) });
const list = (...rs: Array<Record<string, unknown>>): string => JSON.stringify({ total_count: rs.length, workflow_runs: rs });
const JOBS = JSON.stringify({ total_count: 1, jobs: [{ name: "t", run_attempt: 1, created_at: day("10:05:00"), started_at: day("10:05:10"), completed_at: day("10:06:00"), conclusion: "success" }] });

/** A GitHub on `HOST` (github.com: no `--hostname`) that holds pull request 7: one workflow on pull_request, one on push. */
function github(host: string, over: { push?: ForgeRule["answer"] } = {}): Forge {
  const base = host === "github.com" ? "api repos/example/example/" : `api --hostname ${host} repos/example/example/`;
  const at = (path: string, answer: ForgeRule["answer"]): ForgeRule => ({ cmd: "gh", match: new RegExp(`^${base.replaceAll(".", "\\.")}${path}`), answer });
  return forge([
    // gh holds no account for the host: the clone's own is asked for nothing more.
    { cmd: "gh", match: /^auth status/, answer: { code: 1 } },
    at("pulls/7$", ok(PR)),
    at("pulls/7/reviews\\?", ok([])),
    at("pulls/7/comments\\?", ok([])),
    at("issues/7/events\\?", ok([])),
    at("actions/runs\\?.*event=pull_request", ok(list(run(1, 1, "c1", "10:05:00")))),
    at("actions/runs\\?.*event=push", over.push ?? ok(list(run(2, 1, "c1", "09:59:58"), run(3, 2, "c1", "10:05:00")))),
    at("pulls/7/commits\\?", ok([{ sha: "c1" }])),
    at("actions/runs/[0-9]+/jobs\\?", ok(JOBS)),
  ]);
}

/** Both readers on the closed task of a fresh copy whose origin is `origin`; the `gh api` calls made. */
async function both(t: TestCtx, f: Forge, origin: string | null, prUrl: string, opts: CoreCtxOpts = {}): Promise<{ review: unknown; ci: ReturnType<typeof readCiRuns>; calls: string[] }> {
  const dir = landed(t, prUrl);
  if (origin !== null) git(dir, "remote", "add", "origin", origin);
  await capture(dir, captureExternalReview, f, world("github"), opts);
  await capture(dir, captureCiRuns, f, world("github"), opts);
  return { review: readExternalReview(`${dir}/${WS}`), ci: readCiRuns(`${dir}/${WS}`), calls: f.calls.filter((c) => c.startsWith("gh api")) };
}

const runsOf = (ci: ReturnType<typeof readCiRuns>): unknown => (ci !== undefined && !("unavailable" in ci) && "runs" in ci.ci ? ci.ci.runs : ci);

test("a self-hosted GitHub on origin's host is read, every call sent to that host, the workflow of each event counted once", async (t) => {
  const got = await both(t, github(HOST), `https://${HOST}/example/example.git`, PR_URL);
  assert.equal((got.review as { forge?: string }).forge, "github", JSON.stringify(got.review));
  assert.equal(runsOf(got.ci), 2);
  assert.ok(got.calls.length > 0 && got.calls.every((c) => c.startsWith(`gh api --hostname ${HOST} repos/`)), got.calls.join("\n"));
  // The only push run made before the opening repeats a pull_request run, so the pull request's commits are not asked for.
  assert.ok(!got.calls.some((c) => c.includes("/commits")), got.calls.join("\n"));
});

test("an SSH alias of origin that reaches the pull request's host is read", async (t) => {
  const alias: CoreCtxOpts = { wrapExec: (inner) => (cmd, args, o) => (cmd === "ssh" ? Promise.resolve({ code: 0, stdout: Buffer.from(`hostname ${HOST}\n`), stderr: Buffer.from("") }) : inner(cmd, args, o)) };
  const got = await both(t, github(HOST), "git@work:example/example.git", PR_URL, alias);
  assert.equal(runsOf(got.ci), 2);
});

test("a pull request on another host than origin's is not asked about, and the reason names both hosts", async (t) => {
  const got = await both(t, github(HOST), "https://git.corp.com/example/example.git", PR_URL);
  const why = { unavailable: `the pull request is on ${HOST}, not on origin's host git.corp.com` };
  assert.deepEqual([got.review, got.ci, got.calls], [why, why, []]);
});

test("a push list the forge does not give leaves ci null with its reason, not a count of the other list", async (t) => {
  const got = await both(t, github("github.com", { push: { code: 1, stderr: "HTTP 502" } }), null, "https://github.com/example/example/pull/7");
  assert.ok(got.ci !== undefined && !("unavailable" in got.ci));
  assert.deepEqual(got.ci.ci, { unavailable: "the forge did not answer: HTTP 502" });
  assert.ok(!got.calls.some((c) => c.includes("/jobs")), got.calls.join("\n"));
});

test("GitLab reads the project the merge request's address names, not origin's: the merge request, its notes, pipelines and jobs", async (t) => {
  const dir = landed(t, "https://gitlab.com/other/group/proj/-/merge_requests/7");
  const project = "projects/other%2Fgroup%2Fproj";
  const glab = (path: string, stdout: string): ForgeRule => ({ cmd: "glab", match: new RegExp(`${path}$`), answer: ok(stdout) });
  const f = forge([
    glab("/merge_requests/7", JSON.stringify({ created_at: day("10:00:00"), merged_at: day("12:00:00"), author: { username: "author" } })),
    glab("/notes\\?.*", ""),
    glab("/pipelines\\?per_page=100", JSON.stringify({ id: 31, sha: "a", created_at: day("10:00:00") })),
    glab("/pipelines/31/jobs\\?include_retried=true&per_page=100", ""),
  ]);
  await capture(dir, captureExternalReview, f, world("gitlab"));
  await capture(dir, captureCiRuns, f, world("gitlab"));
  assert.deepEqual(f.calls, [
    `glab api ${project}/merge_requests/7`,
    `glab api --paginate --output ndjson ${project}/merge_requests/7/notes?sort=asc&order_by=created_at&per_page=100`,
    `glab api ${project}/merge_requests/7`,
    `glab api --paginate --output ndjson ${project}/merge_requests/7/pipelines?per_page=100`,
    `glab api --paginate --output ndjson ${project}/pipelines/31/jobs?include_retried=true&per_page=100`,
  ]);
});

test("GitLab reads origin's own merge request as glab's :id, both readers, once origin names the project", async (t) => {
  const dir = landed(t, "https://gitlab.com/example/example/-/merge_requests/7");
  git(dir, "remote", "add", "origin", "https://gitlab.com/example/example.git");
  const glab = (path: string, stdout: string): ForgeRule => ({ cmd: "glab", match: new RegExp(`${path}$`), answer: ok(stdout) });
  const f = forge([
    glab("/merge_requests/7", JSON.stringify({ created_at: day("10:00:00"), merged_at: day("12:00:00"), author: { username: "author" } })),
    glab("/notes\\?.*", ""),
    glab("/pipelines\\?per_page=100", JSON.stringify({ id: 31, sha: "a", created_at: day("10:00:00") })),
    glab("/pipelines/31/jobs\\?include_retried=true&per_page=100", ""),
  ]);
  await capture(dir, captureExternalReview, f, world("gitlab"));
  await capture(dir, captureCiRuns, f, world("gitlab"));
  assert.ok(f.calls.length === 5 && f.calls.every((c) => c.includes(" projects/:id/")), f.calls.join("\n"));
});
