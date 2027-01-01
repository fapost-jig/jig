// `jig spec ship` of an epic's final pull request with a roadmap item left unchecked (convention-test-layers, layer 2),
// whole: the pull request is opened and not merged. What counts as unfinished is spec-final-ready.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { PR } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";

const epic = finalEpic({ extra: "`t-2` — the item nobody finished" });

test("the pull request is left open and the run says what is not finished", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR}`);
  has(r.out, "not merged: the epic is not finished: 1 roadmap item(s) unchecked");
  assert.equal(stub.mergeArgv, undefined);
});
