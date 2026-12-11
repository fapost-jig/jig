// `jig pr followup` and the follow-up draft end to end on GitHub: the earlier review read back from the forge's markers,
// the head it reviewed kept (or said to be gone), each open thread answered once, new comments only on lines the author
// added since. Moved from tests/pr.t.sh (task bash-tests-to-ts-3); the forge is the fake of pr-world.ts. Rests on
// adr-20261110-a-follow-up-answers-its-own-threads. The merge base a follow-up measures the earlier head from is held by
// pr-fetch.test.ts ("followup measures the earlier head's merge base as GitHub does" and its neighbours).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contains, hashOf, lacks, PR_URL, PrWorld } from "./pr-world.ts";


/**
 * The project path a `<label>: git -C <path> ...` line of `out` names, once it is held to be the clone itself: the port
 * prints the root as it found it, which on Windows may be spelt with forward slashes, so the test compares the resolved
 * directories rather than the spelling.
 */
function gitC(out: string, label: string, clone: string): string {
  const m = new RegExp(`^${label}: git -C (.+?) (?:diff|range-diff) `, "m").exec(out);
  assert.ok(m !== null, `no ${label} line in:\n${out}`);
  const named = m[1] as string;
  assert.equal(fs.realpathSync.native(named), fs.realpathSync.native(clone), `the ${label} line names another directory`);
  return named;
}

/** `_pr_fix`: the author pushes a fix on top of pull request 7's head: `text` becomes line 2 of feature.txt. */
function fix(w: PrWorld, text: string, files = "F\tadded\t2\t1\nN\tfeature.txt\nH\t@@ -0,0 +1,2 @@\nF\tremoved\t1\t1\nN\told.txt\nH\t@@ -1 +0,0 @@\n"): void {
  const author = path.join(w.top, "author");
  if (!fs.existsSync(author)) w.g("clone", "-q", w.origin, author);
  w.git(author, "fetch", "-q", "origin", "refs/pull/7/head");
  w.git(author, "checkout", "-q", "FETCH_HEAD");
  fs.writeFileSync(path.join(author, "feature.txt"), `new\n${text}\n`);
  w.git(author, "add", "feature.txt");
  w.git(author, "commit", "-q", "-m", "fix");
  w.git(author, "push", "-q", "-f", "origin", "HEAD:refs/pull/7/head");
  w.setApi({ head: w.gitOrigin("rev-parse", "refs/pull/7/head"), base: w.rev("main") });
  w.files.set("files", files);
}

/** `_pr_earlier`: what GitHub holds of alice's first review of `head`, as the filters of followup print it, and bob's marker. */
function earlier(w: PrWorld, head: string): void {
  w.files.set("reviews.fu", `S\t9001\talice\tid=h0 head=${head} part=0\t2026-11-01T10:00:00Z\t${PR_URL}#pullrequestreview-9001\nB\tReads well.\nB\t\nB\t<!-- jig-pr-review id=h0 head=${head} part=0 -->\n`);
  w.files.set(
    "comments.fu",
    [
      `C\t11\talice\tid=h0 head=${head} part=1\t2026-11-01T10:00:00Z\tnull\t1\tRIGHT\tnull\t${PR_URL}#discussion_r11\tfeature.txt`,
      `B\tSay why.\nB\t\nB\t<!-- jig-pr-review id=h0 head=${head} part=1 -->`,
      `C\t12\talice\tid=h0 head=${head} part=2\t2026-11-01T10:00:01Z\tnull\t1\tLEFT\tnull\t${PR_URL}#discussion_r12\told.txt`,
      `B\tGone?\nB\t<!-- jig-pr-review id=h0 head=${head} part=2 -->`,
      `C\t13\tbob\tid=h9 head=${head} part=1\t2026-11-02T10:00:00Z\tnull\t1\tRIGHT\tnull\t${PR_URL}#discussion_r13\tfeature.txt`,
      "B\tNot alice.",
    ].join("\n") + "\n",
  );
}

async function fetch(w: PrWorld): Promise<void> {
  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
}

test("followup reads the earlier review back, answers each thread, posts the replies after the review and counts the answered ones next time", async (t) => {
  const w = PrWorld.github(t);
  await fetch(w);
  const old = w.rev("refs/jig/pr/7/head");
  earlier(w, old);
  fix(w, "fixed");
  await fetch(w);
  const head = w.rev("refs/jig/pr/7/head");
  let r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `follows: ${old} (the head alice reviewed last)`);
  contains(r.out, "reviewed: in this clone, kept at refs/jig/pr/7/reviewed");
  contains(r.out, `interdiff: git -C ${gitC(r.out, "interdiff", w.clone)} diff ${old} ${head}`);
  contains(r.out, "threads: 2 to answer");
  contains(r.out, `=== thread 1 R1 feature.txt\n${PR_URL}#discussion_r11\nSay why.`);
  contains(r.out, "=== thread 2 L1 old.txt");
  contains(r.out, "=== earlier summary\nReads well.");
  lacks(r.out, "Not alice");
  lacks(r.out, "jig-pr-review id=");
  assert.equal(w.rev("refs/jig/pr/7/reviewed"), old);
  const followup = fs.readFileSync(path.join(w.state(), "followup"), "utf8");
  contains(followup, "thread: 1 11 R1 feature.txt");
  contains(followup, "thread: 2 12 L1 old.txt");

  // The draft: a reply to each thread, and a new comment on the line the fix added.
  const file = w.writeDraft([
    "jig-pr-draft: 1", `url: ${PR_URL}`, `head: ${head}`, `follows: ${old}`, "login: alice", "language: en", "",
    "=== summary", "Better.", "", "=== comment R2 feature.txt", "And this line?", "",
    "=== reply 1 fixed", "Fixed: the line says why now.", "", "=== reply 2 open", "Still open: old.txt is still gone.",
  ]);
  r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 0, r.all);
  r = await w.jig(["pr", "comments", "check", "7"]);
  assert.equal(r.code, 0, r.all);
  const h = hashOf(r.out);
  contains(r.out, `head: ${head}\nfollows: ${old}\nlogin: alice\nevent: COMMENT`);
  contains(r.out, "=== comment R2 feature.txt\nAnd this line?");
  contains(r.out, `=== reply 1 fixed R1 feature.txt, thread 11\nFixed: the line says why now.\n\n<!-- jig-pr-review id=${h} head=${head} part=2 verdict=fixed -->`);
  contains(r.out, "=== reply 2 open L1 old.txt, thread 12");
  contains(r.out, "part=3 verdict=open -->");
  // The review is the summary and the new comment; the replies go after it.
  const payload = fs.readFileSync(path.join(w.state(), "payload.json"), "utf8");
  JSON.parse(payload);
  lacks(payload, "Still open");
  w.landed.set("reviews", `9101\talice\tid=${h} head=${head} part=0\t${PR_URL}#pullrequestreview-9101\n`);
  w.landed.set(
    "comments",
    [
      `21\talice\tid=${h} head=${head} part=1\t2\tRIGHT\tnull\tnull\t${PR_URL}#discussion_r21\tfeature.txt`,
      `9002\talice\tid=${h} head=${head} part=2 verdict=fixed\t1\tRIGHT\tnull\t11\t${PR_URL}#discussion_r22\tfeature.txt`,
      `9003\talice\tid=${h} head=${head} part=3 verdict=open\t1\tLEFT\tnull\t12\t${PR_URL}#discussion_r23\told.txt`,
    ].join("\n") + "\n",
  );
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "landed: summary");
  contains(r.out, "landed: comment R2 feature.txt at RIGHT 2 feature.txt");
  contains(r.out, "landed: reply 1 fixed R1 feature.txt, thread 11 at thread 11");
  contains(r.out, "landed: reply 2 open L1 old.txt, thread 12 at thread 12");
  assert.equal(w.npost, 3);
  assert.ok(w.calls.some((c) => c.includes("--method POST repos/acme/widget/pulls/7/comments/11/replies --input")));
  assert.ok(w.calls.some((c) => c.includes("--method POST repos/acme/widget/pulls/7/comments/12/replies --input")));
  JSON.parse(w.posted.get("2.replies") as string);
  contains(w.posted.get("2.replies") as string, "verdict=fixed -->");
  contains(w.posted.get("3.replies") as string, "Still open");
  contains(fs.readFileSync(path.join(w.state(), "posted"), "utf8"), "replies: 9002 9003");
  assert.ok(!w.calls.some((c) => c.includes("tok-")), "a token was an argument");
  // Again: nothing is missing, nothing is posted twice.
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "already posted: nothing is missing");
  assert.equal(w.npost, 3);
  // A reply GitHub took no longer comes back with its marker: never posted again blindly.
  const all = w.file("comments");
  w.files.set("comments", all.split("\n").filter((l) => !l.startsWith("9003")).join("\n"));
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 1);
  contains(r.all, "GitHub took reply 9003 of this version, but it does not come back with its marker");
  assert.equal(w.npost, 3);
  w.files.set("comments", all);
  // A followup file somebody edited names a thread no API path may hold.
  const kept = fs.readFileSync(path.join(w.state(), "followup"), "utf8");
  fs.writeFileSync(path.join(w.state(), "followup"), kept.replace("thread: 1 11 ", "thread: 1 ../x "));
  r = await w.jig(["pr", "comments", "check", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "names a thread jig cannot use: ../x");
  fs.writeFileSync(path.join(w.state(), "followup"), kept);

  // The next round: thread 11 was answered fixed, thread 12 still open.
  w.files.set(
    "comments.fu",
    w.file("comments.fu") +
      `C\t22\talice\tid=${h} head=${head} part=2 verdict=fixed\t2026-11-03T10:00:00Z\t11\t1\tRIGHT\tnull\t${PR_URL}#discussion_r22\tfeature.txt\nB\tFixed.\n` +
      `C\t23\talice\tid=${h} head=${head} part=3 verdict=open\t2026-11-03T10:00:01Z\t12\t1\tLEFT\tnull\t${PR_URL}#discussion_r23\told.txt\nB\tStill open.\n`,
  );
  fix(w, "fixed again");
  await fetch(w);
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `follows: ${head} (the head alice reviewed last)`);
  contains(r.out, "threads: 1 to answer (1 answered fixed before)");
  contains(r.out, "=== thread 1 L1 old.txt");
  r = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "deleted ref refs/jig/pr/7/reviewed");
  assert.equal(fs.existsSync(w.state()), false);
});

test("followup refuses what it cannot follow: no fetch, no earlier review, an unusable thread id or head, a bad login", async (t) => {
  const w = PrWorld.github(t);
  let r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "pull request 7 is not fetched here");
  await fetch(w);
  // Nothing of alice's is on the pull request.
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, `alice has posted no review of an earlier head of ${PR_URL}`);
  // Her review of this very head is no earlier one.
  earlier(w, w.rev("refs/jig/pr/7/head"));
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "has posted no review of an earlier head");
  // A thread id that could not be an id never reaches an API path.
  earlier(w, w.rev("main"));
  w.files.set(
    "comments.fu",
    w
      .file("comments.fu")
      .split("\n")
      .map((l) => (l.startsWith("C\t11\t") ? l.replace("C\t11\t", "C\t../11\t") : l.startsWith("C\t12\t") ? l.replace("C\t12\t", "C\t12x\t") : l))
      .join("\n"),
  );
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "threads: 0 to answer");
  // A marker whose head is no commit id never reaches git.
  earlier(w, "--upload-pack=touch_pwned");
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "has posted no review of an earlier head");
  r = await w.jig(["pr", "followup", "7", "--login", "a b"]);
  assert.equal(r.code, 1);
  contains(r.all, "not a login: a b");
});

test("a follow-up draft answers every thread once and comments only on the lines the author added since", async (t) => {
  const w = PrWorld.github(t);
  await fetch(w);
  const old = w.rev("refs/jig/pr/7/head");
  earlier(w, old);
  fix(w, "fixed");
  await fetch(w);
  const head = w.rev("refs/jig/pr/7/head");
  const draft = async (follows: string, ...blocks: string[]): Promise<{ code: number; all: string }> => {
    const file = w.writeDraft([
      "jig-pr-draft: 1", `url: ${PR_URL}`, `head: ${head}`, ...(follows !== "" ? [`follows: ${follows}`] : []), "login: alice", "language: en", "", "=== summary", "Better.", "", ...blocks,
    ]);
    return w.jig(["pr", "draft", "7", "--from", file]);
  };
  let r = await draft(old, "=== reply 1 fixed", "Fixed.");
  assert.equal(r.code, 1);
  contains(r.all, "a follow-up needs jig pr followup of the reviewed head first");
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains((await draft("", "=== reply 1 fixed", "Fixed.")).all, "a reply answers a thread of a follow-up; the header has no follows");
  contains((await draft(head, "=== reply 1 fixed", "Fixed.")).all, `follows is ${head}, but jig pr followup found ${old}`);
  r = await draft(old, "=== reply 1 fixed", "Fixed.");
  assert.equal(r.code, 1);
  contains(r.all, "thread 2 of jig pr followup has no '=== reply 2 fixed|open'");
  contains((await draft(old, "=== reply 3 fixed", "Fixed.")).all, "jig pr followup lists no thread 3 (threads: 2)");
  contains((await draft(old, "=== reply 1 done", "Fixed.")).all, "a reply is fixed or open: done");
  contains((await draft(old, "=== reply 1 fixed", "Fixed.", "", "=== reply 1 open", "Open.")).all, "thread 1 is answered twice");
  const replies = ["", "=== reply 1 fixed", "Fixed.", "", "=== reply 2 open", "Open."];
  // Line 1 of feature.txt was there before the fix: no new finding there.
  r = await draft(old, "=== comment R1 feature.txt", "Old news.", ...replies);
  assert.equal(r.code, 1);
  contains(r.all, `R1 feature.txt is not on a line the author added since ${old}`);
  r = await draft(old, "=== comment L1 old.txt", "Old side.", ...replies);
  contains(r.all, `a follow-up comments only on lines added since ${old} (R lines): L1`);
  r = await draft(old, "=== comment R1-2 feature.txt", "Takes in the fix.", ...replies);
  assert.equal(r.code, 0, r.all);
});

test("followup ignores the person's diff settings when it asks which lines the fix added", async (t) => {
  const w = PrWorld.github(t);
  fix(w, "b\nc\nd");
  await fetch(w);
  const old = w.rev("refs/jig/pr/7/head");
  earlier(w, old);
  // The fix changes lines 2 and 4; line 3 between them stays as it was.
  fix(w, "B\nc\nD", "F\tadded\t4\t1\nN\tfeature.txt\nH\t@@ -0,0 +1,4 @@\nF\tremoved\t1\t1\nN\told.txt\nH\t@@ -1 +0,0 @@\n");
  await fetch(w);
  const head = w.rev("refs/jig/pr/7/head");
  let r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  // Settings that would merge the two hunks into one and count line 3 as added.
  w.g("config", "diff.interHunkContext", "1");
  w.g("config", "diff.indentHeuristic", "false");
  const lines = (pos: string): string[] => [
    "jig-pr-draft: 1", `url: ${PR_URL}`, `head: ${head}`, `follows: ${old}`, "login: alice", "language: en", "", "=== summary", "Better.", "",
    `=== comment ${pos} feature.txt`, "Old news.", "", "=== reply 1 fixed", "Fixed.", "", "=== reply 2 open", "Open.",
  ];
  r = await w.jig(["pr", "draft", "7", "--from", w.writeDraft(lines("R3"))]);
  assert.equal(r.code, 1);
  contains(r.all, `R3 feature.txt is not on a line the author added since ${old}`);
  r = await w.jig(["pr", "draft", "7", "--from", w.writeDraft(lines("R4"), "draft4.md")]);
  assert.equal(r.code, 0, r.all);
});

test("followup survives a force push: the reviewed head from this clone, from origin, or said to be unreachable", async (t) => {
  const w = PrWorld.github(t);
  await fetch(w);
  const old = w.rev("refs/jig/pr/7/head");
  earlier(w, old);
  // The author rewrites the commit and force-pushes: the head reviewed is reachable from nothing on origin, but this
  // clone still holds it.
  const author = path.join(w.top, "author");
  w.g("clone", "-q", w.origin, author);
  w.git(author, "fetch", "-q", "origin", "refs/pull/7/head");
  w.git(author, "checkout", "-q", "FETCH_HEAD");
  fs.writeFileSync(path.join(author, "feature.txt"), "new, rewritten\n");
  w.git(author, "add", "feature.txt");
  w.git(author, "commit", "-q", "--amend", "-m", "feature");
  w.git(author, "push", "-q", "-f", "origin", "HEAD:refs/pull/7/head");
  const head = w.gitOrigin("rev-parse", "refs/pull/7/head");
  w.setApi({ head, base: w.rev("main") });
  await fetch(w);
  let r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "reviewed: in this clone");
  // Gone from this clone too: fetched by its id from origin, which still serves it (as a forge may after a force-push).
  const gone = async (): Promise<void> => {
    await w.jig(["pr", "cleanup", "7"]);
    w.g("reflog", "expire", "--expire=now", "--all");
    w.g("gc", "-q", "--prune=now");
  };
  await gone();
  assert.throws(() => w.g("cat-file", "-e", `${old}^{commit}`), "the clone still holds the earlier head");
  w.gitOrigin("config", "uploadpack.allowAnySHA1InWant", "true");
  await fetch(w);
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "reviewed: fetched from origin, kept at refs/jig/pr/7/reviewed");
  assert.equal(w.rev("refs/jig/pr/7/reviewed"), old);
  // Gone everywhere: said so, and the threads are still to answer.
  await gone();
  w.git(w.origin, "gc", "-q", "--prune=now");
  await fetch(w);
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `reviewed: unreachable — neither this clone nor origin has ${old}`);
  contains(r.out, `diff: git -C ${gitC(r.out, "diff", w.clone)} diff`);
  contains(r.out, "threads: 2 to answer");
  contains(fs.readFileSync(path.join(w.state(), "followup"), "utf8"), "reviewed: unreachable");
  assert.equal(w.hasRef("refs/jig/pr/7/reviewed"), false, "a ref names a commit that is gone");
  // Nothing to compare against: a new comment may sit anywhere in the diff.
  const file = w.writeDraft([
    "jig-pr-draft: 1", `url: ${PR_URL}`, `head: ${head}`, `follows: ${old}`, "login: alice", "language: en", "",
    "=== summary", "Read again whole.", "", "=== comment R1 feature.txt", "Rewritten.", "", "=== reply 1 open", "Open.", "", "=== reply 2 open", "Open.",
  ]);
  r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 0, r.all);
});
