// What the forge says about the reviews of a task's pull request, made into the `external_review` field of the task
// (core/metrics/external-review.ts): GitHub's four REST answers and GitLab's merge request and notes, rounds, kinds of reviewers,
// the author's own replies left out, a full page refused, and the file housekeeping keeps the reading in.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { EXTERNAL_REVIEW_FILE, externalReviewOf, githubFacts, gitlabFacts, keepExternalReview, readExternalReview } from "../src/core/metrics/external-review.ts";
import type { ExternalReview, ReviewFacts } from "../src/core/metrics/external-review.ts";
import { tmpDir } from "./helpers.ts";

const NO_REVIEW = "nobody but the author reviewed the pull request";
const FULL_PAGE = "the pull request has more reviews, review comments or events than one page Jig reads (100)";

const user = (login: string, type = "User"): { login: string; type: string } => ({ login, type });
const pr = { created_at: "2026-12-01T10:00:00Z", user: user("author") };
const review = (id: number, login: string, state: string, at: string | null, head: string, type = "User"): Record<string, unknown> => ({
  id, user: user(login, type), state, submitted_at: at, commit_id: head,
});
const comment = (id: number, reviewId: number, login: string): Record<string, unknown> => ({ id, pull_request_review_id: reviewId, user: user(login) });
const facts = (f: ReviewFacts | { why: string }): ReviewFacts => {
  assert.ok(!("why" in f), `facts expected, got ${JSON.stringify(f)}`);
  return f;
};

test("changes requested on one head and an approval on the next make two rounds, two reviews and the sum of the comments", () => {
  const reviews = [
    review(1, "alice", "CHANGES_REQUESTED", "2026-12-01T10:20:00Z", "A"),
    // The author's reply in a thread is a COMMENTED review of the author: it is nobody else's review.
    review(2, "author", "COMMENTED", "2026-12-01T10:30:00Z", "A"),
    // A review not submitted yet has no instant.
    review(3, "carol", "PENDING", null, "A"),
    review(4, "bob", "APPROVED", "2026-12-01T11:00:00Z", "B"),
  ];
  const comments = [comment(11, 1, "alice"), comment(12, 1, "alice"), comment(13, 4, "bob"), comment(14, 2, "author")];
  const got = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify(reviews), JSON.stringify(comments), "[]")));
  assert.deepEqual(got.value, {
    forge: "github",
    reviews: 2,
    by_kind: { human: 2, bot: 0 },
    reviewers: [
      { login: "alice", kind: "human", reviews: 1, comments: 2 },
      { login: "bob", kind: "human", reviews: 1, comments: 1 },
    ],
    comments: 3,
    changes_requested: 1,
    approvals: 1,
    rounds: 2,
    first_review_seconds: 1200,
  });
  assert.deepEqual(got.missing, {});
});

test("two reviews of one head are one round", () => {
  const reviews = [review(1, "alice", "COMMENTED", "2026-12-01T10:20:00Z", "A"), review(2, "bob", "APPROVED", "2026-12-01T10:40:00Z", "A")];
  const got = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify(reviews), "[]", "[]")));
  assert.equal((got.value as Record<string, unknown>)["rounds"], 1);
  assert.equal((got.value as Record<string, unknown>)["reviews"], 2);
});

test("a pull request nobody reviewed has no reviews, no rounds, no comments, and no first review with its reason", () => {
  const got = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify([review(1, "author", "COMMENTED", "2026-12-01T10:30:00Z", "A")]), "[]", "[]")));
  assert.deepEqual(got.value, {
    forge: "github", reviews: 0, by_kind: { human: 0, bot: 0 }, reviewers: [], comments: 0, changes_requested: 0, approvals: 0, rounds: 0, first_review_seconds: null,
  });
  assert.deepEqual(got.missing, { "external_review.first_review_seconds": NO_REVIEW });
});

test("a bot and a human are told apart, by the count and in the list of reviewers", () => {
  const bot = "copilot-pull-request-reviewer[bot]";
  const reviews = [review(1, bot, "COMMENTED", "2026-12-01T10:10:00Z", "A", "Bot"), review(2, "alice", "APPROVED", "2026-12-01T10:50:00Z", "A")];
  const comments = [comment(1, 1, bot), comment(2, 1, bot), comment(3, 1, bot)];
  const { value } = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify(reviews), JSON.stringify(comments), "[]")));
  const v = value as Record<string, unknown>;
  assert.deepEqual(v["by_kind"], { human: 1, bot: 1 });
  assert.deepEqual(v["reviewers"], [
    { login: "alice", kind: "human", reviews: 1, comments: 0 },
    { login: bot, kind: "bot", reviews: 1, comments: 3 },
  ]);
  assert.equal(v["comments"], 3);
  assert.equal(v["first_review_seconds"], 600);
});

test("the pull request is open for review from the last ready-for-review event before its first review", () => {
  const events = [
    { event: "labeled", created_at: "2026-12-01T10:02:00Z" },
    { event: "ready_for_review", created_at: "2026-12-01T10:05:00Z" },
    { event: "ready_for_review", created_at: "2026-12-01T10:10:00Z" },
    // After the first review: not the opening.
    { event: "ready_for_review", created_at: "2026-12-01T10:25:00Z" },
  ];
  const reviews = [review(1, "alice", "APPROVED", "2026-12-01T10:20:00Z", "A")];
  const { value } = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify(reviews), "[]", JSON.stringify(events))));
  assert.equal((value as Record<string, unknown>)["first_review_seconds"], 600);
});

test("a dismissed review is a review that is neither an approval nor a request for changes", () => {
  const reviews = [review(1, "alice", "DISMISSED", "2026-12-01T10:20:00Z", "A")];
  const { value } = externalReviewOf(facts(githubFacts(JSON.stringify(pr), JSON.stringify(reviews), "[]", "[]")));
  const v = value as Record<string, unknown>;
  assert.deepEqual([v["reviews"], v["approvals"], v["changes_requested"]], [1, 0, 0]);
});

test("a full page of reviews, of review comments or of events is not a count, it is a reason", () => {
  const many = (n: number, make: (i: number) => Record<string, unknown>): string => JSON.stringify(Array.from({ length: n }, (_, i) => make(i + 1)));
  const reviews = many(100, (i) => review(i, "alice", "COMMENTED", "2026-12-01T10:20:00Z", "A"));
  assert.deepEqual(githubFacts(JSON.stringify(pr), reviews, "[]", "[]"), { why: FULL_PAGE });
  assert.deepEqual(githubFacts(JSON.stringify(pr), "[]", many(100, (i) => comment(i, 1, "alice")), "[]"), { why: FULL_PAGE });
  // A full page of events may have cut off the ready_for_review the wait is counted from.
  assert.deepEqual(githubFacts(JSON.stringify(pr), "[]", "[]", many(100, () => ({ event: "mentioned", created_at: "2026-12-01T10:00:00Z" }))), { why: FULL_PAGE });
  assert.ok(!("why" in githubFacts(JSON.stringify(pr), many(99, (i) => review(i, "alice", "COMMENTED", "2026-12-01T10:20:00Z", "A")), "[]", "[]")));
});

test("an answer that is not JSON is a reason, not a throw", () => {
  const f = githubFacts("<html>", "[]", "[]", "[]");
  assert.ok("why" in f && f.why.length > 0);
  const g = gitlabFacts("{", "");
  assert.ok("why" in g && g.why.length > 0);
});

const mr = JSON.stringify({ created_at: "2026-12-01T10:00:00Z", author: { username: "author" } });
const note = (at: string, who: string, body: string, system: boolean, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ created_at: `2026-12-01T${at}Z`, system, body, author: { username: who, ...extra } });

test("a merge request's approval, request for changes, comments, push and ready note give the same fields", () => {
  const notes = [
    note("10:05:00", "author", "marked this merge request as **ready**", true),
    note("10:10:00", "alice", "please fix this", false),
    note("10:12:00", "alice", "and this", false),
    note("10:15:00", "alice", "requested changes", true),
    note("10:20:00", "author", "added 1 commit\n\n- abc123 fix", true),
    note("10:25:00", "bob", "approved this merge request", true),
    // A withdrawn approval holds the words of one and is none.
    note("10:26:00", "carol", "unapproved this merge request", true),
    // The author's own note is nobody else's review.
    note("10:30:00", "author", "done, thanks", false),
    note("10:35:00", "project_12_bot_x", "automatic review", false),
  ].join("\n");
  const got = externalReviewOf(facts(gitlabFacts(mr, `${notes}\n`)));
  assert.deepEqual(got.value, {
    forge: "gitlab",
    reviews: 4,
    by_kind: { human: 3, bot: 1 },
    reviewers: [
      { login: "alice", kind: "human", reviews: 2, comments: 2 },
      { login: "bob", kind: "human", reviews: 1, comments: 0 },
      { login: "project_12_bot_x", kind: "bot", reviews: 1, comments: 1 },
    ],
    comments: 3,
    changes_requested: 1,
    approvals: 1,
    rounds: 2,
    first_review_seconds: 300,
  });
  assert.deepEqual(got.missing, {});
});

test("a merge request's author flagged as a bot by the forge is a bot, and a merge request without reviews says so", () => {
  const notes = note("10:10:00", "reviewbot", "looks fine", false, { bot: true });
  const { value } = externalReviewOf(facts(gitlabFacts(mr, notes)));
  assert.deepEqual((value as Record<string, unknown>)["by_kind"], { human: 0, bot: 1 });
  const none = externalReviewOf(facts(gitlabFacts(mr, note("10:10:00", "author", "added 2 commits", true))));
  assert.equal((none.value as Record<string, unknown>)["reviews"], 0);
  assert.deepEqual(none.missing, { "external_review.first_review_seconds": NO_REVIEW });
});

test("the file the reading is kept in holds a value or a reason, and is not there until kept", (t) => {
  const dir = tmpDir(t);
  assert.equal(EXTERNAL_REVIEW_FILE, "external-review");
  assert.equal(readExternalReview(dir), undefined);
  const value: ExternalReview = { forge: "github", reviews: 1, by_kind: { human: 1, bot: 0 }, reviewers: [{ login: "alice", kind: "human", reviews: 1, comments: 0 }], comments: 0, changes_requested: 0, approvals: 1, rounds: 1, first_review_seconds: 5 };
  keepExternalReview(path.join(dir, "ws"), value);
  assert.deepEqual(readExternalReview(path.join(dir, "ws")), value);
  keepExternalReview(path.join(dir, "ws"), { unavailable: "the forge did not answer: HTTP 502" });
  assert.deepEqual(readExternalReview(path.join(dir, "ws")), { unavailable: "the forge did not answer: HTTP 502" });
  fs.writeFileSync(path.join(dir, "ws", EXTERNAL_REVIEW_FILE), "{ not json");
  assert.equal(readExternalReview(path.join(dir, "ws")), undefined, "a file that cannot be read is no file");
});
