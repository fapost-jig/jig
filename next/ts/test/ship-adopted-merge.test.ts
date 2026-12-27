// On the direct flow a round whose pull request goes into main is merged by a ship at merge as any task's is (task
// review-round-on-open-pr; layer 2). On the staging flow: ship-adopted-promotion.test.ts and ship-adopted-auto-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("a ship at merge of a round into main merges as any task, and matches the open pull request by its base", async (t) => {
  const dir = await direct(t);
  round(dir, "main");
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(run.stub.mergeArgv ?? "", PR);
  assert.ok(run.ctx.forge.calls.some((c) => c.includes("pr list") && c.includes("--base main")), run.ctx.forge.calls.join("\n"));
});
