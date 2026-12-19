// What `jig task ship` does with a release's notes (convention-test-layers, layer 2): a change that raises the version into the default
// branch is refused before anything is pushed while its notes are not recorded or are behind the base, and at push the notes are not
// asked for. Moved from task-release-ship.test.ts. The behaviour rests on adr-20261026-a-task-that-raises-the-version-is-a-release and
// adr-20261112-release-notes-name-the-commit-they-describe.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskSet } from "../src/core/task/set.ts";
import { git } from "./kit.ts";
import { landBase, localSet, refusal, rev, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { advanceOrigin, originHas, prepared, shipRun, sendPhase } from "./ship-kit.ts";
import type { ShipRun } from "./ship-kit.ts";

const release = landBase("release");

/** The refusal of `send`, after the phases before it. */
async function refusedSend(run: ShipRun): Promise<string> {
  const { sh, f, m } = await prepared(run);
  await sh.commit(f, m);
  return (await refusal(sh.send(f, m))).message;
}

test("a release whose notes are not recorded, or are behind the base, is refused before anything is pushed; at push the notes are not asked for", async (t) => {
  const dir = await release(t);
  const notes = (tip: string): Promise<void> => taskSet(shipRun(t, dir).ctx, ["T-1", "notes_through", tip], () => undefined);
  const stale = rev(dir, "origin/main");
  // The release's notes are not recorded yet: the base ships them as recorded, so the task forgets them.
  rewriteState(dir, (x) => x.replace(/^notes_through:.*\n/m, ""));
  localSet(dir, "agent.git", "pr");

  // The notes are not recorded: refused before anything is pushed.
  let run = shipRun(t, dir);
  let message = await refusedSend(run);
  has(message, "not sent: this change raises the version");
  has(message, "Release-Notes-Through");
  assert.ok(!originHas(dir, "task/T-1"));
  assert.equal(run.stub.createArgv, undefined);

  // At push nothing is opened and the notes are not looked at.
  localSet(dir, "agent.git", "push");
  run = shipRun(t, dir);
  const push = await sendPhase(run);
  assert.deepEqual(push.answer, { rc: 0 });
  has(run.out(), "stopped at push");
  lacks(run.out(), "not sent");
  git(dir, "push", "-q", "origin", "--delete", "task/T-1");

  // The notes are behind the base: refused naming what reached it.
  await notes(stale);
  advanceOrigin(dir, "Late feature on main");
  localSet(dir, "agent.git", "pr");
  run = shipRun(t, dir);
  message = await refusedSend(run);
  has(message, "not sent: this change raises the version");
  has(message, "1 commit(s) reached the base after");
  has(message, "Late feature on main");
  assert.ok(!originHas(dir, "task/T-1"));
  assert.equal(run.stub.createArgv, undefined);
});
