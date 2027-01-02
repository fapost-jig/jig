// What the forge cache says of a GitLab merge request's mergeability (convention-test-layers, layer 2): `conflicting` only
// where GitLab says the merge request has conflicts, not for the word `conflict` it shows for a second after a push.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Forge } from "../src/core/forge/forge.ts";
import { forgeCacheWrite, forgeInit } from "../src/core/housekeeping/forgefacts.ts";
import type { ForgeWorld } from "../src/core/housekeeping/forgefacts.ts";
import { Stub } from "./forge-stub.ts";
import { cacheRows, configSet, landBase, programsEnv, stubRules } from "./land-kit.ts";
import { coreCtx, forge } from "./kit.ts";

const base = landBase("shipped");

test("the cache has a real conflict and drops a false one", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const row = (branch: string, has: boolean): string =>
    `{"source_branch":"${branch}","target_branch":"main","state":"opened","sha":"abc","web_url":"https://gitlab.example/x/-/merge_requests/${branch.length}","detailed_merge_status":"conflict","has_conflicts":${has}}`;
  const stub = new Stub(dir);
  stub.glabExisting = `[${row("real", true)},${row("false-one", false)}]`;
  const ctx = coreCtx(dir, { forge: forge(stubRules(stub)), env: programsEnv() });
  const f = new Forge(ctx, { at: undefined }, () => undefined);
  const fw: ForgeWorld = { kind: "", token: "", prs: [], stale: false };
  await forgeInit(ctx, f, fw);
  await forgeCacheWrite(ctx, f, fw);
  assert.deepEqual(
    cacheRows(dir).map((r) => [r[0], r[7]]),
    [["real", "conflicting"], ["false-one", "-"]],
  );
});
