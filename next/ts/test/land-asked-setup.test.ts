// What `worktree.setup` stages in the temporary tree, at git level `pr` (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): the resolution known already is compared with the one the person
// agreed to after the tree is prepared, so what setup added there waits for them too. The preparing itself is
// land-tree-replay.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { conflicting, landBase, localSet, remoteRef, resolve, resolvedRun, sendRun, untrackedState } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";

const base = landBase("conflict");
const STAGING = "refs/heads/staging";
/** A `worktree.setup` that stages a file of its own once `stage-now` stands in the checkout that owns the task. */
const STAGES = 'worktree.setup: test ! -f "$JIG_OWNER_CHECKOUT/stage-now" || { echo gen > gen.txt; git add gen.txt; }\n';
const stageNow = (dir: string): void => fs.writeFileSync(path.join(dir, "stage-now"), "");

test("a resolution sent again on a new request stops when setup staged what the person never saw", async (t) => {
  const dir = await base(t);
  untrackedState(dir, STAGES);
  localSet(dir, "agent.git_staging", "pr");
  const stub = conflicting(dir);
  const hook = path.join(dir, "origin.git", "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  fs.chmodSync(hook, 0o755);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  assert.equal((await resolvedRun(dir, stub, resolve(dir), {}, "yes")).rc, 3);
  fs.rmSync(hook);
  const before = remoteRef(dir, STAGING);
  stageNow(dir);

  const r = await sendRun(dir, "task land", { stub, asked: "land it now" });
  assert.equal(r.l.rc, 5, r.r.out());
  has(r.r.out(), "(none left: an earlier resolution was replayed; check it)");
  assert.equal(remoteRef(dir, STAGING), before);
});

test("staging moves and the tree is prepared anew: what setup staged there stops the push for the person", async (t) => {
  const dir = await base(t);
  untrackedState(dir, STAGES);
  localSet(dir, "agent.git_staging", "pr");
  const stub = conflicting(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  // Another task's lock file: the tree is prepared again for it.
  new Hist("fixture").commit("staging", "staging: another task's lock", { "ship.txt": "staging change\n", "composer.lock": "2\n" }).apply(dir);
  const moved = remoteRef(dir, STAGING);
  stageNow(dir);

  const r = await resolvedRun(dir, stub, note, {}, "yes");
  assert.equal(r.rc, 5, r.r.out());
  has(r.r.out(), "staging moved while landing; what git made of the earlier resolution there is not what the person agreed to:\n");
  assert.equal(remoteRef(dir, STAGING), moved);
});
