// The base branch moving while an epic's final pull request is being opened (convention-test-layers, layer 2), whole: asked
// again before the merge, the epic no longer contains it, and the run leaves the pull request open.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { advanceOrigin } from "./ship-kit.ts";
import { finalEpic, forgeOf, shipWith } from "./spec-final-kit.ts";

const epic = finalEpic();

test("a commit that lands on the base branch after the ship started holds the merge", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const r = await shipWith(dir, stub, {
    rules: [{ cmd: "gh", match: /^pr create/, answer: (a) => (advanceOrigin(dir, "work merged meanwhile"), stub.gh(a)) }],
  });
  assert.equal(r.rc, 0, r.out + r.err);
  has(r.out, `pr ${PR}`);
  has(r.out, "not merged: epic/x does not contain the latest main");
  assert.equal(stub.mergeArgv, undefined);
});
