// A task on the staging flow that changes `git.base_branch` goes into main as it did, and merging it there is the
// human's (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { configSet, landBase } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("a task that renames the base branch is sent into main and not merged", async (t) => {
  const dir = await staging(t);
  configSet(dir, "git.base_branch", "develop");
  git(dir, "add", ".ai/config.yaml");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: T-1 changes git.base_branch; its pull request goes into main, and merging it there is the human's");
  has(r.out, "not merged: on the staging flow a pull request into main is a promotion, and what this ship adds was not on the staging branch; merging it is the human's");
  lacks(r.out, "is cut from main");
  assert.equal(run.stub.mergeArgv, undefined);
  has(run.stub.createArgv ?? "", "--base\nmain\n");
  assert.notEqual(headOf(dir), before);
});

test("a task that renames the base branch is not pushed while auto-merge is on for its pull request into main", async (t) => {
  const dir = await staging(t);
  configSet(dir, "git.base_branch", "develop");
  git(dir, "add", ".ai/config.yaml");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  run.stub.heads = "main\thttps://github.com/example/example/pull/99";
  run.stub.auto = "on";
  const r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "auto-merge is on for the pull request of task/T-1 into main, and a push would let the forge merge changes staging has not seen.");
  has(r.all, "Nothing was committed. Switch auto-merge off there and run again.");
  assert.equal(headOf(dir), before);
});

test("a base branch that does not set the key is named main, whatever the task's branch calls it", async (t) => {
  const dir = await staging(t);
  git(dir, "checkout", "-q", "main");
  const file = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^git\.base_branch:.*\n/m, ""));
  git(dir, "commit", "-q", "-m", "no base branch named", "--", ".ai/config.yaml");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "task/T-1");
  configSet(dir, "git.base_branch", "develop");
  const run = shipRun(t, dir);
  const sh = run.shipment();
  const lv = await sh.level();
  assert.ok(!("rc" in lv), run.err());
  const f = await sh.gates(lv);
  assert.ok(!("rc" in f), run.err());
  assert.deepEqual([f.into, f.staging, f.base], ["promotion", "", "main"]);
});
