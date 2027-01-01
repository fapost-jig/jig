// `jig task merge-pr` by the agent on a round does not merge while the epic branches cannot be had from origin, so that whether
// the branch carries an epic cannot be told (core/task/adopted.ts, core/task/prdo.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { landBase, rewriteState } from "./land-kit.ts";
import { mergePr, shipped } from "./merge-pr-kit.ts";
import { has } from "./promote-kit.ts";

const direct = landBase("direct");

test("a round is not merged by the agent when the epic branches cannot be fetched", async (t) => {
  const dir = await direct(t);
  shipped(dir, { notes: false });
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "branch_adopted: 2026-12-26T00:00:00Z\n$1"));
  // The base can be fetched, the epics cannot: a ref named `epic` leaves no room for `epic/x`.
  git(`${dir}/origin.git`, "branch", "-q", "epic/x", "main");
  git(dir, "update-ref", "refs/remotes/origin/epic", "HEAD");
  const r = await mergePr(t, dir);
  has(r.refused, "forge-unavailable: ");
  has(r.refused, "the epic branches could not be fetched from origin");
  assert.equal(r.merged, undefined);
});
