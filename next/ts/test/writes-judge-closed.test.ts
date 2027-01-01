// What a write finds on its branch once its pull request is closed unmerged (`OwnTree.judge`,
// adr-20261104-a-write-goes-in-jigs-own-tree): the branch is over, and edits that never reached origin are not stranded.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, PR, clone, waiting } from "./writes-kit.ts";

test("a closed pull request ends the branch", async (t) => {
  const c = clone(t);
  waiting(c);
  c.gh.over("CLOSED");
  const j = await c.judged();
  assert.deepEqual([j.j, j.why], ["gone", "closed"], j.message);
});

test("edits that never reached origin above a closed pull request are refused, with their number and the way out", async (t) => {
  const c = clone(t);
  const [first, second] = c.written(["First", "Second"], { local: true }) as [string, string];
  c.git("push", "-q", "origin", `${first}:refs/heads/${BRANCH}`);
  c.putRecord({ commit: second, pushed: "0", sent: first, pr: PR });
  c.gh.over("CLOSED");
  const j = await c.judged();
  assert.equal(j.code, "write-still-waits", j.message);
  assert.ok(j.message.includes(`${BRANCH} has 1 edit(s) that never reached origin, above edits whose pull request was closed unmerged`), j.message);
  assert.ok(j.message.includes(`git branch -m ${BRANCH} <name>`), j.message);
});
