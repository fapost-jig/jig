// Where a task waits at the staging branch (`parked`, adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-
// its-status) and when the close of a task waits for the base: on the staging flow the base is reached only by the promotion.
// The table of actions and the command are held to the same words. Moved from tests/task.t.sh (task bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Park, offered, waitFor, withheld } from "./park-helpers.ts";

const GH = "https://github.com/example/example/pull";

test("a ready task is parked from git and the forge cache: on staging waits for the signal, an open pull request into staging for review", async (t) => {
  const p = new Park(t);
  fs.mkdirSync(p.file(".ai/workspace/tasks/unstarted"), { recursive: true });
  fs.writeFileSync(p.file(".ai/workspace/tasks/unstarted/state"), "task_id: unstarted\nstatus: ready\nknowledge_consolidated: false\ncreated_at: 2026-11-20\nupdated_at: 2026-11-20\n");
  const l = await p.list();
  assert.equal(l.r.code, 0, l.r.err);
  const signal = '{"reason":"signal","hint":null,"review":null}';
  const all = await p.parkedAll();
  assert.equal(all.get("on"), signal);
  assert.equal(all.get("promoted"), signal);
  for (const id of ["behind", "never", "fresh", "unstarted"]) assert.equal(all.get(id), "null", id);
  assert.ok(l.r.out.includes(`"staging":"on","parked":${signal},"spec":null,"worktree":null`), l.r.out);

  // A fix with a pull request into staging open waits for review. Nobody has said it is approved (the review column is `-`).
  p.cache("task/behind", "staging", "open");
  p.cache("task/promoted", "main", "open");
  const open = await p.parkedAll();
  assert.equal(open.get("behind"), '{"reason":"review","hint":null,"review":null}');
  assert.equal(open.get("promoted"), "null");
  // Approved, and agent.git below `merge` (none by default): the person lands it.
  p.cache("task/behind", "staging", "open", "-", "approved");
  const landing = '{"reason":"review","hint":"landing","review":{"state":"approved","waiting_for":[]}}';
  assert.equal(await p.parked("behind"), landing);
  p.local("agent.git: merge\n");
  assert.equal(await p.parked("behind"), '{"reason":"review","hint":null,"review":{"state":"approved","waiting_for":[]}}');

  // The owner's link: a pull request ship just opened, before housekeeping heard of it, is open; one the cache says closed is not.
  p.appendState("never", "pr_url: https://forge.test/pr/7\n");
  assert.equal(await p.parked("never"), '{"reason":"review","hint":null,"review":null}');
  p.cache("task/never", "staging", "closed", "https://forge.test/pr/7");
  assert.equal(await p.parked("never"), "null");
  // A promotion the owner opened ends parking before the cache knows it.
  p.appendState("on", "promote_url: https://forge.test/pr/8\n");
  assert.equal(await p.parked("on"), "null");

  // An `active` task is one resumed for a fix: not parked.
  p.rewriteState("promoted", (s) => s.replace(/^status: ready$/m, "status: active"));
  p.writeCache("");
  assert.equal(await p.parked("promoted"), "null");

  // The text listing says it on the task's line.
  p.cache("task/behind", "staging", "open", "-", "approved");
  let r = await p.jig("task", "list");
  assert.ok(r.out.includes("behind class=T2 status=ready branch=task/behind parked=review\n"), r.out);
  p.local("agent.git: pr\n");
  r = await p.jig("task", "list");
  assert.ok(r.out.includes("parked=review,landing"), r.out);
});

test("off the staging flow nothing is parked and nothing new is printed", async (t) => {
  const p = new Park(t);
  p.cfg("git.flow", "direct");
  const l = await p.list();
  assert.equal(l.r.code, 0, l.r.err);
  assert.ok(!l.r.out.includes('"parked"'), l.r.out);
  const r = await p.jig("task", "list");
  assert.ok(!r.out.includes("parked"), r.out);
});

test("CI landing a task on staging with no pull request leaves its close waiting for the base: in the table, the command and the JSON write", async (t) => {
  const p = new Park(t);
  p.appendConfig("git.staging_land: external");
  p.ciLands("never");
  p.ready("never");
  assert.deepEqual(await p.closeAction("never"), withheld("never", waitFor("never")));
  let r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(waitFor("never")), r.all);
  r = await p.jig("task", "set", "never", "status", "consolidated", "--json");
  assert.equal(r.code, 1, r.all);
  assert.equal((JSON.parse(r.out) as { error: { code: string } }).error.code, "not-closable");
  assert.ok(r.all.includes("is on staging and not in main yet"), r.all);
  assert.ok(!p.state("never").includes("status: consolidated"));
});

test("the staging pull request merged is not the work in the base: the forge says MERGED and there is no promotion, so the close refuses", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "OPEN";
  p.gh.merged = "";
  p.ready("on");
  p.gh.state = "MERGED";
  p.appendState("on", `pr_url: ${GH}/7\n`);
  const r = await p.jig("task", "set", "on", "status", "consolidated");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(waitFor("on")), r.all);
  assert.ok(!p.state("on").includes("status: consolidated"));
});

test("a promotion that merged with a merge commit puts the branch in the base: the command closes, and the table once the cache has the staging pull request merged", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "MERGED";
  p.ready("on");
  p.appendState("on", `pr_url: ${GH}/7\n`);
  p.git("merge", "-q", "--no-ff", "-m", "promote", "task/on");
  p.git("push", "-q", "origin", "main");
  p.cache("task/on", "staging", "merged", `${GH}/7`);
  assert.deepEqual(await p.closeAction("on"), offered("on"));
  const r = await p.jig("task", "set", "on", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
  assert.match(p.state("on"), /status: consolidated/);
});

test("a squash promotion leaves the branch out of the base: the cache's merged pull request into the base says it landed, in the table and the command alike", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "MERGED";
  p.ready("on");
  p.appendState("on", `pr_url: ${GH}/7\n`);
  p.cache("task/on", "staging", "merged", `${GH}/7`);
  assert.deepEqual(await p.closeAction("on"), withheld("on", waitFor("on")));
  p.cache("task/on", "main", "merged", `${GH}/8`);
  assert.deepEqual(await p.closeAction("on"), offered("on"));
  const r = await p.jig("task", "set", "on", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
});

test("a promotion the owner linked is judged by its own state: open it waits and names it, merged it lets the close through", async (t) => {
  const p = new Park(t);
  p.ready("on");
  p.appendState("on", "pr_url: https://forge.test/pr/7\npromote_url: https://forge.test/pr/8\n");
  p.cache("task/on", "staging", "merged", "https://forge.test/pr/7");
  p.cache("task/on", "main", "open", "https://forge.test/pr/8");
  const why = waitFor("on", "its promotion https://forge.test/pr/8 is open; close it once the promotion merged");
  assert.deepEqual(await p.closeAction("on"), withheld("on", why));
  p.cache("task/on", "main", "merged", "https://forge.test/pr/8");
  assert.deepEqual(await p.closeAction("on"), offered("on"));
  // A promotion the cache has no line for is not merged as far as the table knows: named as open.
  p.writeCache("");
  p.cache("task/on", "staging", "merged", "https://forge.test/pr/7");
  assert.deepEqual(await p.closeAction("on"), withheld("on", why));
});

test("the command asks the forge about the promotion; one it cannot reach is unknown, with why, and not taken for a refusal", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "FAIL";
  p.ready("on");
  p.appendState("on", `promote_url: ${GH}/8\n`);
  const r = await p.jig("task", "set", "on", "status", "consolidated");
  assert.equal(r.code, 1, r.all);
  assert.ok(
    r.all.includes(`whether its promotion ${GH}/8 merged is unknown, the forge could not be asked (gh exited 1 with no message); run this same command again once the forge answers`),
    r.all,
  );
});

test("a squash promotion is found in the base by git, and the table offers the close once housekeeping flagged the task needs-consolidation", async (t) => {
  const p = new Park(t);
  p.appendConfig("git.staging_land: external");
  p.ciLands("never");
  p.ready("never");
  p.git("merge", "-q", "--squash", "task/never");
  p.git("commit", "-q", "-m", "promote never (squash)");
  p.git("push", "-q", "origin", "main");
  p.git("fetch", "-q", "origin");
  assert.deepEqual(await p.closeAction("never"), withheld("never", waitFor("never")));
  fs.writeFileSync(
    p.file(".ai/runtime/housekeeping.log"),
    "--- run 2026-11-14T10:00:00Z forge=none\n2026-11-14T10:00:00Z task=never status=ready remote=merged via=ancestry action=preserve flags=needs-consolidation\n",
  );
  assert.deepEqual(await p.closeAction("never"), offered("never"));
  const r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
  assert.match(p.state("never"), /status: consolidated/);
});

test("closing a task already closed lands again on the staging flow: one an older Jig closed while its work was only on staging is not refused", async (t) => {
  const p = new Park(t);
  p.appendConfig("git.staging_land: external");
  p.ciLands("never");
  p.ready("never");
  p.rewriteState("never", (s) => s.replace(/^status: ready$/m, "status: consolidated"));
  const r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
});

test("a task pushed and not landed yet waits for its landing, and closes once its branch is in the base", async (t) => {
  const p = new Park(t);
  p.appendConfig("git.staging_land: external");
  p.ready("never");
  p.git("push", "-q", "origin", "task/never");
  const why = "task set: never is pushed and not in main yet: once it lands on staging, prepare for prod, then close it once the promotion merged";
  assert.deepEqual(await p.closeAction("never"), withheld("never", why));
  let r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(why), r.all);
  p.git("merge", "-q", "--no-ff", "-m", "promote never", "task/never");
  p.git("push", "-q", "origin", "main");
  assert.deepEqual(await p.closeAction("never"), offered("never"));
  r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
});

test("a pull request recorded as going into the base itself is the landing: once the forge says it merged, the close needs no promotion", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "MERGED";
  p.ready("never");
  p.appendState("never", `pr_url: ${GH}/7\npr_into: main\n`);
  const r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
});

test("a closed staging pull request replaced by one merged into the base is adopted by the close, and the staging wait does not apply to it", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "CLOSED";
  p.gh.merged = `main\t${GH}/8\t2026-06-01T00:00:00Z`;
  p.ready("on");
  p.appendState("on", `pr_url: ${GH}/7\npr_into: staging\n`);
  const r = await p.jig("task", "set", "on", "status", "consolidated");
  assert.equal(r.code, 0, r.err);
  const s = p.state("on");
  assert.ok(s.includes(`pr_url: ${GH}/8`), s);
  assert.ok(s.includes("pr_into: main"), s);
  assert.ok(s.includes("status: consolidated"), s);
});

test("a task that never reached the staging branch and opened no pull request has nothing to wait for", async (t) => {
  const p = new Park(t);
  p.ready("never");
  assert.deepEqual(await p.closeAction("never"), offered("never"));
  const r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
});

test("an epic's task is not the staging flow's business: once its pull request merged it closes, with no wait for the base", async (t) => {
  const p = new Park(t);
  p.cfg("forge", "github");
  p.gh.state = "MERGED";
  p.git("branch", "epic/x", "main");
  p.ready("never");
  p.appendState("never", `base_branch: epic/x\npr_url: ${GH}/7\n`);
  const r = await p.jig("task", "set", "never", "status", "consolidated");
  assert.equal(r.code, 0, r.all);
  assert.match(p.state("never"), /status: consolidated/);
});
