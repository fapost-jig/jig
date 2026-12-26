// A push race whose temporary tree cannot stay (convention-test-layers, layer 2): with files git tracks changed in it, the tree
// is made anew and prepared as the first was. A race that keeps the tree is land-tree-replay.test.ts and land-tree-race.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { COUNTED_SETUP, conflicting, landBase, remoteRef, resolvedRun, setupRuns, stopThenResolve, untrackedState } from "./land-kit.ts";
import { Hist } from "./promote-kit.ts";

const base = landBase("conflict");

test("a tree left with tracked files changed is made anew after a race, so the change is not in the next merge", async (t) => {
  const dir = await base(t);
  untrackedState(dir, COUNTED_SETUP);
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  // A hook of the project that writes a tracked file once the commit is made.
  const hook = path.join(dir, ".git", "hooks", "post-commit");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\necho left > VERSION\n");
  fs.chmodSync(hook, 0o755);
  new Hist("fixture").commit("staging", "staging: someone else's other.txt", { "other.txt": "someone else\n" }).apply(dir);
  const { r, rc } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 0, r.out());
  assert.equal(git(dir, "show", `${remoteRef(dir, "refs/heads/staging")}:VERSION`), "1.0.0\n");
  assert.equal(setupRuns(dir), 2, "the new tree is prepared as the first was");
});
