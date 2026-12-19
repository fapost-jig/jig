// What `jig task ship` does with a branch that carries nothing new (convention-test-layers, layer 2): an empty branch has nothing to ship,
// at merge and at commit, and a release shipped again with only newer notes makes an empty commit that carries them. Moved from
// task-ship-git.test.ts and task-release-ship.test.ts. The behaviour rests on adr-20260925-a-ship-refuses-before-it-sends and
// adr-20261112-release-notes-name-the-commit-they-describe.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskSet } from "../src/core/task/set.ts";
import { git } from "./kit.ts";
import { landBase, localSet, rev } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { advanceOrigin, headOf, shipRun, commitPhase, refusedCommit, sentNothing } from "./ship-kit.ts";

const direct = landBase("direct");

test("an empty branch has nothing to ship, at merge and at commit, and nothing leaves the machine", async (t) => {
  const dir = await direct(t);
  git(dir, "rm", "-q", "--cached", "ship.txt");
  fs.rmSync(path.join(dir, "ship.txt"));
  const before = headOf(dir);
  let { run, message } = await refusedCommit(t, dir);
  has(message, "nothing to ship");
  has(message, "The index was empty");
  sentNothing(dir, run);
  assert.equal(run.stub.createArgv, undefined);

  localSet(dir, "agent.git", "commit");
  ({ run, message } = await refusedCommit(t, dir));
  has(message, "nothing to ship");
  assert.equal(headOf(dir), before);
  sentNothing(dir, run);
});

test("a release shipped again with only newer notes makes an empty commit that carries them", async (t) => {
  const dir = await direct(t);
  const notes = (tip: string): Promise<void> => taskSet(shipRun(t, dir).ctx, ["T-1", "notes_through", tip], () => undefined);
  await notes(rev(dir, "origin/main"));
  await commitPhase(t, dir);
  const first = headOf(dir);

  advanceOrigin(dir, "Landed after the first ship");
  git(dir, "fetch", "-q", "origin");
  const tip = rev(dir, "origin/main");
  await notes(tip);

  const run = await commitPhase(t, dir);
  has(run.out(), `no change but the release notes reaching ${git(dir, "rev-parse", "--short", tip).trim()}`);
  lacks(run.out(), "not sent");
  assert.notEqual(headOf(dir), first, "no new commit was made");
  has(git(dir, "log", "-1", "--format=%B"), `Release-Notes-Through: ${tip}`);
});
