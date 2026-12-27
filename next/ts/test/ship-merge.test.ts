// What `jig task ship` merges on the direct flow (convention-test-layers, layer 2): an index that left a change out is refused, and once
// the whole change is staged the shipped commit is merged, as a merge commit and by no override (a squash only where the repository
// allows no merge commit), with the shipping record kept while it waits for CI and the release's trailer in the commit once; a
// project's own `agent.ci_timeout` is read by nobody. Moved from task-ship-git.test.ts and task-release-ship.test.ts. The behaviour
// rests on adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci and adr-20261112-release-notes-name-the-commit-they-describe.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readSteps } from "../src/core/runsteps.ts";
import { git } from "./kit.ts";
import { PR, landBase, rev } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { assertShippingRecord, headOf, originHas, shippedCommit, shippedFiles, shipRun, watchRecord, watchSteps } from "./ship-kit.ts";

const release = landBase("release");
const WHO = "task ship";
const MERGED = `merged ${PR}`;

test("on the direct flow a ship that left a change out is refused, and once the whole change is staged the shipped commit is merged: the way the repository allows, no override, the record kept while it waits", async (t) => {
  const dir = await release(t);
  const tip = rev(dir, "origin/main");
  const before = headOf(dir);
  // The project's config is a tracked change the index leaves out; it also holds an `agent.ci_timeout` nobody reads.
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "agent.ci_timeout: soon\n");
  const steps = watchSteps(dir);
  let run = shipRun(t, dir, { wrapExec: steps.wrapExec });
  let r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "this commit would merge without these changes:");
  has(r.all, ".ai/config.yaml");
  assert.equal(headOf(dir), before, "nothing may be committed");
  assert.ok(!originHas(dir, "task/T-1"), "the branch must not be pushed");
  assert.deepEqual(run.ctx.forge.calls, [], "the forge must not be asked anything");
  assert.deepEqual(steps.at, ["T-1: checks that the task may ship", "T-1: commits"]);
  assert.deepEqual(readSteps(dir), [], "a refused ship is over");

  // The clone's own timeout is not set, so the project's `soon` is not read at all: the default stands.
  const local = path.join(dir, ".ai", "config.local.yaml");
  fs.writeFileSync(local, fs.readFileSync(local, "utf8").replace(/^agent\.ci_timeout:.*\n/m, ""));
  git(dir, "add", "-u");
  steps.at.length = 0;
  run = shipRun(t, dir, { wrapExec: steps.wrapExec });
  const seen = watchRecord(dir, run);
  r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  assert.deepEqual(steps.at, ["checks that the task may ship", "commits", "pushes the branch", "opens the pull request", "waits for CI", "merges"].map((s) => `T-1: ${s}`));
  assert.deepEqual(readSteps(dir), []);
  has(r.out, `pr ${PR}`);
  has(r.out, MERGED);
  has(r.out, "this change raises the version in scripts/VERSION: 0.33.0 -> 0.34.0");
  lacks(r.all, "not part of this commit");
  assert.ok(!(run.stub.createArgv ?? "").includes("--draft"), run.stub.createArgv);

  // The merge is of the shipped commit, as a merge commit, and by no override.
  const shipped = shippedCommit(dir);
  const argv = run.stub.mergeArgv ?? "";
  has(argv, PR);
  has(argv, `--match-head-commit\n${shipped}\n`);
  has(argv, "--merge");
  const calls = run.ctx.forge.calls.join("\n");
  for (const flag of ["--admin", "--auto ", "--auto-merge=true"]) lacks(calls, flag);
  const files = shippedFiles(dir);
  has(files, ".ai/config.yaml");
  has(files, "scripts/VERSION");

  // The commit carries the release's trailer, once.
  const trailers = git(dir, "show", "-s", "--format=%B", shipped).split("\n").filter((l) => l.startsWith("Release-Notes-Through: "));
  assert.deepEqual(trailers, [`Release-Notes-Through: ${tip}`]);
  has(r.out, "release notes describe the base through");

  // The record while it waited: its pid, start and one numeric deadline, no temporary file beside it; gone when the wait ended.
  assertShippingRecord(dir, seen);

  // A repository that allows no merge commit takes the squash, and only it.
  const squash = shipRun(t, dir);
  squash.stub.head = shipped;
  squash.stub.repo = "false true true";
  squash.forge.shipSends = "1 commit(s) on task/T-1";
  let said = "";
  await squash.forge.shipMerge(WHO, PR, shipped, "any", (x) => (said += x));
  has(said, "merged ");
  const sq = squash.stub.mergeArgv ?? "";
  assert.ok(sq.includes("--squash") && !sq.includes("--merge"), sq);
});
