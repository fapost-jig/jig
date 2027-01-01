// A round whose branch renames `git.base_branch` does not decide by that which rules its way in is held to: the branch the
// pull request goes into names the base branch too (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { configSet, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { commitConfig, openInto, round, shipAtMerge } from "./ship-adopted-kit.ts";
import { shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

/** The round's branch commits <edits> to its config, with its pull request open into <into>. */
async function renamed(t: TestCtx, into: string, edits: readonly (readonly [string, string])[], before: (dir: string) => void = () => undefined): Promise<string> {
  const dir = await staging(t);
  before(dir);
  for (const [k, v] of edits) configSet(dir, k, v);
  commitConfig(dir);
  round(dir, into);
  return dir;
}

/** Where the gates say the round goes. */
async function into(t: TestCtx, dir: string, base: string): Promise<string | undefined> {
  const run = shipRun(t, dir);
  openInto(run.stub, base);
  const sh = run.shipment();
  const lv = await sh.level();
  assert.ok(!("rc" in lv), run.err());
  const f = await sh.gates(lv);
  assert.ok(!("rc" in f), run.err());
  return f.into;
}

const RENAMED = ["git.base_branch", "develop"] as const;
const DIRECT = ["git.flow", "direct"] as const;

test("a round into main that renames the base branch is pushed and its merge left to the human", async (t) => {
  const dir = await renamed(t, "main", [RENAMED]);
  const { r, merged, moved } = await shipAtMerge(t, dir, "main");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: on the staging flow a pull request into main is a promotion");
  assert.equal(merged, undefined);
  assert.ok(moved);
});

test("a round into the staging branch that renames the base branch and turns the flow off is still held there", async (t) => {
  assert.equal(await into(t, await renamed(t, "staging", [RENAMED, DIRECT]), "staging"), "staging");
});

test("a round that names the staging branch itself as the base branch is still held there", async (t) => {
  assert.equal(await into(t, await renamed(t, "staging", [["git.base_branch", "staging"], DIRECT]), "staging"), "staging");
});

test("a staging branch without a config is read at the fork point, not from the round's own rename", async (t) => {
  const dir = await renamed(t, "staging", [RENAMED, DIRECT], (d) => {
    git(d, "checkout", "-q", "staging");
    git(d, "rm", "-q", "--cached", ".ai/config.yaml");
    git(d, "commit", "-q", "-m", "staging has no config");
    git(d, "push", "-q", "origin", "staging");
    git(d, "checkout", "-q", "-f", "task/T-1");
  });
  assert.equal(await into(t, dir, "staging"), "staging");
});
