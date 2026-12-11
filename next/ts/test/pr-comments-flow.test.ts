// `jig pr comments check` and `jig pr comments post` on GitHub end to end, and the filters jig gives gh. Moved from
// tests/pr.t.sh (task bash-tests-to-ts-3); the forge is the fake of pr-world.ts. The version shown is the version posted
// (adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone); a post is read back by its markers.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { proc } from "./helpers.ts";
import { LEVELS, PR_URL, PrWorld } from "./pr-world.ts";

const SHA0 = "0123456789012345678901234567890123456789";
const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);
const payload = (w: PrWorld): string => fs.readFileSync(path.join(w.state(), "payload.json"), "utf8");
const validJson = (text: string): void => void JSON.parse(text);

test("check places comments, prints what will be posted, keeps the payload, and posts nothing", async (t) => {
  const w = PrWorld.github(t);
  const { hash, out, all } = await w.checked([
    "=== comment R1 feature.txt",
    'Say "why", with a `tick` and a \\ backslash.',
    "",
    "=== comment L1 old.txt",
    "Gone — на самом деле?",
    "",
    "=== comment R5 feature.txt",
    "Outside the diff.",
    "",
    "=== personal R1 feature.txt",
    "My own rule.",
  ]);
  const head = w.rev("refs/jig/pr/7/head");
  contains(out, `jig-pr-post: 1\nurl: ${PR_URL}\nhead: ${head}\nlogin: alice\nevent: COMMENT\n\n=== summary\nReads well.`);
  contains(out, "**R5 `feature.txt`**\n\nOutside the diff.");
  contains(out, '=== comment R1 feature.txt\nSay "why"');
  contains(out, "=== comment L1 old.txt");
  contains(out, `<!-- jig-pr-review id=${hash} head=${head} part=0 -->`);
  contains(out, `<!-- jig-pr-review id=${hash} head=${head} part=2 -->`);
  lacks(out, "My own rule");
  contains(all, "moved into the summary: 1 comment(s)");
  contains(all, "left out: 1 personal block(s)");
  const p = payload(w);
  validJson(p);
  contains(p, `"commit_id":"${head}","event":"COMMENT"`);
  contains(p, '"path":"old.txt"');
  contains(p, '"line":1,"side":"LEFT"');
  contains(p, 'Say \\"why\\", with a `tick` and a \\\\ backslash.');
  contains(fs.readFileSync(path.join(w.state(), "shown"), "utf8"), `hash: ${hash}`);
  // The same draft and the same diff are the same version.
  const again = await w.jig(["pr", "comments", "check", "7"]);
  contains(again.out, `hash: ${hash}`);
  // Nothing was posted, and no token reached an argument.
  assert.ok(!w.calls.some((c) => c.includes("POST")), "check posted");
  assert.ok(!w.calls.some((c) => c.includes("tok-")), "a token was an argument");
  assert.ok(!w.calls.some((c) => c.includes("auth switch")), "the active account was switched");
});

test("check marks and numbers the findings by level, the blocker first", async (t) => {
  const w = PrWorld.github(t);
  const { out } = await w.checked([
    LEVELS,
    "=== comment P3 R1 feature.txt",
    "A nit first in the draft.",
    "Detail of the nit.",
    "",
    "=== comment P0 L1 old.txt",
    "A blocker.",
    "",
    "=== comment P1 R5 feature.txt",
    "Outside the diff.",
    "",
    "=== personal P2 R1 feature.txt",
    "My own rule.",
  ]);
  contains(
    out,
    "=== summary\nReads well.\n\n\u{1F534} Blocker — before the merge · \u{1F7E0} Critical — in this pull request · \u{1F7E1} Minor — worth doing · \u{1F7E2} Nit — the author decides\n\n**\u{1F534} Blocker**\n\n1. A blocker.\n\n**\u{1F7E0} Critical**\n\n2. Outside the diff.\n\n**\u{1F7E2} Nit**\n\n3. A nit first in the draft.\n\n---\n\n**R5 `feature.txt`**\n\n\u{1F7E0} **2.** Outside the diff.",
  );
  contains(out, "=== comment R1 feature.txt\n\u{1F7E2} **3.** A nit first in the draft.\nDetail of the nit.");
  contains(out, "=== comment L1 old.txt\n\u{1F534} **1.** A blocker.");
  lacks(out, "My own rule");
  lacks(out, "=== levels");
  validJson(payload(w));
});

test("check maps renames and ranges from GitHub's diff, and names the files GitHub does not list", async (t) => {
  const w = PrWorld.github(t);
  // GitHub's diff: old.txt renamed to feature.txt, two hunks, a binary file it shows no patch for, and one too large.
  w.files.set(
    "files",
    "F\trenamed\t9\t1\nN\tfeature.txt\nO\told.txt\nH\t@@ -1,3 +1,4 @@ func\nH\t@@ -10,2 +11,3 @@\nF\tadded\t0\t0\nN\tlogo.png\nF\trenamed\t0\t0\nN\tb.txt\nO\ta.txt\nF\tmodified\t5000\t0\nN\tbig.txt\n",
  );
  const { out } = await w.checked(["=== comment L1-2 old.txt", "Old lines.", "", "=== comment R2-4 feature.txt", "New lines.", "", "=== comment R3-12 feature.txt", "Across two hunks.", "", "=== comment R12 feature.txt", "Second hunk."]);
  contains(out, "=== comment L1-2 feature.txt");
  contains(out, "=== comment R2-4 feature.txt");
  contains(out, "=== comment R12 feature.txt");
  contains(out, "**R3-12 `feature.txt`**");
  contains(out, "Not in GitHub's diff, so not commented on: `logo.png`, `big.txt`.");
  const p = payload(w);
  contains(p, '"path":"feature.txt","body":"Old lines.');
  contains(p, '"line":2,"side":"LEFT","start_line":1,"start_side":"LEFT"');
  contains(p, '"line":4,"side":"RIGHT","start_line":2,"start_side":"RIGHT"');
  contains(p, '"line":12,"side":"RIGHT"}');
  validJson(p);

  // GitHub lists one of the two files the pull request changes.
  const w2 = PrWorld.github(t);
  w2.files.set("files", "F\tadded\t1\t1\nN\tfeature.txt\nH\t@@ -0,0 +1 @@\n");
  const r = await w2.checked();
  contains(r.out, "Not in GitHub's diff, so not commented on: `old.txt`.");
});

test("check refuses what does not hold: a head that moved, another diff base, no right to comment, a lock, a stranger's token", async (t) => {
  const w = PrWorld.github(t);
  await w.checked();
  const head = w.rev("refs/jig/pr/7/head");
  const main = w.rev("main");
  const api = w.file("api");
  const check = async (env: Record<string, string> = {}): Promise<string> => {
    const r = await w.jig(["pr", "comments", "check", "7"], env);
    assert.equal(r.code, 1, r.all);
    return r.all;
  };
  // The head moved on GitHub since the review.
  w.setApi({ head: SHA0, base: main });
  contains(await check(), "moved since it was reviewed");
  w.files.set("api", api);
  // GitHub's diff starts elsewhere.
  const compare = w.file("compare");
  w.files.set("compare", `${head}\n`);
  contains(await check(), `GitHub's diff starts at ${head}`);
  w.files.set("compare", compare);
  // The login cannot see the repository.
  w.files.set("repo.alice", "true false false false false false\n");
  contains(await check(), "alice cannot reach acme/widget");
  // It reads, but the conversation is locked.
  w.files.set("repo.alice", "false true false false false false\n");
  w.setApi({ head, base: main, locked: true });
  contains(await check(), "is locked");
  w.files.set("api", api);
  w.files.delete("repo.alice");
  // The token in hand is somebody else's.
  fs.rmSync(path.join(w.state(), "shown"));
  w.envLogin = "mallory";
  w.files.set("auth", "github.com\n  ✓ Logged in to github.com account carol (keyring)\n");
  w.oldGh = true;
  const all = await check({ GH_TOKEN: "secret" });
  contains(all, "the token for alice answers as mallory");
  lacks(all, "secret");
  assert.equal(fs.existsSync(path.join(w.state(), "shown")), false);
});

test("post posts the version shown once, reads it back, and a second post has nothing to add; cleanup then takes back what check and post wrote", async (t) => {
  const w = PrWorld.github(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why.", "", "=== comment L1 old.txt", "Gone?"]);
  w.land(hash, 0, 1, 2);
  let r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "posted as: alice");
  contains(r.out, `review: ${PR_URL}#pullrequestreview-9001`);
  contains(r.out, "landed: summary");
  contains(r.out, "landed: comment R1 feature.txt at RIGHT 1 feature.txt");
  contains(r.out, "landed: comment L1 old.txt at");
  // One review, its body the payload check wrote, sent as a file.
  assert.equal(w.npost, 1);
  assert.equal(w.posted.get("1.reviews"), payload(w));
  validJson(w.posted.get("1.reviews") as string);
  assert.ok(w.calls.some((c) => c.includes("--method POST repos/acme/widget/pulls/7/reviews --input")), w.calls.join("\n"));
  contains(fs.readFileSync(path.join(w.state(), "posted"), "utf8"), "review: 9001");
  assert.ok(!w.calls.some((c) => c.includes("tok-")), "a token was an argument");
  assert.ok(!w.calls.some((c) => c.includes("auth switch")), "the active account was switched");
  // Again: everything is there, nothing is posted twice.
  r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "already posted: nothing is missing");
  assert.equal(w.npost, 1);

  // Cleanup takes back the files post wrote, and keeps one jig did not write.
  assert.equal(fs.existsSync(path.join(w.state(), "posted")), true);
  fs.writeFileSync(path.join(w.state(), "part-3.json"), "x\n");
  fs.writeFileSync(path.join(w.state(), "part-2-notes.json"), "mine\n");
  r = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.existsSync(path.join(w.state(), "part-3.json")), false);
  assert.equal(fs.existsSync(path.join(w.state(), "part-2-notes.json")), true, "cleanup deleted a file jig did not write");
  contains(r.all, "holds files jig did not write");
  fs.rmSync(path.join(w.state(), "part-2-notes.json"));
  await w.jig(["pr", "cleanup", "7"]);
  assert.equal(fs.existsSync(w.state()), false);
});

test("post refuses anything but the version shown: nothing shown, no --shown, another hash, an edited draft, a moved head", async (t) => {
  const w = PrWorld.github(t);
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  const draft = async (text: string): Promise<void> => {
    const d = await w.jig(["pr", "draft", "7", "--from", w.draftFile(["=== comment R1 feature.txt", text])]);
    assert.equal(d.code, 0, d.all);
  };
  await draft("Say why.");
  r = await w.jig(["pr", "comments", "post", "7", "--shown", "0123"]);
  assert.equal(r.code, 1);
  contains(r.all, "nothing was shown for pull request 7");
  r = await w.jig(["pr", "comments", "check", "7"]);
  const h = r.out.match(/^hash: (.*)$/m)?.[1] ?? "";
  r = await w.jig(["pr", "comments", "post", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "--shown <hash> is required");
  r = await w.jig(["pr", "comments", "post", "7", "--shown", "0123"]);
  assert.equal(r.code, 1);
  contains(r.all, `0123 is not the version shown last (${h})`);
  // The draft changed after it was shown.
  await draft("Say why, edited.");
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 1);
  contains(r.all, `is not what was shown (${h})`);
  // The head moved after it was shown.
  await draft("Say why.");
  w.setApi({ head: SHA0, base: w.rev("main") });
  r = await w.jig(["pr", "comments", "post", "7", "--shown", h]);
  assert.equal(r.code, 1);
  contains(r.all, "moved since it was reviewed");
  assert.equal(w.npost, 0, "something was posted");
});

test("post posts only what is missing after a half-done post, and says how to finish a part still missing", async (t) => {
  const w = PrWorld.github(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why.", "", "=== comment L1 old.txt", "Gone?"]);
  // The summary and comment 1 landed; the answer was lost.
  w.land(hash, 0, 1);
  w.settle();
  w.land(hash, 0, 1, 2);
  let r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  assert.equal(w.npost, 1);
  const body = w.posted.get("1.comments");
  assert.ok(body !== undefined, [...w.posted.keys()].join(" "));
  validJson(body);
  contains(body, '"path":"old.txt"');
  contains(body, `"commit_id":"${w.rev("refs/jig/pr/7/head")}"`);
  contains(body, "part=2 -->");
  contains(r.out, "landed: summary");
  // A post that leaves a part missing says so and how to finish it.
  w.npost = 0;
  w.posted.clear();
  w.land(hash, 0);
  w.settle();
  r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 1);
  contains(r.all, "missing: comment R1 feature.txt");
  contains(r.all, `half-done: 1 of 3 parts landed; run jig pr comments post 7 --shown ${hash} again`);
});

test("post refuses where a retry could duplicate: another version of the review is there, GitHub refuses, or no marker comes back", async (t) => {
  const w = PrWorld.github(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why."]);
  const head = w.rev("refs/jig/pr/7/head");
  const post = async (): Promise<string> => {
    const r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
    assert.equal(r.code, 1, r.all);
    return r.all;
  };
  // Another version of a review of this head, by the same login, is there.
  w.files.set("reviews", `8001\talice\tid=0000 head=${head} part=0\t${PR_URL}#pullrequestreview-8001\n`);
  contains(await post(), `already posted another version of a review of this head: ${PR_URL}#pullrequestreview-8001`);
  // A half-done other version left only a comment.
  w.files.set("reviews", "");
  w.files.set("comments", `3\talice\tid=0000 head=${head} part=1\t1\tRIGHT\tnull\tnull\t${PR_URL}#discussion_r3\tfeature.txt\n`);
  contains(await post(), `already posted another version of a review of this head: ${PR_URL}#discussion_r3`);
  w.files.set("comments", "");
  // By somebody else, it is not ours to count. GitHub refuses the review: nothing landed, and it says why.
  w.files.set("reviews", `8001\tbob\tid=0000 head=${head} part=0\t${PR_URL}#pullrequestreview-8001\n`);
  w.refusePost = true;
  const refused = await post();
  contains(refused, "HTTP 422");
  contains(refused, `nothing landed on ${PR_URL}`);
  assert.equal(fs.existsSync(path.join(w.state(), "posted")), false);
  // GitHub took it, but no marker came back: never post again blindly.
  w.refusePost = false;
  contains(await post(), "GitHub took review 9002, but none of its markers came back");
  contains(await post(), "this version was posted as review 9002, but GitHub shows none of its markers");
  assert.equal(w.npost, 2);
});

/** What `jq -r <filter>` prints over `json`, its CRs dropped as jig drops them; undefined when jq is not here. */
function jq(filter: string, json: string): string | undefined {
  const r = proc("jq", ["-r", filter], { input: json });
  return r.code === 0 ? r.stdout.replace(/\r/g, "").replace(/\n$/, "") : undefined;
}

test("the filters jig gives gh print what the fake stands in for, over what GitHub answers", { skip: proc("jq", ["--version"]).code === 0 ? false : "jq is not here to run gh's filters" }, async (t) => {
  const w = PrWorld.github(t);
  const { hash } = await w.checked(["=== comment R1 feature.txt", "Say why."]);
  const head = w.rev("refs/jig/pr/7/head");
  const f = (key: string): string => w.jq.get(key) ?? `no filter for ${key}`;
  assert.equal(
    jq(f("files"), '[{"filename":"b.txt","previous_filename":"a.txt","status":"renamed","changes":3,"patch":"@@ -1,2 +1,3 @@ x\\n a\\n+b\\n@@ -9 +10 @@\\n-c\\n+d"},{"filename":"logo.png","status":"added","changes":0},{"filename":"big.txt","status":"modified","changes":900}]'),
    "F\trenamed\t3\t1\nN\tb.txt\nO\ta.txt\nH\t@@ -1,2 +1,3 @@ x\nH\t@@ -9 +10 @@\nF\tadded\t0\t0\nN\tlogo.png\nF\tmodified\t900\t0\nN\tbig.txt",
  );
  assert.equal(jq(f("api"), `{"base":{"ref":"main","sha":"b1"},"head":{"sha":"${head}"},"state":"open","locked":false,"changed_files":3}`), `main\t${head}\topen\tb1\tfalse\t3`);
  assert.equal(jq(f("repo"), '{"private":false,"permissions":{"admin":false,"maintain":false,"push":true,"triage":false,"pull":true}}'), "false true true false false false");
  assert.equal(jq(f("compare"), '{"merge_base_commit":{"sha":"m1"}}'), "m1");
  w.land(hash, 0, 1);
  const r = await w.jig(["pr", "comments", "post", "7", "--shown", hash]);
  assert.equal(r.code, 0, r.all);
  assert.equal(
    jq(f("reviews"), '[{"id":5,"user":{"login":"alice"},"body":"Text\\n\\n<!-- jig-pr-review id=h1 head=h2 part=0 -->","html_url":"u5"},{"id":6,"user":{"login":"bob"},"body":null,"html_url":"u6"}]'),
    "5\talice\tid=h1 head=h2 part=0\tu5",
  );
  assert.equal(
    jq(
      f("comments"),
      '[{"id":7,"user":{"login":"alice"},"body":"x\\n\\n<!-- jig-pr-review id=h1 head=h2 part=1 -->","line":4,"side":"LEFT","start_line":2,"in_reply_to_id":null,"html_url":"u7","path":"a b.txt"},{"id":8,"user":{"login":"alice"},"body":"plain","line":1,"side":"RIGHT","start_line":null,"html_url":"u8","path":"c"},{"id":9,"user":{"login":"alice"},"body":"y\\n<!-- jig-pr-review id=h1 head=h2 part=2 verdict=fixed -->","line":4,"side":"LEFT","start_line":null,"in_reply_to_id":7,"html_url":"u9","path":"a b.txt"}]',
    ),
    "7\talice\tid=h1 head=h2 part=1\t4\tLEFT\t2\tnull\tu7\ta b.txt\n9\talice\tid=h1 head=h2 part=2 verdict=fixed\t4\tLEFT\tnull\t7\tu9\ta b.txt",
  );
  // The filters of jig pr followup, over a review and its comments: every line of a body on a line of its own, a reply
  // with the comment it answers.
  await w.jig(["pr", "followup", "7"]);
  assert.equal(
    jq(f("reviews.fu"), '[{"id":5,"user":{"login":"alice"},"body":"Text\\n\\n<!-- jig-pr-review id=h1 head=h2 part=0 -->","submitted_at":"t5","html_url":"u5"},{"id":6,"user":{"login":"bob"},"body":null,"html_url":"u6"}]'),
    "S\t5\talice\tid=h1 head=h2 part=0\tt5\tu5\nB\tText\nB\t\nB\t<!-- jig-pr-review id=h1 head=h2 part=0 -->",
  );
  assert.equal(
    jq(
      f("comments.fu"),
      '[{"id":7,"user":{"login":"alice"},"body":"x\\ny\\n<!-- jig-pr-review id=h1 head=h2 part=1 -->","created_at":"t7","in_reply_to_id":null,"original_line":4,"side":"LEFT","original_start_line":2,"line":null,"html_url":"u7","path":"a b.txt"},{"id":9,"user":{"login":"alice"},"body":"z <!-- jig-pr-review id=h1 head=h2 part=2 verdict=open -->","created_at":"t9","in_reply_to_id":7,"original_line":4,"side":"LEFT","original_start_line":null,"html_url":"u9","path":"a b.txt"},{"id":8,"user":{"login":"bob"},"body":"plain","html_url":"u8","path":"c"}]',
    ),
    "C\t7\talice\tid=h1 head=h2 part=1\tt7\tnull\t4\tLEFT\t2\tu7\ta b.txt\nB\tx\nB\ty\nB\t<!-- jig-pr-review id=h1 head=h2 part=1 -->\nC\t9\talice\tid=h1 head=h2 part=2 verdict=open\tt9\t7\t4\tLEFT\tnull\tu9\ta b.txt\nB\tz <!-- jig-pr-review id=h1 head=h2 part=2 verdict=open -->",
  );
});
