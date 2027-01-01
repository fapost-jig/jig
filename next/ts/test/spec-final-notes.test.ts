// `jig spec ship` of a release epic whose notes do not reach the base branch's tip (convention-test-layers, layer 2), whole:
// no commit names what they describe, or main has moved past the one named. Nothing is sent, and the refusal says where the
// trailer goes. What counts as reached is ship-decide.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { git } from "./kit.ts";

const epic = finalEpic({ release: "minor", noNotes: true });
const stale = finalEpic({ release: "minor", staleNotes: true });

test("it is not sent: no finish branch, no pull request, and the checkout stays on the epic", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 1, r.all);
  has(r.err, "spec ship: not sent: the epic raises the version, and none of its commits names the commit its release notes describe");
  has(r.err, "the trailer counts only on a commit the epic already has, never in spec ship's own --message-file");
  has(r.err, "jig task set <task> notes_through <sha>, ship that task into the epic, then run spec ship again");
  assert.equal(git(path.join(dir, "origin.git"), "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "epic/x");
  assert.equal(stub.createArgv, undefined);
  assert.equal(stub.mergeArgv, undefined);
});

test("it is not sent either when the base moved past the commit the notes describe", async (t) => {
  const dir = await stale(t);
  const { stub } = forgeOf(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 1, r.all);
  has(r.err, "spec ship: not sent: the epic raises the version, and 1 commit(s) reached the base after the commit the release notes describe");
  has(r.err, "ship that task into the epic, then run spec ship again");
  assert.equal(git(path.join(dir, "origin.git"), "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(stub.createArgv, undefined);
});
