// The read of a GitLab merge request right before its merge (convention-test-layers, layer 2): it is a new one, not the
// answer the run remembers from the look at CI, and one that gives no answer merges nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Forge } from "../src/core/forge/forge.ts";
import { Stub } from "./forge-stub.ts";
import { MR, SENDS, configSet, landBase, programsEnv, shippedHead, stubRules } from "./land-kit.ts";
import { coreCtx, forge } from "./kit.ts";

const base = landBase("shipped");

test("a merge request that cannot be read again before the merge is not merged", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  const ctx = coreCtx(dir, { forge: forge(stubRules(stub)), env: programsEnv() });
  // The first view answers as the stand-in does, and every later one not at all.
  const inner = stubRules(stub).find((r) => r.cmd === "glab")?.answer;
  let views = 0;
  ctx.forge.rules.unshift({
    cmd: "glab",
    match: /^mr view/,
    answer: (args) => {
      if (++views > 1 || inner === undefined) return { code: 1, stderr: "502 Bad Gateway\n" };
      return typeof inner === "function" ? inner(args) : inner;
    },
  });
  const f = new Forge(ctx, { at: undefined }, () => undefined);
  f.shipSends = SENDS;
  f.ciTimeoutOverride = "0";
  const x = await f.shipMerge("task land", MR, shippedHead(dir), "merge-commit", () => undefined);
  assert.deepEqual([x.merged, x.code], [false, "forge-unavailable"]);
  assert.equal(stub.glabMergeArgv, undefined);
});
