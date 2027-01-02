// What `jig task land` leaves of origin's staging branch when the forge merged the pull request (convention-test-layers,
// layer 2): the ref here is fetched, so that the task reads as on staging at once, both after Jig's own merge and where
// somebody merged it on the forge first; a fetch that fails changes nothing else.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { PR, SENDS, facts, landBase, landRun, shippedHead } from "./land-kit.ts";
import { gitFailsOn, has } from "./promote-kit.ts";

const base = landBase("shipped");

/** The forge merged the pull request: origin's staging has a merge commit this clone has not seen. */
function mergedOnForge(dir: string): string {
  const bare = path.join(dir, "origin.git");
  const merge = git(bare, "commit-tree", "staging^{tree}", "-p", "staging", "-p", "task/T-1", "-m", "Merged on the forge").trim();
  git(bare, "update-ref", "refs/heads/staging", merge);
  return merge;
}

const seen = (dir: string): string => git(dir, "rev-parse", "refs/remotes/origin/staging").trim();

test("after the forge merges, origin's staging here is what the merge left", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const r = landRun(dir, { stub });
  r.forge.shipSends = SENDS;
  const merge = mergedOnForge(dir);
  assert.notEqual(seen(dir), merge);
  await r.landing().send("task land", "T-1", facts(), shippedHead(dir));
  assert.equal(seen(dir), merge);
});

test("a pull request somebody merged on the forge first is seen on staging too", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.state = "MERGED";
  const r = landRun(dir, { stub });
  const merge = mergedOnForge(dir);
  assert.equal(await r.landing().gates("task land", "T-1", false, false, ""), "already");
  has(r.out(), `T-1 is already on staging (${PR} merged)`);
  assert.equal(seen(dir), merge);
});

test("a fetch that fails after the merge leaves it landed", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const r = landRun(dir, { stub, wrapExec: gitFailsOn("fetch") });
  r.forge.shipSends = SENDS;
  const l = r.landing();
  await l.send("task land", "T-1", facts(), shippedHead(dir));
  assert.deepEqual([l.outcome, l.rc], ["landed", 0]);
  has(r.out(), `landed ${PR} on staging (merged on the forge)`);
});
