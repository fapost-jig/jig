// `jig spec ship` of a major release epic in an unattended run at `agent.git: merge` (convention-test-layers, layer 2),
// whole: the pull request is a draft that says a human is needed, and is not merged.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";

const epic = finalEpic({ release: "major" });

test("the pull request is a draft whose body asks for a human above the message's own text", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "release: major\n");
  has(r.out, "not merged: a major release needs a human; the pull request is a draft");
  has(stub.createArgv ?? "", "--draft");
  assert.equal(stub.createBody?.startsWith("Needs a human: major release?\n\n"), true, stub.createBody);
  has(stub.createBody ?? "", "All of it.");
  assert.equal(stub.mergeArgv, undefined);
});
