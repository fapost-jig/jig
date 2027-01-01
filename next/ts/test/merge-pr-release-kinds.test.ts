// The release rule of the agent's `jig task merge-pr` on a major release and on a GitLab merge request (core/task/prdo.ts;
// layer 2; merge-pr-release.test.ts holds the rule itself).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { configSet, landBase, localSet } from "./land-kit.ts";
import { MR, mergePr, shipped } from "./merge-pr-kit.ts";
import { has, lacks } from "./promote-kit.ts";

const release = landBase("release");

test("a major release waits for a person, and the refusal speaks of no draft", async (t) => {
  const dir = await release(t);
  writeFile(dir, "scripts/VERSION", "1.0.0\n");
  git(dir, "add", "scripts/VERSION");
  shipped(dir);
  const r = await mergePr(t, dir);
  has(r.refused, "persons-merge: ");
  has(r.refused, "a major release needs a human");
  lacks(r.refused, "draft");
  assert.equal(r.merged, undefined);
});

test("the same rule reaches a GitLab merge request", async (t) => {
  const dir = await release(t);
  configSet(dir, "forge", "gitlab");
  shipped(dir, { url: MR });
  localSet(dir, "release.merge", "human");
  const r = await mergePr(t, dir);
  has(r.refused, "persons-merge: ");
  has(r.refused, "release.merge is human");
  assert.equal(r.merged, undefined);
});
