// What housekeeping reads of the reviews of a closed task's pull request when it moves the workspace to the trash, and what
// `jig metrics` then shows (core/housekeeping/external-review.ts, core/metrics/external-review.ts): `gh` and `glab` answered from a
// table that records every call, the task `landed` of metrics-derive.test.ts given a pull request.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { housekeeping } from "./hk-policy-helpers.ts";
import { tabs, withPrograms } from "./hk-tree-helpers.ts";
import { setConfig } from "./config-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { fixtureTask, installed, PATH_NO_JIG } from "./status-head-helpers.ts";
import { forge, git, jig } from "./task-helpers.ts";
import type { Forge, ForgeRule } from "./task-helpers.ts";
import { storeLines } from "./metrics-helpers.ts";

const GH_PR = "https://github.com/example/example/pull/7";
const GL_MR = "https://gitlab.com/example/example/-/merge_requests/7";
const WS = ".ai/workspace/tasks/landed";

/** The `landed` task of metrics-derive.test.ts (a consolidated task whose branch is merged), with a pull request recorded for it. */
async function landed(t: TestContext, prUrl: string | null): Promise<string> {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T3", "knowledge_consolidated:true", ...(prUrl === null ? [] : [`pr_url:${prUrl}`]));
  return dir;
}

const user = (login: string, type = "User"): Record<string, string> => ({ login, type });
const PR = { created_at: "2026-12-01T10:00:00Z", user: user("author") };
const REVIEWS = [
  { id: 1, user: user("alice"), state: "CHANGES_REQUESTED", submitted_at: "2026-12-01T10:20:00Z", commit_id: "A" },
  { id: 2, user: user("copilot-pull-request-reviewer[bot]", "Bot"), state: "APPROVED", submitted_at: "2026-12-01T11:00:00Z", commit_id: "B" },
];
const COMMENTS = [1, 2, 3].map((id) => ({ id, pull_request_review_id: 1, user: user("alice") }));
const EXPECTED = {
  forge: "github",
  reviews: 2,
  by_kind: { human: 1, bot: 1 },
  reviewers: [
    { login: "alice", kind: "human", reviews: 1, comments: 3 },
    { login: "copilot-pull-request-reviewer[bot]", kind: "bot", reviews: 1, comments: 0 },
  ],
  comments: 3,
  changes_requested: 1,
  approvals: 1,
  rounds: 2,
  first_review_seconds: 1200,
};

/** GitHub as the project's forge with `landed`'s pull request merged, and the four REST answers of the review of pull request 7. */
function onGithub(t: TestContext, dir: string, reviews: ForgeRule["answer"] = { code: 0, stdout: JSON.stringify(REVIEWS) }): { f: Forge; env: Record<string, string> } {
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const rest = (suffix: string, answer: ForgeRule["answer"]): ForgeRule => ({ cmd: "gh", match: new RegExp(`^api repos/example/example/${suffix}$`), answer });
  const f = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    rest("pulls/7", { code: 0, stdout: JSON.stringify(PR) }),
    rest("pulls/7/reviews\\?per_page=100", reviews),
    rest("pulls/7/comments\\?per_page=100", { code: 0, stdout: JSON.stringify(COMMENTS) }),
    rest("issues/7/events\\?per_page=100", { code: 0, stdout: "[]" }),
    { cmd: "gh", match: /^pr list/, answer: { code: 0, stdout: `${tabs("ff-merged", "main", "MERGED", "abc", GH_PR)}\n` } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);
  return { f, env: withPrograms(t) };
}

/** The calls of the reading of the reviews: the `api` calls but those of the CI reading (core/housekeeping/ci-runs.ts, hk-ci-runs.test.ts). */
const reviewCalls = (f: Forge): string[] => f.calls.filter((c) => /^(gh api|glab api)/.test(c) && !/\/actions\/|\/pipelines/.test(c));

/** `jig metrics --json --task landed`: the task, asked of a forge that answers nothing (the call is refused when it asks). */
async function metrics(dir: string): Promise<Record<string, unknown>> {
  const silent = forge([]);
  const out = JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { forge: silent, env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } };
  assert.deepEqual(silent.calls, [], "jig metrics does not ask the forge");
  return out.data.tasks[0] as Record<string, unknown>;
}

const taskRow = (dir: string): Record<string, unknown> => storeLines(dir).find((l) => l.kind === "task") as Record<string, unknown>;
const missingOf = (task: Record<string, unknown>): Record<string, string> => task["missing"] as Record<string, string>;

test("housekeeping reads the reviews of the pull request when it files the closed task, and jig metrics shows them", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")), "the workspace was moved");
  assert.deepEqual(taskRow(dir)["external_review"], EXPECTED);
  assert.equal(missingOf(taskRow(dir))["external_review"], undefined);

  // The stub answers the pull request without a branch and every other call with nothing: the CI reading says so and does not throw.
  assert.equal(taskRow(dir)["ci"], null);
  assert.equal(missingOf(taskRow(dir))["ci"], "the forge gave no usable time or branch for the pull request");

  const calls = reviewCalls(f);
  assert.deepEqual(calls, [
    "gh api repos/example/example/pulls/7",
    "gh api repos/example/example/pulls/7/reviews?per_page=100",
    "gh api repos/example/example/pulls/7/comments?per_page=100",
    "gh api repos/example/example/issues/7/events?per_page=100",
  ]);
  // An argument-shape pin, not a proof of how Git Bash behaves: only reads (a field, an input or a method makes `forgeRead` take the
  // call for a write, which forgets the run's remembered answers), no filter of gh's, and no argument holding both `/` and `:`
  // (MSYS rewrites such an argument under Git Bash, conventions/shell.md).
  for (const call of calls) {
    for (const arg of call.split(" ").slice(1)) {
      assert.ok(!["-f", "-F", "--input", "-X", "--jq", "--method"].includes(arg), call);
      assert.ok(!(arg.includes("/") && arg.includes(":")), call);
    }
  }

  const task = await metrics(dir);
  assert.deepEqual(task["external_review"], EXPECTED);
  const text = (await jig(dir, ["metrics", "--task", "landed"], { forge: forge([]), env: { PATH: PATH_NO_JIG } })).out;
  assert.match(text, /external reviews 2 \(2 rounds\)/);
});

test("a forge that does not answer leaves the field null with the reason, and the workspace still goes to the trash", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir, { code: 1, stderr: "\nHTTP 502\nmore\n" });
  await housekeeping(dir, [], { forge: f, env });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")), "the workspace was moved");
  assert.equal(taskRow(dir)["external_review"], null);
  assert.equal(missingOf(taskRow(dir))["external_review"], "the forge did not answer: HTTP 502");
  assert.equal((await metrics(dir))["external_review"], null);
});

test("with no forge the field is null with the reason and the forge is not asked", async (t) => {
  const dir = await landed(t, GH_PR);
  const f = forge([]);
  await housekeeping(dir, [], { forge: f, env: { PATH: PATH_NO_JIG } });
  assert.ok(!fs.existsSync(path.join(dir, WS, "state")));
  assert.deepEqual(f.calls, []);
  assert.equal(taskRow(dir)["external_review"], null);
  assert.equal(missingOf(taskRow(dir))["external_review"], "no forge configured (forge: none)");
});

test("a pull request of another forge than this clone's is not asked about", async (t) => {
  const dir = await landed(t, GL_MR);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, [], { forge: f, env });
  assert.deepEqual(reviewCalls(f), []);
  assert.equal(taskRow(dir)["external_review"], null);
  assert.equal(missingOf(taskRow(dir))["external_review"], "the pull request is on gitlab, not on this clone's forge github");
});

test("a task with no pull request has no file and is not asked about", async (t) => {
  const dir = await landed(t, null);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, [], { forge: f, env });
  assert.deepEqual(reviewCalls(f), []);
  assert.equal(taskRow(dir)["external_review"], null);
  assert.equal(missingOf(taskRow(dir))["external_review"], "no pull request is recorded for the task");
});

test("GitLab is asked for the merge request and its notes, and the fields come out", async (t) => {
  const dir = await landed(t, GL_MR);
  setConfig(dir, "forge", "gitlab");
  git(dir, "remote", "add", "origin", "https://gitlab.com/example/example.git");
  const note = (at: string, who: string, body: string, system: boolean): string => JSON.stringify({ created_at: `2026-12-01T${at}Z`, system, body, author: { username: who } });
  const f = forge([
    { cmd: "glab", match: /^auth/, answer: { code: 0 } },
    { cmd: "glab", match: /^api projects\/:id\/merge_requests\/7$/, answer: { code: 0, stdout: JSON.stringify({ created_at: "2026-12-01T10:00:00Z", author: { username: "author" } }) } },
    {
      cmd: "glab",
      match: /^api --paginate --output ndjson projects\/:id\/merge_requests\/7\/notes\?sort=asc&order_by=created_at&per_page=100$/,
      answer: { code: 0, stdout: [note("10:10:00", "alice", "requested changes", true), note("10:20:00", "author", "added 1 commit", true), note("10:30:00", "bob", "approved this merge request", true), note("10:40:00", "bob", "thanks", false)].join("\n") },
    },
    { cmd: "glab", match: /^mr list/, answer: { code: 0, stdout: `[{"iid":7,"source_branch":"ff-merged","target_branch":"main","state":"merged","sha":"abc","web_url":"${GL_MR}"}]\n` } },
    { cmd: "glab", match: /^/, answer: { code: 0 } },
  ]);
  await housekeeping(dir, [], { forge: f, env: withPrograms(t) });
  assert.deepEqual(reviewCalls(f), [
    "glab api projects/:id/merge_requests/7",
    "glab api --paginate --output ndjson projects/:id/merge_requests/7/notes?sort=asc&order_by=created_at&per_page=100",
  ]);
  assert.deepEqual(taskRow(dir)["external_review"], {
    forge: "gitlab",
    reviews: 3,
    by_kind: { human: 3, bot: 0 },
    reviewers: [
      { login: "alice", kind: "human", reviews: 1, comments: 0 },
      { login: "bob", kind: "human", reviews: 2, comments: 1 },
    ],
    comments: 1,
    changes_requested: 1,
    approvals: 1,
    rounds: 2,
    first_review_seconds: 600,
  });
});

test("a dry run asks the forge nothing about the reviews and writes no file", async (t) => {
  const dir = await landed(t, GH_PR);
  const { f, env } = onGithub(t, dir);
  await housekeeping(dir, ["--dry-run"], { forge: f, env });
  assert.deepEqual(reviewCalls(f), []);
  assert.ok(!fs.existsSync(path.join(dir, WS, "external-review")));
  assert.ok(fs.existsSync(path.join(dir, WS, "state")), "the workspace stays");
});

test("a live task is not asked about: its field is null until housekeeping files it", async (t) => {
  const dir = await landed(t, GH_PR);
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const task = await metrics(dir);
  assert.equal(task["live"], true);
  assert.equal(task["external_review"], null);
  assert.equal(missingOf(task)["external_review"], "read from the forge when housekeeping files the closed task");
});
