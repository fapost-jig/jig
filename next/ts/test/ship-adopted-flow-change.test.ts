// The pull request that turns the staging flow on is no promotion: a round on it ships as on the direct flow (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR, configSet, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { commitConfig, round, shipAtMerge } from "./ship-adopted-kit.ts";

const direct = landBase("direct");

test("a round on the pull request that turns the staging flow on ships as on the direct flow", async (t) => {
  const dir = await direct(t);
  for (const [k, v] of [["git.flow", "staging"], ["git.staging_branch", "staging"], ["git.promote_merge", "auto"]] as const) configSet(dir, k, v);
  commitConfig(dir);
  round(dir, "main");
  const { r, merged } = await shipAtMerge(t, dir, "main");
  assert.equal(r.rc, 0, r.all);
  has(merged ?? "", PR);
});
