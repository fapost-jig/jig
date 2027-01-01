// What housekeeping reads of the reviews of a closed task's pull request (core/housekeeping/external-review.ts) when it moves
// the workspace to the trash, and what `jig metrics` then shows: which calls the forge is asked, in which order, with GETs only,
// what is kept in the workspace and when nothing is asked. The parsing of the forge's answers is tested on data in
// metrics-external-review.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeRead } from "../src/core/exec.ts";
import { captureExternalReview } from "../src/core/housekeeping/external-review.ts";
import { readExternalReview } from "../src/core/metrics/external-review.ts";
import { metricsText } from "../src/core/metrics/report.ts";
import { GH_PR, GL_MR, WS, brokenOrigin, capture, exists, hk, landed, metricsOf, missingOf, ok, onGithub, rest, taskRow, world } from "./hk-capture-kit.ts";
import { forge, git, writeFile } from "./kit.ts";
import type { ForgeRule } from "./kit.ts";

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

const BASE = "gh api repos/example/example";
const CALLS = [`${BASE}/pulls/7`, `${BASE}/pulls/7/reviews?per_page=100`, `${BASE}/pulls/7/comments?per_page=100`, `${BASE}/issues/7/events?per_page=100`];

/** The four REST answers about pull request 7; `reviews` replaces the list of reviews. */
const rules = (reviews: ForgeRule["answer"] = ok(REVIEWS)): ForgeRule[] => [
  rest("pulls/7", ok(PR)),
  rest("pulls/7/reviews\\?per_page=100", reviews),
  rest("pulls/7/comments\\?per_page=100", ok(COMMENTS)),
  rest("issues/7/events\\?per_page=100", ok([])),
];

test("GitHub is asked for the pull request, its reviews, comments and events, with GETs only, and the field is kept", async (t) => {
  const dir = landed(t);
  const f = forge(rules());
  await capture(dir, captureExternalReview, f);
  assert.deepEqual(f.calls, CALLS);
  // An argument-shape pin, not a proof of how Git Bash behaves: only reads (a field, an input or a method makes `forgeRead` take the
  // call for a write, which forgets the run's remembered answers), no filter of gh's, and no argument holding both `/` and `:`
  // (MSYS rewrites such an argument under Git Bash, conventions/shell.md).
  for (const call of f.calls) {
    const [, ...args] = call.split(" ");
    assert.ok(forgeRead("gh", args), call);
    for (const arg of args.slice(1)) {
      assert.ok(!["-f", "-F", "--input", "-X", "--jq", "--method"].includes(arg), call);
      assert.ok(!(arg.includes("/") && arg.includes(":")), call);
    }
  }
  assert.deepEqual(readExternalReview(`${dir}/${WS}`), EXPECTED);
  const { task } = await metricsOf(dir);
  assert.deepEqual([task["external_review"], missingOf(task)["external_review"]], [EXPECTED, undefined]);
});

test("a call the forge does not answer is the field unavailable with its first line, and no further call is made", async (t) => {
  const dir = landed(t);
  const f = forge(rules({ code: 1, stderr: "\nHTTP 502\nmore\n" }));
  await capture(dir, captureExternalReview, f);
  assert.deepEqual(readExternalReview(`${dir}/${WS}`), { unavailable: "the forge did not answer: HTTP 502" });
  assert.deepEqual(f.calls, CALLS.slice(0, 2));
  const { task } = await metricsOf(dir);
  assert.deepEqual([task["external_review"], missingOf(task)["external_review"]], [null, "the forge did not answer: HTTP 502"]);
});

test("a forge program that cannot run is kept as the forge not answering", async (t) => {
  const dir = landed(t);
  // The rule throws, so the call rejects, as it does for a program that does not start.
  const cannotStart = (): never => {
    throw new Error("spawn gh ENOENT");
  };
  await capture(dir, captureExternalReview, forge([rest("pulls/7", cannotStart)]));
  assert.deepEqual(readExternalReview(`${dir}/${WS}`), { unavailable: "the forge did not answer: gh: spawn gh ENOENT" });
});

test("a step that throws is kept as the forge not answering, with its first line, and never thrown", async (t) => {
  const dir = landed(t);
  // With no forge the guard asks git for the origin to say why.
  writeFile(dir, ".ai/config.yaml", "forge: auto\n");
  await capture(dir, captureExternalReview, forge(), world("none"), brokenOrigin);
  assert.deepEqual(readExternalReview(`${dir}/${WS}`), { unavailable: "the forge did not answer: git: cannot start" });
});

test("with no forge, another forge than this clone's or no pull request, the forge is not asked", async (t) => {
  const f = forge();
  const none = landed(t);
  writeFile(none, ".ai/config.yaml", "forge: none\n");
  await capture(none, captureExternalReview, f, world("none"));
  assert.deepEqual(readExternalReview(`${none}/${WS}`), { unavailable: "no forge configured (forge: none)" });

  const other = landed(t, GL_MR);
  await capture(other, captureExternalReview, f);
  assert.deepEqual(readExternalReview(`${other}/${WS}`), { unavailable: "the pull request is on gitlab, not on this clone's forge github" });

  const bare = landed(t, null);
  await capture(bare, captureExternalReview, f);
  assert.ok(!exists(bare, `${WS}/external-review`), "no pull request, no file");
  const { task } = await metricsOf(bare);
  assert.equal(missingOf(task)["external_review"], "no pull request is recorded for the task");
  assert.deepEqual(f.calls, []);
});

test("a task whose reviews housekeeping has not read yet says so, and jig metrics does not ask the forge", async (t) => {
  const dir = landed(t, GH_PR);
  // With an origin on GitHub there is a forge that could be asked.
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const { task } = await metricsOf(dir);
  assert.equal(task["live"], true);
  assert.equal(task["external_review"], null);
  assert.equal(missingOf(task)["external_review"], "read from the forge when housekeeping files the closed task");
});

test("GitLab is asked for the merge request and its notes, and the fields come out", async (t) => {
  const dir = landed(t, GL_MR);
  const note = (at: string, who: string, body: string, system: boolean): string => JSON.stringify({ created_at: `2026-12-01T${at}Z`, system, body, author: { username: who } });
  const notes = [note("10:10:00", "alice", "requested changes", true), note("10:20:00", "author", "added 1 commit", true), note("10:30:00", "bob", "approved this merge request", true), note("10:40:00", "bob", "thanks", false)];
  const f = forge([
    { cmd: "glab", match: /^api projects\/example%2Fexample\/merge_requests\/7$/, answer: ok({ created_at: "2026-12-01T10:00:00Z", author: { username: "author" } }) },
    { cmd: "glab", match: /^api --paginate --output ndjson projects\/example%2Fexample\/merge_requests\/7\/notes\?sort=asc&order_by=created_at&per_page=100$/, answer: ok(notes.join("\n")) },
  ]);
  await capture(dir, captureExternalReview, f, world("gitlab"));
  assert.deepEqual(f.calls, [
    "glab api projects/example%2Fexample/merge_requests/7",
    "glab api --paginate --output ndjson projects/example%2Fexample/merge_requests/7/notes?sort=asc&order_by=created_at&per_page=100",
  ]);
  assert.deepEqual(readExternalReview(`${dir}/${WS}`), {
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

test("a housekeeping run reads the reviews of the closed task's pull request before it trashes the workspace, and jig metrics shows the row", async (t) => {
  const dir = landed(t);
  const f = onGithub(dir, rules());
  await hk(dir, f);
  assert.ok(!exists(dir, `${WS}/state`), "the workspace was moved");
  const row = taskRow(dir);
  assert.deepEqual(row["external_review"], EXPECTED);
  assert.equal(missingOf(row)["external_review"], undefined);
  // This pull request answer has no branch: the CI reading says so and does not throw.
  assert.deepEqual([row["ci"], missingOf(row)["ci"]], [null, "the forge gave no usable time or branch for the pull request"]);
  assert.deepEqual(f.calls.filter((c) => c.startsWith("gh api")), CALLS);

  const { data, task } = await metricsOf(dir);
  assert.deepEqual(task["external_review"], EXPECTED);
  assert.match(metricsText(data), /external reviews 2 \(2 rounds\)/);
});

test("a dry run asks the forge nothing about the reviews, writes no file and leaves the workspace", async (t) => {
  const dir = landed(t);
  const f = onGithub(dir, rules());
  await hk(dir, f, ["--dry-run"]);
  assert.deepEqual(f.calls.filter((c) => c.startsWith("gh api")), []);
  assert.ok(!exists(dir, `${WS}/external-review`));
  assert.ok(exists(dir, `${WS}/state`), "the workspace stays");
});
