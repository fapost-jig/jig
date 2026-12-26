// What `jig task ship` sends of a release (convention-test-layers, layer 2): a release whose notes are recorded goes out and says where
// the version rose, under release.merge human its merge is the person's, and a raise into an epic is no release. Moved from
// task-release-ship.test.ts. The behaviour rests on adr-20261026-a-task-that-raises-the-version-is-a-release.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, landBase, localSet, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun, sendPhase } from "./ship-kit.ts";

const release = landBase("release");

test("a release whose notes are recorded is sent and says where the version rose; under release.merge human the merge is the person's; a raise into an epic is no release", async (t) => {
  const dir = await release(t);
  localSet(dir, "agent.git", "merge");
  localSet(dir, "release.merge", "human");
  let run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "this change raises the version in scripts/VERSION: 0.33.0 -> 0.34.0");
  has(r.out, `pr ${PR}`);
  lacks(r.out, "not sent");
  has(r.out, "not merged: release.merge is human in this clone; the release's merge is the person's");
  assert.equal(run.stub.mergeArgv, undefined);

  // Outside an unattended run the hold is the human's, before release.merge is looked at.
  localSet(dir, "autopilot.unattended", "false");
  const attended = await sendPhase(shipRun(t, dir));
  assert.ok("url" in attended.answer && attended.answer.hold.includes("outside an unattended run a release's merge is the human's"), JSON.stringify(attended.answer));

  // A raise into an epic is not a raise into the default branch.
  git(dir, "branch", "-q", "epic/x", "main");
  git(dir, "push", "-q", "origin", "epic/x");
  git(dir, "fetch", "-q", "origin");
  rewriteState(dir, (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  run = shipRun(t, dir);
  const epic = await sendPhase(run);
  assert.ok("url" in epic.answer && epic.answer.raise === undefined, JSON.stringify(epic.answer));
  lacks(run.out(), "raises the version");
});
