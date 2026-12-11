// `jig pr` on GitLab end to end: a merge request of a project in a nested group, read through a fake `glab` that answers in
// GitLab's JSON (pr-world.ts), its comments placed on GitLab's lines and posted as discussions, a follow-up answering in
// each discussion. Moved from tests/pr.t.sh (task bash-tests-to-ts-3). Rests on
// adr-20261110-a-merge-request-review-is-posted-as-discussions.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GL_URL, hashOf, LEVELS, PrWorld } from "./pr-world.ts";

const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);
const payload = (w: PrWorld): string => fs.readFileSync(path.join(w.state(), "payload.json"), "utf8");

test("fetch reads a merge request of a nested group, with no token or host variable reaching glab, and refuses a diff GitLab has not made", async (t) => {
  const w = PrWorld.gitlab(t);
  const head = w.gitOrigin("rev-parse", "refs/merge-requests/7/head");
  const main = w.rev("main");
  // A host variable glab reads would name another instance than the URL's.
  let r = await w.jig(["pr", "fetch", `${GL_URL}/diffs?view=inline#note_1`], {
    GITLAB_HOST: "other.example.com",
    GL_HOST: "other.example.com",
    GITLAB_URI: "https://other.example.com",
    GITLAB_URL: "https://other.example.com",
  });
  assert.equal(r.code, 0, r.all);
  contains(r.out, `pull request: ${GL_URL} (opened)`);
  contains(r.out, `head: ${head} (the reviewed head)`);
  contains(r.out, `merge base: ${main}`);
  contains(r.out, "login: alice");
  assert.equal(w.rev("refs/jig/pr/7/head"), head);
  assert.equal(w.rev("refs/jig/pr/7/base"), main);
  const record = fs.readFileSync(path.join(w.state(), "record"), "utf8");
  contains(record, "forge: gitlab");
  contains(record, "repo: acme/team/widget");
  contains(record, "project_id: 42");
  const calls = w.calls.join("\n");
  contains(calls, "--hostname gitlab.example.com --output ndjson projects/acme%2Fteam%2Fwidget token=");
  contains(calls, "projects/42/merge_requests/7 token=");
  assert.ok(!calls.includes("token=set"), "a token variable reached glab");
  assert.ok(!calls.includes("host=set"), "a host variable reached glab");
  // GitLab's diff starts at its own base: an older commit of main.
  fs.writeFileSync(path.join(w.clone, "more.txt"), "more\n");
  w.g("add", "more.txt");
  w.g("commit", "-q", "-m", "main moves on");
  w.g("push", "-q", w.origin, "main");
  w.glMr(head, main);
  r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `merge base: ${main}`);
  assert.equal(w.rev("refs/jig/pr/7/base"), w.rev("HEAD"));
  // A diff GitLab has not made for this head yet.
  w.glMr(head, main, { diffHead: main });
  r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 1);
  contains(r.all, `GitLab's diff of merge request 7 is of ${main}`);
});

test("fetch refuses what is not a merge request of this clone, and fetches nothing", async (t) => {
  const w = PrWorld.gitlab(t);
  const cases: Array<[string, string]> = [
    ["https://gitlab.example.com/widget/-/merge_requests/7", "not a pull request URL"],
    ["https://gitlab.example.com/acme/../widget/-/merge_requests/7", "not a pull request URL"],
    ["https://gitlab.example.com/acme/team/widget/-/merge_requests/07", ""],
    ["https://gitlab.example.com/acme/other/-/merge_requests/7", "no remote of this clone reaches acme/other on gitlab.example.com"],
  ];
  for (const [url, why] of cases) {
    const r = await w.jig(["pr", "fetch", url]);
    assert.equal(r.code, 1, url);
    contains(r.all, why);
  }
  assert.equal(w.hasRef("refs/jig/pr/7/head"), false, "a refusal fetched");
});

test("fetch asks for the login when it is not one: a public project, a token variable, no stored account", async (t) => {
  const w = PrWorld.gitlab(t);
  // A public project alice is no member of: she reads, as everybody does.
  w.files.set("project", '{"id":42,"visibility":"public","permissions":{"project_access":null,"group_access":null}}\n');
  let r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "login: ask (alice may not comment on acme/team/widget as a member)");
  // A Guest of a private project may comment; a Reporter by the group too.
  w.files.set("project", '{"id":42,"visibility":"private","permissions":{"project_access":{"access_level":10},"group_access":null}}\n');
  contains((await w.jig(["pr", "fetch", GL_URL])).out, "login: alice");
  w.files.set("project", '{"id":42,"visibility":"public","permissions":{"project_access":null,"group_access":{"access_level":20}}}\n');
  contains((await w.jig(["pr", "fetch", GL_URL])).out, "login: alice");
  r = await w.jig(["pr", "fetch", GL_URL], { GITLAB_TOKEN: "secret" });
  assert.equal(r.code, 0, r.all);
  contains(r.out, "login: ask (GITLAB_TOKEN in the environment overrides glab's account)");
  lacks(r.out, "secret");
  assert.ok(!w.calls.some((c) => c.includes("secret")), "a token was an argument");
  w.stored = undefined;
  contains((await w.jig(["pr", "fetch", GL_URL])).out, "login: ask (glab holds no account for gitlab.example.com)");
});

test("fetch names the head branch and reads the description of a merge request for its issues", async (t) => {
  const w = PrWorld.gitlab(t);
  const head = w.gitOrigin("rev-parse", "refs/merge-requests/7/head");
  // GitLab's diff starts at the main the merge request was cut from, not at the config commit made after it.
  const base = w.rev("main");
  fs.mkdirSync(path.join(w.clone, ".ai"));
  fs.writeFileSync(path.join(w.clone, ".ai", "config.yaml"), 'task.issue_pattern: "[A-Z]+-[0-9]+"\n');
  w.g("add", ".ai/config.yaml");
  w.g("commit", "-q", "-m", "config");
  w.g("push", "-q", w.origin, "main");
  w.glMr(head, base, { branch: "task/SRD-7-fix", title: "Fix it", desc: "What it does.\\n\\nCloses SRD-9\\nand SRD-10." });
  const r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "head branch: task/SRD-7-fix");
  contains(r.out, "issue: SRD-7 (head branch)");
  contains(r.out, "issue: SRD-9 (body)");
  contains(r.out, "issue: SRD-10 (body)");
});

test("check places comments on GitLab's lines, marks findings by level, and posts nothing", async (t) => {
  const w = PrWorld.gitlab(t);
  const { hash, out, all } = await w.checked(
    ["=== comment R1 feature.txt", 'Say "why" — почему?', "", "=== comment L1 old.txt", "Gone?", "", "=== comment R5 feature.txt", "Outside the diff.", "", "=== personal R1 feature.txt", "My own rule."],
    GL_URL,
  );
  const head = w.rev("refs/jig/pr/7/head");
  const main = w.rev("main");
  contains(out, `jig-pr-post: 1\nurl: ${GL_URL}\nhead: ${head}\nbase: ${main}\nstart: ${main}\nlogin: alice\nevent: discussions\n\n=== summary\nReads well.`);
  contains(out, "**R5 `feature.txt`**");
  contains(out, "=== comment R1 feature.txt");
  contains(out, "=== comment L1 old.txt");
  contains(out, `<!-- jig-pr-review id=${hash} head=${head} part=2 -->`);
  lacks(out, "My own rule");
  contains(all, "outside GitLab's diff");
  const p = payload(w);
  JSON.parse(p);
  // An added line has only a new number, a deleted one only an old one.
  contains(p, `"position":{"position_type":"text","base_sha":"${main}","start_sha":"${main}","head_sha":"${head}","old_path":"feature.txt","new_path":"feature.txt","new_line":1}`);
  contains(p, '"old_path":"old.txt","new_path":"old.txt","old_line":1}');
  contains(p, 'Say \\"why\\" — почему?');
  assert.ok(!w.calls.some((c) => c.includes("POST")), "check posted");

  const l = PrWorld.gitlab(t);
  const levels = await l.checked([LEVELS, "=== comment P2 R1 feature.txt", "A minor point.", "", "=== comment P0 L1 old.txt", "A blocker."], GL_URL);
  contains(levels.out, "**\u{1F534} Blocker**\n\n1. A blocker.\n\n**\u{1F7E1} Minor**\n\n2. A minor point.");
  contains(levels.out, "=== comment R1 feature.txt\n\u{1F7E1} **2.** A minor point.");
  contains(payload(l), "\u{1F534} **1.** A blocker.");
  JSON.parse(payload(l));
});

test("check maps context lines, renames and ranges from GitLab's diff, and from /changes of an older GitLab", async (t) => {
  const w = PrWorld.gitlab(t);
  // GitLab's diff: old.txt renamed to feature.txt — a context line, a line changed into two, another context line — a
  // binary file and one too large.
  const diffs = [
    '{"old_path":"old.txt","new_path":"feature.txt","renamed_file":true,"diff":"@@ -1,3 +1,4 @@ func\\n a\\n-b\\n+B\\n+C\\n c\\n\\\\ No newline at end of file\\n"}',
    '{"old_path":"logo.png","new_path":"logo.png","new_file":true,"diff":""}',
    '{"old_path":"big.txt","new_path":"big.txt","too_large":true,"diff":""}',
    '{"old_path":"a.txt","new_path":"b.txt","renamed_file":true,"diff":""}',
  ];
  w.files.set("diffs", `${diffs.join("\n")}\n`);
  const { hash, out } = await w.checked(
    ["=== comment R1 feature.txt", "Context.", "", "=== comment R4 feature.txt", "Last context.", "", "=== comment L2 old.txt", "Old line.", "", "=== comment R2-3 feature.txt", "New lines.", "", "=== comment R1-5 feature.txt", "Past the hunk."],
    GL_URL,
  );
  contains(out, "=== comment R2-3 feature.txt, at R3");
  contains(out, "=== comment L2 feature.txt");
  contains(out, "**R1-5 `feature.txt`**");
  contains(out, "Not in GitLab's diff, so not commented on: `logo.png`, `big.txt`.");
  const p = payload(w);
  JSON.parse(p);
  contains(p, '"old_path":"old.txt","new_path":"feature.txt","old_line":1,"new_line":1}');
  contains(p, '"old_path":"old.txt","new_path":"feature.txt","old_line":3,"new_line":4}');
  contains(p, '"body":"Old line.');
  contains(p, '"old_path":"old.txt","new_path":"feature.txt","old_line":2}');
  contains(p, '"old_path":"old.txt","new_path":"feature.txt","new_line":3}');
  // An older GitLab without merge_requests/<n>/diffs: the same, from /changes.
  w.files.set("changes", `{"id":1,"description":"two\\nlines","changes":[${diffs.join(",")}]}\n`);
  w.files.delete("diffs");
  const r = await w.jig(["pr", "comments", "check", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `hash: ${hash}`);
});

test("post posts a discussion a part and reads them back; a refusal stops the rest and a retry posts only what is missing", async (t) => {
  const w = PrWorld.gitlab(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why.", "", "=== comment L1 old.txt", "Gone?"], GL_URL);
  // GitLab gives the markers back HTML-escaped.
  w.escapeHtml = true;
  let r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "posted as: alice");
  contains(r.out, `review: ${GL_URL}#note_9001`);
  contains(r.out, "landed: summary");
  contains(r.out, "landed: comment R1 feature.txt at R1 feature.txt");
  contains(r.out, "landed: comment L1 old.txt at L1 old.txt");
  // One discussion a part, the summary first, each through a file.
  assert.equal(w.npost, 3);
  JSON.parse(w.posted.get("1") as string);
  JSON.parse(w.posted.get("3") as string);
  lacks(w.posted.get("1") as string, '"position"');
  contains(w.posted.get("1") as string, "part=0 -->");
  contains(w.posted.get("3") as string, '"old_line":1}');
  assert.ok(w.calls.some((c) => c.includes("--method POST projects/42/merge_requests/7/discussions --input")));
  contains(fs.readFileSync(path.join(w.state(), "posted"), "utf8"), "review: 9001 9002 9003");
  assert.ok(!w.calls.join("\n").includes("token=set"), "a token variable reached glab");
  // Again: everything is there, nothing is posted twice.
  r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "already posted: nothing is missing");
  assert.equal(w.npost, 3);
  r = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.existsSync(w.state()), false);

  // A refusal at the second post stops the rest.
  const v = PrWorld.gitlab(t);
  const c = await v.checked(["=== comment R1 feature.txt", "Say why.", "", "=== comment L1 old.txt", "Gone?"], GL_URL);
  v.refuseAt = 2;
  r = await v.jig(["pr", "comments", "post", "7", "--shown", c.hash]);
  assert.equal(r.code, 1);
  contains(r.all, "GitLab answered: ERROR: 400 Bad request");
  contains(r.all, "landed: summary");
  contains(r.all, "missing: comment R1 feature.txt");
  contains(r.all, "missing: comment L1 old.txt");
  contains(r.all, `half-done: 1 of 3 parts landed; run jig pr comments post 7 --shown ${c.hash} again`);
  assert.equal(v.npost, 2);
  contains(fs.readFileSync(path.join(v.state(), "posted"), "utf8"), "review: 9001");
  r = await v.jig(["pr", "comments", "post", "7", "--shown", c.hash]);
  assert.equal(r.code, 0, r.all);
  assert.equal(v.npost, 4);
  contains(v.posted.get("3") as string, "part=1 -->");
  contains(v.posted.get("4") as string, "part=2 -->");
  contains(fs.readFileSync(path.join(v.state(), "posted"), "utf8"), "review: 9001 9003 9004");
  assert.equal(v.discussions.length, 3);
  // A note this version posted is gone from GitLab: the part it held is not posted again.
  v.discussions = v.discussions.filter((l) => !l.includes('"id":9003,'));
  r = await v.jig(["pr", "comments", "post", "7", "--shown", c.hash]);
  assert.equal(r.code, 1);
  contains(r.all, "GitLab took note 9003 of this version, but it does not come back with its marker");
  assert.equal(v.npost, 4);
});

test("post refuses what does not hold: a moved head, another diff base, a lock, another account; a note without its position is never posted again", async (t) => {
  const w = PrWorld.gitlab(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why."], GL_URL);
  const head = w.rev("refs/jig/pr/7/head");
  const main = w.rev("main");
  const run = async (sub: "post" | "check", env: Record<string, string> = {}): Promise<{ code: number; all: string }> =>
    w.jig(sub === "post" ? ["pr", "comments", "post", "7", "--shown", hash] : ["pr", "comments", "check", "7"], env);
  // The head moved on GitLab since the review.
  w.glMr("0123456789012345678901234567890123456789", main);
  let r = await run("post");
  assert.equal(r.code, 1);
  contains(r.all, "moved since it was reviewed");
  // GitLab made its diff from another base.
  w.glMr(head, head);
  r = await run("check");
  assert.equal(r.code, 1);
  contains(r.all, `GitLab's diff starts at ${head}`);
  // The discussion is locked and alice only reads.
  w.glMr(head, main, { diffHead: head, locked: true });
  w.files.set("project", '{"id":42,"visibility":"public","permissions":{"project_access":null,"group_access":null}}\n');
  r = await run("check");
  assert.equal(r.code, 1);
  contains(r.all, "is locked");
  w.glMr(head, main);
  // glab answers as somebody else.
  w.stored = "mallory";
  r = await run("post");
  assert.equal(r.code, 1);
  contains(r.all, "glab answers for gitlab.example.com as mallory");
  // A token in the environment that answers as alice is the one used.
  w.envLogin = "alice";
  w.dropPosition = true;
  r = await run("post", { GITLAB_TOKEN: "secret" });
  assert.ok(!w.calls.some((c) => c.includes("secret")), "a token was an argument");
  assert.ok(w.calls.some((c) => c.includes("discussions --input")));
  // GitLab took the comment without its position: it is not where it was shown, and it is never posted again.
  assert.equal(r.code, 1);
  contains(r.all, "misplaced: comment R1 feature.txt at no line");
  contains(r.all, "landed where they were not shown");
  r = await run("post", { GITLAB_TOKEN: "secret" });
  assert.equal(r.code, 1);
  contains(r.all, "not where it was shown (comment R1 feature.txt at no line)");
  assert.equal(w.npost, 2);
  // Another version of a review of this head by the same login stops a post.
  w.discussions = [`{"id":"x","notes":[{"id":5,"author":{"username":"alice"},"body":"x\\n<!-- jig-pr-review id=0000 head=${head} part=0 -->","position":null}]}`];
  w.stored = "alice";
  w.dropPosition = false;
  fs.rmSync(path.join(w.state(), "posted"));
  r = await run("post");
  assert.equal(r.code, 1);
  contains(r.all, `already posted another version of a review of this head: ${GL_URL}#note_5`);
});

test("followup replies in each discussion of a merge request, and a reply GitLab put in another discussion is not where it was shown", async (t) => {
  const w = PrWorld.gitlab(t);
  let r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 0, r.all);
  const old = w.rev("refs/jig/pr/7/head");
  const main = w.rev("main");
  // alice's first review of the old head: a summary and a comment on R1, in discussions of their own; bob's reply is no
  // marker of hers.
  w.discussions = [
    `{"id":"aaaa1111","individual_note":false,"notes":[{"id":501,"created_at":"2026-11-01T10:00:00.000Z","author":{"username":"alice"},"body":"Reads well.\\n\\n<!-- jig-pr-review id=h0 head=${old} part=0 -->","position":null}]}`,
    `{"id":"bbbb2222","individual_note":false,"notes":[{"id":502,"created_at":"2026-11-01T10:00:01.000Z","author":{"username":"alice"},"body":"Say why.\\n\\n<!-- jig-pr-review id=h0 head=${old} part=1 -->","position":{"new_path":"feature.txt","old_path":"feature.txt","new_line":1,"old_line":null}},{"id":503,"created_at":"2026-11-02T10:00:00.000Z","author":{"username":"bob"},"body":"Done, see the fix.","position":null}]}`,
  ];
  // The author pushes a fix: line 2 of feature.txt.
  const author = path.join(w.top, "author");
  w.g("clone", "-q", w.origin, author);
  w.git(author, "fetch", "-q", "origin", "refs/merge-requests/7/head");
  w.git(author, "checkout", "-q", "FETCH_HEAD");
  fs.writeFileSync(path.join(author, "feature.txt"), "new\nfixed\n");
  w.git(author, "add", "feature.txt");
  w.git(author, "commit", "-q", "-m", "fix");
  w.git(author, "push", "-q", "origin", "HEAD:refs/merge-requests/7/head");
  const head = w.gitOrigin("rev-parse", "refs/merge-requests/7/head");
  w.glMr(head, main);
  w.files.set(
    "diffs",
    '{"old_path":"feature.txt","new_path":"feature.txt","new_file":true,"renamed_file":false,"deleted_file":false,"diff":"@@ -0,0 +1,2 @@\\n+new\\n+fixed\\n"}\n{"old_path":"old.txt","new_path":"old.txt","new_file":false,"renamed_file":false,"deleted_file":true,"diff":"@@ -1 +0,0 @@\\n-old\\n"}\n',
  );
  r = await w.jig(["pr", "fetch", GL_URL]);
  assert.equal(r.code, 0, r.all);
  r = await w.jig(["pr", "followup", "7"]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `follows: ${old} (the head alice reviewed last)`);
  contains(r.out, "threads: 1 to answer");
  contains(r.out, `=== thread 1 R1 feature.txt\n${GL_URL}#note_502\nSay why.`);
  contains(r.out, "=== earlier summary\nReads well.");
  lacks(r.out, "Done, see the fix");
  contains(fs.readFileSync(path.join(w.state(), "followup"), "utf8"), "thread: 1 bbbb2222 R1 feature.txt");
  assert.ok(!w.calls.join("\n").includes("token=set"), "a token variable reached glab");
  const file = w.writeDraft([
    "jig-pr-draft: 1", `url: ${GL_URL}`, `head: ${head}`, `follows: ${old}`, "login: alice", "language: en", "",
    "=== summary", "Better.", "", "=== comment R2 feature.txt", "And this?", "", "=== reply 1 fixed", "Fixed — исправлено.",
  ]);
  r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 0, r.all);
  r = await w.jig(["pr", "comments", "check", "7"]);
  assert.equal(r.code, 0, r.all);
  const h = hashOf(r.out);
  contains(r.out, `start: ${main}\nfollows: ${old}\nlogin: alice\nevent: discussions`);
  contains(r.out, "=== reply 1 fixed R1 feature.txt, thread bbbb2222");
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "landed: summary");
  contains(r.out, "landed: comment R2 feature.txt at R2 feature.txt");
  contains(r.out, "landed: reply 1 fixed R1 feature.txt, thread bbbb2222 at thread bbbb2222");
  assert.equal(w.npost, 3);
  assert.ok(w.calls.some((c) => c.includes("--method POST projects/42/merge_requests/7/discussions/bbbb2222/notes --input")));
  JSON.parse(w.posted.get("3") as string);
  contains(w.posted.get("3") as string, "verdict=fixed -->");
  lacks(w.posted.get("3") as string, '"position"');
  contains(fs.readFileSync(path.join(w.state(), "posted"), "utf8"), "review: 9001 9002 9003");
  // Again: nothing is missing.
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "already posted: nothing is missing");
  assert.equal(w.npost, 3);
  // A reply GitLab put in another discussion is not where it was shown.
  w.discussions.push(
    `{"id":"cccc3333","individual_note":false,"notes":[{"id":601,"author":{"username":"alice"},"body":"x\\n<!-- jig-pr-review id=${h} head=${head} part=2 verdict=fixed -->","position":null},{"id":602,"author":{"username":"alice"},"body":"y\\n<!-- jig-pr-review id=${h} head=${head} part=2 verdict=fixed -->","position":null}]}`,
  );
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 1);
  contains(r.all, "not where it was shown (reply 1 fixed R1 feature.txt, thread bbbb2222 at thread cccc3333)");
  assert.equal(w.npost, 3);
});
