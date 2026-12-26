// `jig task ship --reviewer`, `jig pr reviewers` and the wait of `jig task land` for every reviewer a pull request asks
// (adr-20261113-reviewers-are-read-from-the-forge). Moved from tests/task.t.sh (task bash-tests-to-ts); the forge is the fake of
// task-prdo-helpers.ts, which answers as the bash tests' `gh` and `glab` stubs did.

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";
const MR = "https://gitlab.example/example/example/-/merge_requests/99";

test("a landing waits for every reviewer the pull request asks, and a changes request wins over a pending one", async (t) => {
  const s = await shipSetup(t, "merge");
  s.stub.review = "|APPROVED|bob";

  let r = await s.run(...SHIP, "--reviewer", "alice", "--reviewer", "Bob S");
  assert.equal(r.code, 3, r.all);
  assert.ok(s.stub.createArgv?.includes("--reviewer\nalice,bob"), s.stub.createArgv);
  assert.match(r.out, /task ship: --reviewer Bob S: bob/);
  assert.match(r.out, /task ship: review requested from alice, bob/);
  assert.match(r.all, /is not approved \(waiting for bob\)\. Ask the person/);
  assert.equal(s.stub.mergeArgv, undefined);

  // Branch protection's decision does not end the wait either.
  const land = async (review: string, code: number, want: RegExp): Promise<void> => {
    s.stub.review = review;
    const l = await s.run("task", "land", "T-1");
    assert.equal(l.code, code, l.all);
    assert.match(l.all, want);
  };
  await land("APPROVED|APPROVED|bob", 3, /is not approved \(waiting for bob\)/);
  // Changes requested win over a pending request...
  await land("|CHANGES_REQUESTED|bob", 3, /is not approved \(changes requested\)/);
  // ...and over branch protection's decision, which leaves out a reviewer without write access.
  await land("APPROVED|APPROVED,CHANGES_REQUESTED|", 3, /is not approved \(changes requested\)/);
  await land("REVIEW_REQUIRED|CHANGES_REQUESTED|", 3, /is not approved \(changes requested\)/);
  await land("|APPROVED,APPROVED|", 0, new RegExp(`landed ${PR} on staging \\(merged on the forge\\)`));
});

test("a ship says where it asks nobody for a review", async (t) => {
  // Below pr the ship opens no pull request.
  let s = await shipSetup(t, "push");
  let r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /task ship: --reviewer: nobody was asked for a review: this ship opens no pull request at this level/);
  assert.ok(!s.calls().includes("graphql"), s.calls());

  // CI lands the branch under git.staging_land: external.
  s = await shipSetup(t, "merge", "git.flow: staging\ngit.staging_branch: staging\ngit.staging_land: external");
  r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /task ship: --reviewer: nobody was asked for a review: git\.staging_land is external, so no pull request is opened/);

  // A pull request that was already open is asked on, and the direct flow's merge waits for nobody; no forge, no reviewer.
  s = await shipSetup(t, "merge", "git.flow: direct");
  s.stub.existing = "https://github.com/example/example/pull/7";
  r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /task ship: review requested from alice on the pull request already open/);
  assert.doesNotMatch(r.out, /now waits for an answer/);

  s = await shipSetup(t, "merge", "git.flow: direct");
  s.cfg("forge", "none");
  s.git("add", ".ai/config.yaml");
  r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /task ship: --reviewer: nobody was asked for a review: no forge available, so the pull request is the human's/);
});

test("GitLab: a merge request waits for a reviewer without an approval, and for approval rules that want more", async (t) => {
  const s = await shipSetup(t, "merge");
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  s.stub.approvals = '{"approvals_left":0,"approved_by":[{"user":{"id":2,"username":"alice"}}]}';
  s.stub.reviewers = '[{"id":2,"username":"alice"},{"id":3,"username":"bob"}]';

  let r = await s.run(...SHIP, "--reviewer", "alice", "--reviewer", "Bob");
  assert.equal(r.code, 3, r.all);
  assert.ok(s.stub.glabCreateArgv?.includes("--reviewer\nalice,bob"), s.stub.glabCreateArgv);
  assert.match(r.all, /is not approved \(waiting for bob\)\. Ask the person/);

  // A `]` in a name does not end the list early.
  s.stub.reviewers = '[{"id":2,"username":"alice","name":"Alice [QA]"},{"id":3,"username":"bob","name":"Bob"}]';
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /is not approved \(waiting for bob\)/);

  s.stub.reviewers = '[{"id":2,"username":"alice"}]';
  s.stub.approvals = '{"approvals_left":1,"approved_by":[{"user":{"id":2,"username":"alice"}}]}';
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /is not approved \(waiting for more approvals\)/);

  s.stub.approvals = '{"approvals_left":0,"approved_by":[{"user":{"id":2,"username":"alice"}}]}';
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, new RegExp(`landed ${MR} on staging \\(merged on the forge\\)`));
});

test("pr reviewers lists who reviewed the last merged pull requests, most frequent first, then everyone it may ask", async (t) => {
  const s = await shipSetup(t, "merge");
  s.stub.history = "alice\nbob\nalice\nme\ndependabot[bot]\ngone";

  let r = await s.run("pr", "reviewers");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("reviewers of the last merged pull requests into staging, most frequent first:"), r.out);
  assert.ok(r.out.includes("  alice (Alice Smith) — 2 review(s)\n  bob (Bob Sikora) — 1 review(s)"), r.out);
  assert.ok(!r.out.includes("dependabot") && !r.out.includes("gone"), r.out);
  assert.ok(s.calls().includes("pr list --base staging --state merged --limit 30"), s.calls());

  r = await s.run("pr", "reviewers", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.out.includes('"data":{"base":"staging","source":"history","author":"me","candidates":[{"login":"alice","name":"Alice Smith","reviews":2},{"login":"bob","name":"Bob Sikora","reviews":1}]}}'),
    r.out,
  );

  s.stub.history = "";
  r = await s.run("pr", "reviewers", "--base", "main", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.out.includes(
      '"data":{"base":"main","source":"assignable","author":"me","candidates":[{"login":"alice","name":"Alice Smith","reviews":null},{"login":"bob","name":"Bob Sikora","reviews":null},{"login":"carol","name":"Carol Sikora","reviews":null}]}}',
    ),
    r.out,
  );
});

test("pr reviewers reads GitLab's merged merge requests, never the author", async (t) => {
  const s = await shipSetup(t, "merge");
  s.cfg("forge", "gitlab");
  s.stub.glabHistory = [
    '{"iid":1,"author":{"id":2,"username":"alice"},"reviewers":[{"id":3,"username":"bob"},{"id":2,"username":"alice"}]}',
    '{"iid":2,"author":{"id":1,"username":"me"},"reviewers":[{"id":3,"username":"bob"},{"id":4,"username":"carol"}]}',
  ].join("\n");
  const r = await s.run("pr", "reviewers", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes('"candidates":[{"login":"bob","name":"Bob Sikora","reviews":2},{"login":"carol","name":"Carol Sikora","reviews":1}]'), r.out);
  assert.ok(s.calls().includes("merge_requests?state=merged&per_page=30&target_branch=%73%74%61%67%69%6e%67"), s.calls());
});

test("a large assignable list still resolves a reviewer name and lists who reviewed", async (t) => {
  const s = await shipSetup(t, "merge");
  const rows: string[] = [];
  for (let i = 1; i <= 40000; i++) rows.push(`user${i}\tPerson Number ${i} of the repository`);
  rows.push("me\tMe Myself");
  s.stub.assignable = rows.join("\n");
  assert.ok(s.stub.assignable.length > 1048576);

  let r = await s.run(...SHIP, "--reviewer", "user39999");
  assert.equal(r.code, 3, r.all);
  assert.ok(s.stub.createArgv?.includes("--reviewer\nuser39999\n"), s.stub.createArgv);

  s.stub.history = "user39999";
  r = await s.run("pr", "reviewers", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes('"source":"history","author":"me","candidates":[{"login":"user39999","name":"Person Number 39999 of the repository","reviews":1}]'), r.out);
});

test("a ship and pr reviewers refuse what they are not given, before anything is asked; without a forge pr reviewers has its own code", async (t) => {
  const s = await shipSetup(t, "merge");
  let r = await s.run(...SHIP, "--reviewer");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer requires a value/);
  r = await s.run(...SHIP, "--reviewer", "@");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer needs a login or a name/);
  r = await s.run("pr", "reviewers", "--base", "--json");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes('"error":{"code":"usage","message":"pr reviewers: --base requires a value"}'), r.all);
  r = await s.run("pr", "reviewers", "--bogus", "--json");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes('"error":{"code":"usage","message":"pr reviewers: unknown argument: --bogus;'), r.all);
  assert.equal(s.stub.createArgv, undefined);

  s.cfg("forge", "none");
  r = await s.run("pr", "reviewers", "--json");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes('"error":{"code":"forge-unavailable","message":"pr reviewers: the forge could not be asked: no forge configured (forge: none)"}'), r.all);
});

test("a ship refuses a reviewer name that is not one person, a team, and a name nobody matches", async (t) => {
  const s = await shipSetup(t, "merge");
  let r = await s.run(...SHIP, "--reviewer", "sikora");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer sikora matches several people: bob \(Bob Sikora\), carol \(Carol Sikora\); name one of them by login/);
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), "");

  r = await s.run(...SHIP, "--reviewer", "acme/reviewers");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /a team is not asked for a review, only people: name each of them/);

  r = await s.run(...SHIP, "--reviewer", "zed");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer zed: nobody this repository may ask for a review matches it; give the login/);
  assert.equal(s.stub.createArgv, undefined);
});

test("the author is never asked to review, a login named twice is asked once, and a name the author shares is the colleague's", async (t) => {
  let s = await shipSetup(t, "pr", "git.flow: direct");
  let r = await s.run(...SHIP, "--reviewer", "@me", "--reviewer", "alice", "--reviewer", "Alice");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /task ship: --reviewer @me: me opens the pull request, and its author is not asked to review it/);
  assert.ok(s.stub.createArgv?.includes("--reviewer\nalice\n"), s.stub.createArgv);

  s = await shipSetup(t, "merge");
  s.stub.assignable = "me\tIvan Sikora\nbob\tPetr Sikora";
  r = await s.run(...SHIP, "--reviewer", "Sikora");
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /task ship: --reviewer Sikora: bob/);
  assert.ok(s.stub.createArgv?.includes("--reviewer\nbob\n"), s.stub.createArgv);
});

test("a ship says why a reviewer name could not be resolved", async (t) => {
  const s = await shipSetup(t, "merge");
  s.stub.assignableFails = true;
  let r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer alice: the forge could not be asked who it may be: HTTP 502: bad gateway/);
  assert.equal(s.stub.createArgv, undefined);
  s.stub.assignableFails = false;

  s.stub.assignable = "bad!x\tNobody";
  r = await s.run(...SHIP, "--reviewer", "bad");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer bad: the forge answered 'bad!x', which is no login/);
  assert.equal(s.stub.createArgv, undefined);
  s.stub.assignable = undefined;

  s.stub.selfFails = true;
  r = await s.run(...SHIP, "--reviewer", "alice");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task ship: --reviewer: the forge could not say which account opens the pull request: HTTP 401: Bad credentials/);
  assert.equal(s.stub.createArgv, undefined);
});
