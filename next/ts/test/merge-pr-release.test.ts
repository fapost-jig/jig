// `jig task merge-pr` without `--by human` merges a change that raises the version only where `jig task ship` would
// (core/task/prdo.ts, core/task/release.ts; layer 2). The behaviour rests on
// adr-20261026-a-task-that-raises-the-version-is-a-release.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { landBase, localSet } from "./land-kit.ts";
import { mergePr, shipped } from "./merge-pr-kit.ts";
import { has } from "./promote-kit.ts";

const release = landBase("release");

const stateOf = (dir: string): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", "T-1", "state"), "utf8");

test("the agent's merge-pr leaves a release to the person unless a run nobody answers may merge it", async (t) => {
  const dir = await release(t);
  shipped(dir);
  const before = stateOf(dir);
  for (const [unattended, releaseMerge, why] of [
    ["true", "human", "release.merge is human in this clone; the release's merge is the person's"],
    ["false", "human", "outside an unattended run a release's merge is the human's"],
    ["false", "agent", "outside an unattended run a release's merge is the human's"],
  ] as const) {
    localSet(dir, "autopilot.unattended", unattended);
    localSet(dir, "release.merge", releaseMerge);
    const r = await mergePr(t, dir);
    has(r.refused, "persons-merge: task merge-pr: ");
    has(r.refused, "raises the version in scripts/VERSION: 0.33.0 -> 0.34.0");
    has(r.refused, why);
    has(r.refused, "Nothing was merged");
    has(r.refused, "jig task merge-pr T-1 --by human");
    assert.equal(r.merged, undefined);
    assert.equal(stateOf(dir), before);
  }
  localSet(dir, "autopilot.unattended", "true");
  const r = await mergePr(t, dir);
  assert.equal(r.refused, "");
  assert.notEqual(r.merged, undefined);
});

test("the person's merge-pr merges the release the agent may not", async (t) => {
  const dir = await release(t);
  shipped(dir);
  localSet(dir, "release.merge", "human");
  const r = await mergePr(t, dir, { args: ["--by", "human"] });
  assert.equal(r.refused, "");
  assert.notEqual(r.merged, undefined);
});
