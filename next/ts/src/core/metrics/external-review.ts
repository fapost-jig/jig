// What the forge says about the reviews of a task's pull request, made into the task's `external_review` field: who reviewed it
// (a person or a bot), how many reviews and inline comments, how many asked for changes or approved, how many rounds of "review,
// then a push" it took, and how long it waited for its first review. The forge's answers are read once, when housekeeping files the
// closed task (core/housekeeping/external-review.ts), and kept in the task's workspace as the `external-review` file, which
// `deriveTask` reads: `jig metrics` itself never asks the forge. The functions here are pure but for that file. A fact the forge
// did not give is `null` with its reason, never 0; the author's own replies in a thread are not a review of the pull request.

import { paths } from "../os/paths.ts";
import { makeDirs, writeViaTemp } from "../storage/files.ts";
import { readText } from "../storage/taskfiles.ts";

/** The workspace file that keeps the reading: JSON, the field itself or `{"unavailable": "<why>"}`. */
export const EXTERNAL_REVIEW_FILE = "external-review";

/** One review of someone but the author, the same on both forges. `head` is the revision reviewed, null when the forge did not say. */
export interface ReviewEvent {
  at: string;
  author: string;
  bot: boolean;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  comments: number;
  head: string | null;
}

/** What one pull request or merge request holds of reviews: when it was opened for review, and each review. */
export interface ReviewFacts {
  forge: "github" | "gitlab";
  author: string;
  opened: string;
  reviews: ReviewEvent[];
}

/** The `external_review` field of a task. */
export type ExternalReview = {
  forge: "github" | "gitlab";
  reviews: number;
  by_kind: { human: number; bot: number };
  reviewers: Array<{ login: string; kind: "human" | "bot"; reviews: number; comments: number }>;
  comments: number;
  changes_requested: number;
  approvals: number;
  rounds: number;
  first_review_seconds: number | null;
};

/** The most one page of the forge's REST answers holds; a full page may be cut short. */
const PAGE = 100;
const FULL_PAGE = `the pull request has more reviews, review comments or events than one page Jig reads (${PAGE})`;
const NOT_JSON = "the forge's answer was not JSON Jig can read";
const NO_REVIEW = "nobody but the author reviewed the pull request";

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const time = (s: string): number => Date.parse(s);

/** A forge's JSON text as a value; undefined when it is not JSON. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** GitHub's four REST answers (the pull request, its reviews, its review comments, its issue events) as facts, or why they are not. */
export function githubFacts(prText: string, reviewsText: string, commentsText: string, eventsText: string): ReviewFacts | { why: string } {
  const pr = parse(prText);
  const reviews = parse(reviewsText);
  const comments = parse(commentsText);
  const events = parse(eventsText);
  if (pr === undefined || !Array.isArray(reviews) || !Array.isArray(comments) || !Array.isArray(events)) return { why: NOT_JSON };
  // A full page of events may have cut off the `ready_for_review` the wait is counted from.
  if (reviews.length >= PAGE || comments.length >= PAGE || events.length >= PAGE) return { why: FULL_PAGE };
  const author = str(obj(obj(pr)["user"])["login"]);
  const created = str(obj(pr)["created_at"]);
  const given = list(comments).filter((c) => str(obj(c["user"])["login"]) !== author);
  const out: ReviewEvent[] = [];
  for (const r of list(reviews)) {
    const at = str(r["submitted_at"]);
    const login = str(obj(r["user"])["login"]);
    const state = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed" }[str(r["state"])] as ReviewEvent["state"] | undefined;
    // A review not submitted yet (PENDING) has no instant, and the author's replies in a thread are COMMENTED reviews of the author.
    if (at === "" || state === undefined || login === "" || login === author) continue;
    out.push({
      at,
      author: login,
      bot: str(obj(r["user"])["type"]) === "Bot",
      state,
      comments: given.filter((c) => c["pull_request_review_id"] === r["id"]).length,
      head: str(r["commit_id"]) || null,
    });
  }
  return { forge: "github", author, opened: openedAt(created, list(events).filter((e) => str(e["event"]) === "ready_for_review").map((e) => str(e["created_at"])), out), reviews: out };
}

/** The instant the pull request was open for review: the last ready instant at or before the first review, else its creation. */
function openedAt(created: string, ready: readonly string[], reviews: readonly ReviewEvent[]): string {
  const first = Math.min(...reviews.map((r) => time(r.at)));
  const before = ready.filter((r) => !Number.isNaN(time(r)) && (reviews.length === 0 || time(r) <= first)).sort((a, b) => time(a) - time(b));
  return before[before.length - 1] ?? created;
}

/** A merge request and its notes (one JSON object a line, oldest first) as facts, or why they are not. */
export function gitlabFacts(mrText: string, notesText: string): ReviewFacts | { why: string } {
  const mr = parse(mrText);
  if (mr === undefined) return { why: NOT_JSON };
  const notes: Json[] = [];
  for (const line of notesText.split("\n")) {
    if (line.trim() === "") continue;
    const n = parse(line);
    if (n === undefined) return { why: NOT_JSON };
    notes.push(obj(n));
  }
  notes.sort((a, b) => time(str(a["created_at"])) - time(str(b["created_at"])));
  const author = str(obj(obj(mr)["author"])["username"]);
  const out: ReviewEvent[] = [];
  const ready: string[] = [];
  let head = 0;
  for (const n of notes) {
    const at = str(n["created_at"]);
    const body = str(n["body"]);
    const who = obj(n["author"]);
    const login = str(who["username"]);
    const bot = who["bot"] === true || /^(project|group)_[0-9]+_bot/.test(login);
    const event = (state: ReviewEvent["state"], comments: number): ReviewEvent => ({ at, author: login, bot, state, comments, head: String(head) });
    if (n["system"] === true) {
      if (body.startsWith("added ") && body.includes("commit")) head += 1;
      else if (body.includes("marked this merge request as **ready**") || body.includes("as ready")) ready.push(at);
      // By the note's start: "unapproved this merge request" holds the words of an approval.
      else if (login !== author && login !== "" && body.startsWith("approved this merge request")) out.push(event("approved", 0));
      else if (login !== author && login !== "" && body.startsWith("requested changes")) out.push(event("changes_requested", 0));
      continue;
    }
    if (login === "" || login === author) continue;
    // A run of notes of one person on one revision is one review.
    const last = out[out.length - 1];
    if (last !== undefined && last.state === "commented" && last.author === login && last.head === String(head)) last.comments += 1;
    else out.push(event("commented", 1));
  }
  return { forge: "gitlab", author, opened: openedAt(str(obj(mr)["created_at"]), ready, out), reviews: out };
}

/** The field of facts, and the reasons for what it does not hold (keyed as the task's `missing`). */
export function externalReviewOf(facts: ReviewFacts): { value: ExternalReview; missing: Record<string, string> } {
  const sorted = facts.reviews.map((r, i) => ({ r, i })).sort((a, b) => time(a.r.at) - time(b.r.at) || a.i - b.i).map((x) => x.r);
  const byLogin = new Map<string, { login: string; kind: "human" | "bot"; reviews: number; comments: number }>();
  let rounds = 0;
  let head: string | null | undefined;
  for (const r of sorted) {
    const mine = byLogin.get(r.author) ?? { login: r.author, kind: r.bot ? "bot" : "human", reviews: 0, comments: 0 };
    mine.reviews += 1;
    mine.comments += r.comments;
    byLogin.set(r.author, mine);
    // A review of another revision than the last one reviewed starts the next round; one that names none inherits.
    if (rounds === 0) rounds = 1;
    else if (r.head !== null && head !== undefined && head !== null && r.head !== head) rounds += 1;
    if (r.head !== null) head = r.head;
  }
  const first = sorted[0];
  const firstSeconds = first === undefined ? null : Math.max(0, Math.floor((time(first.at) - time(facts.opened)) / 1000));
  const reviewers = [...byLogin.values()].sort((a, b) => (a.login < b.login ? -1 : a.login > b.login ? 1 : 0));
  const value: ExternalReview = {
    forge: facts.forge,
    reviews: sorted.length,
    by_kind: { human: sorted.filter((r) => !r.bot).length, bot: sorted.filter((r) => r.bot).length },
    reviewers,
    comments: sorted.reduce((n, r) => n + r.comments, 0),
    changes_requested: sorted.filter((r) => r.state === "changes_requested").length,
    approvals: sorted.filter((r) => r.state === "approved").length,
    rounds,
    first_review_seconds: firstSeconds !== null && Number.isNaN(firstSeconds) ? null : firstSeconds,
  };
  const why = firstReviewWhy(value);
  return { value, missing: why === null ? {} : { "external_review.first_review_seconds": why } };
}

/** Why a reading's `first_review_seconds` is null, or null when it is not: the one place that says it, for the reading and for `deriveTask`. */
export function firstReviewWhy(value: ExternalReview): string | null {
  if (value.first_review_seconds !== null) return null;
  return value.reviews === 0 ? NO_REVIEW : "the forge gave no usable time for the pull request or its first review";
}

/** Keeps the reading in the workspace `dir`: the field, or why the forge gave none. Never throws. */
export function keepExternalReview(dir: string, what: ExternalReview | { unavailable: string }): void {
  try {
    makeDirs(dir);
    writeViaTemp(paths.join(dir, EXTERNAL_REVIEW_FILE), `${JSON.stringify(what)}\n`);
  } catch {
    // The measurement is not what housekeeping is for.
  }
}

/** The kept reading: the field, `{ unavailable }`, or undefined when there is no file or it cannot be read. */
export function readExternalReview(dir: string): ExternalReview | { unavailable: string } | undefined {
  const text = readText(paths.join(dir, EXTERNAL_REVIEW_FILE));
  if (text === undefined) return undefined;
  const v = parse(text);
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Json;
  if (typeof o["unavailable"] === "string") return { unavailable: o["unavailable"] };
  return typeof o["forge"] === "string" && typeof o["reviews"] === "number" ? (o as unknown as ExternalReview) : undefined;
}
