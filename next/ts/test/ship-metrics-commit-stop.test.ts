// A commit phase of `jig task ship` that stops (convention-test-layers, layer 2): what it has told the metrics record by then
// (`Shipment.trail`) and the stage marks. A commit that goes through is ship-metrics-commit.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { landBase, stateOf, taskFile } from "./land-kit.ts";
import { prepared, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

/** A stage mark from an hour before the pinned clock: a ship ends marks, it never starts them. */
const seed = (dir: string): void => fs.writeFileSync(taskFile(dir, "stages"), "2026-11-27T13:00:00Z\tstage\timplement\n");
const marks = (dir: string): string[] => fs.readFileSync(taskFile(dir, "stages"), "utf8").trim().split("\n").map((l) => l.split("\t")[1] ?? "");

test("a commit cut short after shipped_head has already ended the marks, is past the commit, and has no head", async (t) => {
  const dir = await direct(t);
  seed(dir);
  // The check for a commit to send finds none: the last refusal of the phase.
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) =>
    cmd === "git" && args.includes("rev-list") && args.includes("--count") ? Promise.resolve({ code: 0, stdout: Buffer.from("0\n"), stderr: Buffer.alloc(0) }) : inner(cmd, args, opts);
  const run = shipRun(t, dir, { wrapExec });
  const { sh, f, m } = await prepared(run);
  await assert.rejects(sh.commit(f, m), /task ship:/);
  assert.equal(sh.trail.committed, true);
  assert.equal(sh.trail.head, "");
  assert.deepEqual(marks(dir), ["stage", "end"]);
  assert.match(stateOf(dir), /^shipped_head: \S+$/m);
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
