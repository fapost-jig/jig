// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK4: the housekeeping log is bounded
// (`_hk_log_trim` of the bash library, `trimLog` of the port): a run keeps the last ten runs whole and every purge line, caps a run's
// lines of output but never a record, rewrites the log in place and not on a dry run, and `jig status` and `jig measure` still read the
// trimmed log. `jig housekeeping` runs in-process on a project in a real git repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fixtureTask, hkMergeProject, hkPlainProject, housekeeping, outOf } from "./hk-policy-helpers.ts";
import { logPath, logText, purgeLine, seededRuns } from "./hk-branch-helpers.ts";
import { jig } from "./task-helpers.ts";

const count = (text: string, re: RegExp): number => text.split("\n").filter((l) => re.test(l)).length;
const lines = (text: string): string[] => text.split("\n").filter((l) => l !== "");

function writeLog(dir: string, text: string): void {
  fs.mkdirSync(`${dir}/.ai/runtime`, { recursive: true });
  fs.writeFileSync(logPath(dir), text);
}

test("a trim keeps the last ten runs and every purge line, and measure still counts the purged tasks", async (t) => {
  const dir = hkPlainProject(t);
  // A log older than markers: a purge line ahead of the first marker, and one inside the oldest run, which is dropped whole except for
  // that line.
  const seeded = lines(seededRuns(12));
  writeLog(dir, `${purgeLine("pre-marker")}${seeded[0]}\n${purgeLine("in-run-1")}${seeded.slice(1).join("\n")}\n`);

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));

  const log = logText(dir);
  // Ten previous runs and the one just made.
  assert.equal(count(log, /^--- run /), 11);
  // Runs 1 and 2 are gone, 3 through 12 stay.
  assert.equal(count(log, /task=r1 |task=r2 /), 0);
  assert.ok(log.includes("task=r3 "), log);
  assert.ok(log.includes("task=r12 "), log);
  // Both purge lines survive, ahead of everything else and in their order.
  assert.equal(lines(log)[0]?.split(" ")[1], "task=pre-marker");
  assert.equal(lines(log)[1]?.split(" ")[1], "task=in-run-1");
  assert.equal(count(log, /action=purge/), 2);

  // `jig measure` still counts the purged tasks from the trimmed log.
  const m = await jig(dir, ["measure"]);
  assert.ok((m.out + m.err).includes("2 recorded at purge"), m.out + m.err);
});

test("a trim caps a run's output but keeps every record, and a second run changes nothing it left", async (t) => {
  const dir = hkPlainProject(t);
  const noise = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => `hook: fork: Too many open files (${from + i})\n`).join("");
  writeLog(
    dir,
    `--- run 2026-09-11T10:00:00Z forge=none\n${noise(1, 250)}2026-09-11T10:00:01Z task=a status=active remote=unknown via=none action=preserve\n` +
      `2026-09-11T10:00:02Z task=b status=active remote=unknown via=none action=preserve\n${noise(251, 500)}` +
      "2026-09-11T10:00:03Z task=c status=active remote=unknown via=none action=preserve\n",
  );

  await housekeeping(dir);
  const first = logText(dir);
  assert.equal(count(first, /Too many open files/), 200);
  assert.equal(count(first, /^housekeeping: log trimmed: /), 1);
  assert.ok(first.includes("housekeeping: log trimmed: 300 more lines of output in this run dropped"), first);
  for (const task of ["a", "b", "c"]) assert.ok(first.includes(`task=${task} `), `task ${task} is gone`);
  // The first 200 lines of output are the ones kept.
  assert.ok(first.includes("(200)"), first);
  assert.equal(count(first, /\(201\)/), 0);

  // A second run trims again and changes nothing in what the first left: no second note, no further cut, the earlier part byte for byte.
  await housekeeping(dir);
  const second = logText(dir);
  assert.equal(second.slice(0, first.length), first, "a second run changed the part of the log the first one left");
  assert.equal(count(second, /^housekeeping: log trimmed: /), 1);
  assert.equal(count(second, /Too many open files/), 200);
});

test("a trim rewrites the log in place and a dry run leaves it alone", async (t) => {
  const dir = hkPlainProject(t);
  const before = `--- run 2026-09-11T10:00:00Z forge=none\n${Array.from({ length: 500 }, (_, i) => `noise line ${i + 1}\n`).join("")}`;
  writeLog(dir, before);

  const dry = await housekeeping(dir, ["--dry-run"]);
  assert.equal(dry.code, 0, outOf(dry));
  assert.equal(logText(dir), before, "a dry run changed the log");

  // An appender opened before the run, as the session hook's `>>` is: its later line must reach the log, not a file the trim renamed
  // away. Asked of the behaviour rather than of an inode number, which Git Bash on NTFS does not report reliably.
  const beforeSize = fs.statSync(logPath(dir)).size;
  const fd = fs.openSync(logPath(dir), "a");
  try {
    await housekeeping(dir);
    fs.writeSync(fd, "appended after the trim\n");
  } finally {
    fs.closeSync(fd);
  }
  const after = logText(dir);
  assert.ok(lines(after).includes("appended after the trim"), "the trim replaced the log instead of rewriting it");
  assert.ok(Buffer.byteLength(after) < beforeSize, "a runaway log did not shrink");
});

test("a trim leaves a small log untouched", async (t) => {
  // Nothing to cut: the log only grows by the new run, and no trim note appears.
  const dir = hkPlainProject(t);
  writeLog(dir, seededRuns(3));

  await housekeeping(dir);
  const log = logText(dir);
  assert.equal(count(log, /^--- run /), 4);
  assert.equal(count(log, /log trimmed/), 0);
  assert.ok(log.includes("task=r1 "), log);
});

test("status still reads the newest run after a trim", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "active");
  writeLog(dir, seededRuns(12));

  await housekeeping(dir);
  assert.equal(count(logText(dir), /^--- run /), 11);
  const s = await jig(dir, ["status"]);
  assert.ok((s.out + s.err).includes("needs consolidation: 1 task(s)"), s.out + s.err);
});
