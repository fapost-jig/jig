// `jig spec ship` of an epic's final pull request outside an unattended run (convention-test-layers, layer 2), whole: at
// `agent.git: merge` the pull request is opened and the merge is the human's.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { PR } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { writeFile } from "./kit.ts";

const epic = finalEpic();

test("the pull request is opened and not merged", async (t) => {
  const dir = await epic(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: merge\nagent.ci_timeout: 0\n");
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "spec ship: git level merge (agent.git)");
  has(r.out, `pr ${PR}`);
  has(r.out, "not merged: the epic's final merge is the human's outside an unattended run");
  assert.equal(stub.mergeArgv, undefined);
});
