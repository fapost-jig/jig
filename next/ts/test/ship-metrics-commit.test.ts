// What the commit phase of `jig task ship` tells the metrics record (convention-test-layers, layer 2): `Shipment.trail` — past the
// commit, at which level, with which head — and the end of the task's stage marks (core/metrics/marks.ts), written right after
// `shipped_head` and not for a draft. A commit that is refused or cut short is
// ship-metrics-commit-stop.test.ts; what `send` and `merge` tell is ship-metrics-send, -merge and -land.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { readStageLines } from "../src/core/metrics/store.ts";
import { landBase, localSet, stateOf, taskFile } from "./land-kit.ts";
import { commitPhase, headOf, prepared, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

/** A stage mark from an hour before the pinned clock: a ship ends marks, it never starts them. */
const seed = (dir: string): void => fs.writeFileSync(taskFile(dir, "stages"), "2026-11-27T13:00:00Z\tstage\timplement\n");
const marks = (dir: string): string[] => fs.readFileSync(taskFile(dir, "stages"), "utf8").trim().split("\n").map((l) => l.split("\t")[1] ?? "");

test("a commit marks the ship past its commit at its level with its head, and closes the stage marks", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "commit");
  seed(dir);
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run);
  assert.equal(sh.trail.committed, false, "nothing is past the commit before it");
  await sh.commit(f, m);
  assert.deepEqual({ ...sh.trail }, { committed: true, level: "commit", head: headOf(dir), url: "", outcome: "failed", code: "" });
  assert.deepEqual(marks(dir), ["stage", "end"]);
  assert.equal(readStageLines(run.ctx, "T-1").get("T-1")?.length, 1, "the last stretch is closed into the store");
  assert.match(stateOf(dir), new RegExp(`^shipped_head: ${headOf(dir)}$`, "m"));
});

test("a draft's commit is past the commit too, and neither records shipped_head nor ends the marks", async (t) => {
  const dir = await direct(t);
  seed(dir);
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run, "--draft");
  await sh.commit(f, m);
  assert.equal(sh.trail.committed, true);
  assert.equal(sh.trail.head, headOf(dir));
  assert.deepEqual(marks(dir), ["stage"]);
  assert.doesNotMatch(stateOf(dir), /^shipped_head:/m);
});

// The draft committed the work: the ship after it has no commit to make, and what it ships is the draft's.
test("a ship after a draft, with nothing to commit, records the draft's commit as shipped", async (t) => {
  const dir = await direct(t);
  await commitPhase(t, dir, "--draft");
  const committed = headOf(dir);
  const run = await commitPhase(t, dir);
  assert.match(run.out(), /^nothing staged; no commit$/m);
  assert.equal(headOf(dir), committed);
  assert.match(stateOf(dir), new RegExp(`^shipped_head: ${committed}$`, "m"));
});
