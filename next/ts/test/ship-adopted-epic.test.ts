// A round never merges the final pull request of an epic, on `finish/*` (carried by a finishing branch: ship-adopted-carried.test.ts)'s branch: the human
// does, with a merge commit (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const project = landBase("unshipped");

async function held(t: Parameters<typeof shipRun>[0], dir: string): Promise<void> {
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: this is an epic's final pull request; a human merges it, with a merge commit");
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(git(dir, "rev-parse", `origin/${git(dir, "branch", "--show-current").trim()}`).trim(), headOf(dir));
}

test("a round on finish/* pushes and leaves the merge to the human", async (t) => {
  const dir = await project(t);
  git(dir, "branch", "-q", "-m", "finish/x");
  rewriteState(dir, (x) => x.replace(/^branch: .*$/m, "branch: finish/x"));
  round(dir, "main", "finish/x");
  await held(t, dir);
});
