// On the staging flow a ship never merges a round's pull request into main; `git.promote_merge: auto` alone changes nothing, the
// forge's auto-merge being off (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, configSet, landBase, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("on the staging flow a round into main is pushed and its merge left to the human, with git.promote_merge auto too", async (t) => {
  const dir = await staging(t);
  configSet(dir, "git.promote_merge", "auto");
  git(dir, "commit", "-q", "-m", "auto", "--", ".ai/config.yaml");
  round(dir, "main");
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: on the staging flow");
  lacks(r.out, `merged ${PR}\n`);
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(git(dir, "rev-parse", "origin/task/T-1").trim(), headOf(dir));
});
