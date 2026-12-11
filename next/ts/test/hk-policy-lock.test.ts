// Housekeeping's own lock as the port takes it (`jig housekeeping`; the port keeps `_hk_lock_acquire` and `_hk_lock_release`
// private), one TS test for each test of tests/housekeeping.t.sh that called them directly, and the end-to-end skip
// (task bash-tests-to-ts-5, block HK1). The lock is watched from the run itself: the process runner of a run is wrapped to
// read the record on every call, and what a run left behind is read when it is over.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { fixtureTask, hkMergeProject, hkPlainProject, housekeeping, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { writeFile } from "./task-helpers.ts";

/** A process of the test's own that lives for 30 seconds: "another run", alive and not this one. */
function holder(t: { after(fn: () => void): void }): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => void child.kill());
  return child;
}

/** The lock record, as a run sees it on each call it makes: the last one that was there. */
function watchRecord(file: string): { wrap: (inner: ExecFn) => ExecFn; seen: () => string | undefined } {
  let last: string | undefined;
  return {
    wrap: (inner) => (cmd, args, opts) => {
      if (fs.existsSync(file)) last = fs.readFileSync(file, "utf8");
      return inner(cmd, args, opts);
    },
    seen: () => last,
  };
}

test("a run claims a fresh lock directory and gives the record back when it is over", async (t) => {
  const dir = hkPlainProject(t);
  const lockDir = runtimePath(dir, "housekeeping-lock");
  const w = watchRecord(path.join(lockDir, "busy", "run"));

  const r = await housekeeping(dir, [], { wrapExec: w.wrap });
  assert.equal(r.code, 0, outOf(r));
  // While it ran: the record names this checkout and this process.
  const record = w.seen() ?? "";
  assert.ok(record.includes(`pid: ${process.pid}\n`), `no pid in the record: ${record}`);
  assert.ok(/checkout: .*repo\n/.test(record), `no checkout in the record: ${record}`);
  // When it ended: the exact record it made is gone, so the next run takes the lock.
  assert.ok(!fs.existsSync(path.join(lockDir, "busy")));
});

test("a run refuses the lock while a live holder has it, and leaves the holder's record as it was", async (t) => {
  // The claim is an exclusive create, so a second claim cannot take a live holder's lock where `mkdir` would not exclude.
  const dir = hkPlainProject(t);
  const child = holder(t);
  const record = `checkout: elsewhere\npid: ${child.pid}\n`;
  writeFile(dir, ".ai/runtime/housekeeping-lock/busy/run", record);

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("another housekeeping run holds this clone; skipping"), outOf(r));
  assert.equal(fs.readFileSync(runtimePath(dir, "housekeeping-lock/busy/run"), "utf8"), record);
});

test("a run reclaims the lock of a dead holder", async (t) => {
  const dir = hkPlainProject(t);
  writeFile(dir, ".ai/runtime/housekeeping-lock/busy/run", "checkout: elsewhere\npid: 999999999\n");
  const w = watchRecord(runtimePath(dir, "housekeeping-lock/busy/run"));

  const r = await housekeeping(dir, [], { wrapExec: w.wrap });
  assert.equal(r.code, 0, `a record whose pid is not alive must be reclaimed: ${outOf(r)}`);
  assert.ok(!outOf(r).includes("another housekeeping run holds this clone"), outOf(r));
  assert.ok((w.seen() ?? "").includes(`pid: ${process.pid}\n`), `the record is not this run's: ${w.seen()}`);
  assert.ok(fs.existsSync(runtimePath(dir, "housekeeping.log")), "the run did not go on");
});

test("a run gives the record back only in the shape it made", async (t) => {
  // The release removes the record and the `busy` directory of the lock directory this run claimed, and nothing else.
  const dir = hkPlainProject(t);
  writeFile(dir, ".ai/runtime/housekeeping-lock/keep.txt", "not the run's\n");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping-lock/busy")));
  assert.equal(fs.readFileSync(runtimePath(dir, "housekeeping-lock/keep.txt"), "utf8"), "not the run's\n");
});

test("a second run skips while another run holds the lock, and purges nothing", async (t) => {
  // Two runs at once help nobody: finding the lock held by a live process, the second skips instead of also fetching and
  // walking the same task directory.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  const child = holder(t);
  writeFile(dir, ".ai/runtime/housekeeping-lock/busy/run", `checkout: ${dir}\npid: ${child.pid}\n`);

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("another housekeeping run holds this clone; skipping"), outOf(r));
  assert.ok(fs.existsSync(taskPath(dir, "ff")), "a skipped run must not purge anything");
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});

test("a dry run never takes the lock", async (t) => {
  // A dry run only reads and prints; it must never contend with a real run, or leave a lock behind for one to trip over.
  const dir = hkPlainProject(t);
  const w = watchRecord(runtimePath(dir, "housekeeping-lock/busy/run"));

  const r = await housekeeping(dir, ["--dry-run"], { wrapExec: w.wrap });
  assert.equal(r.code, 0, outOf(r));
  assert.equal(w.seen(), undefined);
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping-lock")));
});
