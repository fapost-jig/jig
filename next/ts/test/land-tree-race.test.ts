// The temporary tree after a push race, where keeping it is not enough (convention-test-layers, layer 2): a lock file the
// staging branch moved asks for the tree to be prepared again, and so does a new conflict. The race that only keeps the tree
// is land-tree-replay.test.ts, and one whose tree cannot stay land-tree-anew.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COUNTED_SETUP, conflicting, landBase, landTree, resolvedRun, setupRuns, stopThenResolve, untrackedState } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";

const base = landBase("conflict");

test("a race that brings another lock file prepares the tree again, and says that what was carried may be stale", async (t) => {
  const dir = await base(t);
  untrackedState(dir, COUNTED_SETUP);
  fs.writeFileSync(path.join(dir, "composer.lock"), "the owner's lock\n");
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  assert.equal(setupRuns(dir), 1);
  new Hist("fixture").commit("staging", "staging: a dependency", { "composer.lock": "staging's lock\n" }).apply(dir);
  const { r, rc } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 0, r.out());
  assert.equal(setupRuns(dir), 2);
  has(r.err(), "task land: composer.lock differs from this checkout's; what was carried may be stale");
});

test("a race whose merge conflicts anew stops first, then prepares the tree again", async (t) => {
  const dir = await base(t);
  untrackedState(dir, COUNTED_SETUP);
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  new Hist("fixture").commit("staging", "staging: ship.txt again", { "ship.txt": "staging change, again\n" }).apply(dir);
  const { r, rc } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 5);
  has(r.out(), "staging moved while landing; the earlier resolution was replayed, these conflicts are new:");
  assert.equal(setupRuns(dir), 2);
  assert.ok(fs.existsSync(path.join(landTree(dir), "vendor", "autoload.php")));
});
