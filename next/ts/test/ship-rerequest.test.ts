// `jig task ship --reviewer` on a pull request already open (convention-test-layers, layer 2): the named people are asked again
// before the landing reads the review, so an approval given before does not land the ship, and the ship says so. Without
// `--reviewer` nobody is asked (ship-send.test.ts). A refused request is ship-rerequest-refused.test.ts, GitLab
// ship-rerequest-gitlab.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheRows, landBase, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const OPEN = "https://github.com/example/example/pull/7";
const unshipped = landBase("unshipped");

test("reviewers named for an open pull request are asked again, and an approved one waits for them instead of landing", async (t) => {
  const dir = await unshipped(t);
  const run = shipRun(t, dir);
  run.stub.existing = OPEN;
  run.stub.review = "APPROVED|APPROVED|";
  // GitHub counts a requested reviewer as pending, whatever they answered before.
  run.ctx.forge.rules.unshift({
    cmd: "gh",
    match: /^pr edit/,
    answer: (a) => {
      run.stub.review = "APPROVED|APPROVED|alice";
      return run.stub.gh(a);
    },
  });
  const r = await run.ship("--reviewer", "alice");
  assert.equal(r.rc, 3, r.all);
  assert.equal(run.stub.editArgv, `${OPEN}\n--add-reviewer\nalice\n`);
  has(r.out, `pr ${OPEN} (already open)`);
  has(r.out, "task ship: review requested from alice on the pull request already open");
  has(r.out, "landing on staging now waits for an answer from alice, even if the pull request was approved before; then: jig task land T-1");
  has(r.all, "is not approved (waiting for alice)");
  assert.equal(run.stub.mergeArgv, undefined);
});

test("below merge the ship asks and stops at the pull request; the board's cache waits for the reviewer", async (t) => {
  const dir = await unshipped(t);
  localSet(dir, "agent.git", "pr");
  const run = shipRun(t, dir);
  run.stub.existing = OPEN;
  const r = await run.ship("--reviewer", "alice", "--reviewer", "bob");
  assert.equal(r.rc, 0, r.all);
  assert.equal(run.stub.editArgv, `${OPEN}\n--add-reviewer\nalice,bob\n`);
  has(r.out, "review requested from alice, bob on the pull request already open");
  lacks(r.out, "no review requested");
  // Below merge a plain `jig task land` is refused: the one command named is the one that works there.
  has(r.out, "landing on staging now waits for an answer from alice, bob, even if the pull request was approved before\n");
  has(r.out, 'when they ask you to land it: jig task land T-1 --asked "<their words>"');
  const row = cacheRows(dir).find((c) => c.includes(OPEN));
  assert.ok(row?.includes("waiting") && row.includes("alice,bob"), JSON.stringify(cacheRows(dir)));
});
