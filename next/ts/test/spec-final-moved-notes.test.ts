// The base branch moving while the merge of a release epic's final pull request waits for CI (convention-test-layers,
// layer 2), whole: the notes are checked once more after CI, and no longer reach the base, so the run does not merge.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { advanceOrigin } from "./ship-kit.ts";
import { finalEpic, forgeOf, shipWith } from "./spec-final-kit.ts";

const epic = finalEpic({ release: "patch" });

test("a commit that lands on the base branch while the merge waits for CI holds the release", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  let moved = false;
  const r = await shipWith(dir, stub, {
    rules: [
      {
        cmd: "gh",
        match: /^pr checks/,
        answer: (a) => {
          if (!moved) advanceOrigin(dir, "work merged meanwhile");
          moved = true;
          return stub.gh(a);
        },
      },
    ],
  });
  assert.ok(moved, r.out + r.err);
  has(r.out + r.err, "1 commit(s) reached the base after the commit the release notes describe");
  assert.equal(stub.mergeArgv, undefined);
});
