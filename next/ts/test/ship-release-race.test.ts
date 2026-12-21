// A release is not merged when the base moves (convention-test-layers, layer 2): after the pull request is opened, or while its checks
// are awaited. Moved from task-release-ship.test.ts. The behaviour rests on adr-20261112-release-notes-name-the-commit-they-describe.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskSet } from "../src/core/task/set.ts";
import { git } from "./kit.ts";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { advanceOrigin, originMain, shipRun } from "./ship-kit.ts";

const release = landBase("release");

test("a release is not merged when the base moves after the pull request is opened, or while the checks are awaited", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "agent");

  // Between the push and the merge: the base moves at `pr create`.
  let run = shipRun(t, dir);
  run.stub.onCreate = () => advanceOrigin(dir, "Raced onto main");
  let r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR}`);
  has(r.out, "not merged: 1 commit(s) reached the base after");
  has(r.out, "Raced onto main");
  assert.equal(run.stub.mergeArgv, undefined);

  // The notes are written up to the new tip. After the ship-time checks, before the merge: the base moves at `pr checks`.
  git(dir, "fetch", "-q", "origin");
  await taskSet(shipRun(t, dir).ctx, ["T-1", "notes_through", originMain(dir)], () => undefined);
  run = shipRun(t, dir);
  run.stub.existing = PR;
  let moved = false;
  const stub = run.stub;
  run.ctx.forge.rules.unshift({
    cmd: "gh",
    match: "pr checks",
    answer: (a) => {
      if (!moved) advanceOrigin(dir, "Landed during CI");
      moved = true;
      return stub.gh(a);
    },
  });
  r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: 1 commit(s) reached the base after");
  has(r.out, "Landed during CI");
  assert.equal(run.stub.mergeArgv, undefined);
});
