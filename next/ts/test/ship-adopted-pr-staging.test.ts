// A whole `jig task ship` of a round whose pull request is already open, on the staging flow: it pushes to that branch, opens no second
// pull request and keeps the pull request's base (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { PR, cacheRows, landBase, localSet, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const project = landBase("unshipped");


test("a round pushes to the pull request that is open, opens no other, and its base stays main on the staging flow", async (t) => {
  const dir = await project(t);
  round(dir, "main");
  localSet(dir, "agent.git", "pr");
  localSet(dir, "agent.git_staging", "pr");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR} (already open)`);
  lacks(r.out, "goes into staging");
  assert.equal(run.stub.createArgv, undefined, "no second pull request");
  assert.equal(git(dir, "rev-parse", "origin/task/T-1").trim(), headOf(dir));
  assert.match(stateOf(dir), /^pr_into: main$/m);
  const row = cacheRows(dir).find((c) => c.includes(PR));
  assert.deepEqual(row?.slice(0, 3), ["task/T-1", "main", "open"]);
});
