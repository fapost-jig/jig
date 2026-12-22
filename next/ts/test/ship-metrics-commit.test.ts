// What the commit phase of `jig task ship` tells the metrics record (convention-test-layers, layer 2): `Shipment.trail` — past the
// commit, at which level, with which head — and the end of the task's stage marks (core/metrics/marks.ts), written right after
// `shipped_head` and not for a draft. What `send` and `merge` tell is ship-metrics-send, -merge and -land.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { readStageLines } from "../src/core/metrics/store.ts";
import { landBase, localSet, stateOf, taskFile } from "./land-kit.ts";
import { headOf, prepared, shipRun } from "./ship-kit.ts";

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

test("a commit cut short after shipped_head has already ended the marks, is past the commit, and has no head", async (t) => {
  const dir = await direct(t);
  seed(dir);
  // The check for a commit to send finds none: the last refusal of the phase.
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) =>
    cmd === "git" && args.includes("rev-list") && args.includes("--count") ? Promise.resolve({ code: 0, stdout: Buffer.from("0\n"), stderr: Buffer.alloc(0) }) : inner(cmd, args, opts);
  const run = shipRun(t, dir, { wrapExec });
  const { sh, f, m } = await prepared(run);
  await assert.rejects(sh.commit(f, m));
  assert.equal(sh.trail.committed, true);
  assert.equal(sh.trail.head, "");
  assert.deepEqual(marks(dir), ["stage", "end"]);
  assert.match(stateOf(dir), /^shipped_head: \S+$/m);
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

test("a refusal of the commit phase leaves the ship short of its commit", async (t) => {
  const dir = await direct(t);
  seed(dir);
  fs.appendFileSync(`${dir}/.ai/config.yaml`, "tracked edit\n");
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run);
  await assert.rejects(sh.commit(f, m), /this commit would merge without these changes/);
  assert.equal(sh.trail.committed, false);
  assert.deepEqual(marks(dir), ["stage"]);
});
