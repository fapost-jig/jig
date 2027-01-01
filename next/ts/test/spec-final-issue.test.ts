// `jig spec ship` of an epic's final pull request whose roadmap's `Issue:` line is no whole issue (convention-test-layers,
// layer 2), whole: refused before anything is sent. The check itself is spec-final-decide.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { git } from "./kit.ts";

const epic = finalEpic({ issue: "PROJ-12x" });

test("an Issue: line that is no whole issue refuses the ship: no finish branch and no pull request", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 1, r.all);
  has(r.err, "Issue: PROJ-12x, which is not a whole issue by task.issue_pattern");
  assert.equal(git(path.join(dir, "origin.git"), "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(git(dir, "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(stub.createArgv, undefined);
});
