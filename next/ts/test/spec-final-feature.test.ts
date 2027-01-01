// `jig spec ship` of a feature epic's final pull request, one with no `Release:` line (convention-test-layers, layer 2),
// whole: an unattended run merges it whatever `release.merge` says, and the finish branch goes with it. A release epic's
// merge is spec-final-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { PR } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { git, writeFile } from "./kit.ts";

const epic = finalEpic();

test("a feature epic is merged at release.merge human, says no release, and leaves no finish branch", async (t) => {
  const dir = await epic(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: merge\nagent.ci_timeout: 0\nautopilot.unattended: true\nrelease.merge: human\n");
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, `merged ${PR}`);
  lacks(r.all, "release:");
  lacks(r.all, "release.merge");
  assert.notEqual(stub.mergeArgv, undefined);
  has(r.out, "spec ship: back on main");
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "main");
  assert.equal(git(dir, "for-each-ref", "refs/heads/finish").trim(), "");
});
