// What `git.staging_land: external` does not send (convention-test-layers, layer 2), whole: a ship without the staging branch
// on origin is refused, since what the branch carries cannot be told, and a draft is committed and kept here, since CI lands
// whatever is pushed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { landBase } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { externalLand, headOf, originHas, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

test("with no staging branch on origin the ship is refused before the commit", async (t) => {
  const dir = await base(t);
  externalLand(dir, "push");
  git(dir, "push", "-q", "origin", "--delete", "staging");
  git(dir, "update-ref", "-d", "refs/remotes/origin/staging");
  const before = headOf(dir);
  const r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: could not fetch staging from origin; whether task/T-1 carries staging cannot be told without it.");
  has(r.all, "Nothing was committed.");
  assert.equal(headOf(dir), before);
});

test("a draft is committed and not pushed", async (t) => {
  const dir = await base(t);
  externalLand(dir, "merge");
  const before = headOf(dir);
  const stub = new Stub(dir);
  const r = await shipRun(t, dir, { stub }).ship("--draft");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "stopped at commit: a draft is not pushed, since git.staging_land is external and CI lands whatever is pushed to task/T-1");
  assert.notEqual(headOf(dir), before, "the draft was not committed");
  assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Ship T-1");
  assert.ok(!originHas(dir, "task/T-1"), "a draft must not be pushed");
  assert.equal(stub.createArgv, undefined);
  lacks(r.out, "handed");
});
