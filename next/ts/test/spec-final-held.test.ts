// `jig spec ship` of an epic's final pull request where the repository allows no merge commit (convention-test-layers,
// layer 2), whole: the epic keeps its ancestry only with one, so the run does not merge.

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";

const epic = finalEpic();

test("with squash and rebase only, the pull request is not merged", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  // A run that says its own level is the one the ship names.
  fs.appendFileSync(path.join(dir, ".ai/config.local.yaml"), "autopilot.git: merge\n");
  stub.repo = "false true true";
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "spec ship: git level merge (autopilot.git)");
  has(r.out, "not merged: the repository does not allow merge commits, and this merge keeps its ancestry only with one");
  assert.equal(stub.mergeArgv, undefined);
});
