// A major release (convention-test-layers, layer 2): a draft that asks for a human, with the body's first line saying so, and is not merged;
// a draft ship is never merged. Moved from task-release-ship.test.ts and task-ship-git.test.ts. The behaviour rests on
// adr-20261026-a-task-that-raises-the-version-is-a-release.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { prepared, shipRun } from "./ship-kit.ts";

const release = landBase("release");

test("a major release is a draft that asks for a human, with the body's first line saying so, and is not merged", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "agent");
  // 0.33.0 -> 1.0.0 is a major release.
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.0.0\n");
  git(dir, "add", "scripts/VERSION");
  const run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(run.stub.createArgv ?? "", "--draft");
  assert.equal((run.stub.createBody ?? "").split("\n")[0], "Needs a human: major release?");
  has(run.stub.createBody ?? "", "Body line one.");
  has(r.out, "not merged: a major release needs a human; the pull request is a draft");
  assert.equal(run.stub.mergeArgv, undefined);
});

test("a draft is never merged", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "agent");

  // The merge phase of a draft: never merged, whatever the forge says.
  const draft = shipRun(t, dir);
  const { sh, f } = await prepared(draft, "--draft");
  assert.equal(await sh.merge(f, { url: PR, prBase: "main", raise: undefined, hold: "" }), 0);
  has(draft.out(), "not merged: a draft pull request is never merged");
  assert.equal(draft.stub.mergeArgv, undefined);
});
