// The tests a running `jig verify` has seen pass and fail, for whoever watches it (`jig monitor`). A profile's own output is no
// source: this repository's TypeScript suite runs inside one test of the shell runner and its output goes to a file. So the test
// programs that Jig itself wrote count: they are given the path of a file and add a line to it per test (tests/run.sh, and
// next/ts/tools/counts.ts through tools/test.ts). The run that holds the clone's record adds the totals up and appends them to the
// record as a `tests:` line; the last such line counts. A test that failed also leaves a line with its name, and the first of them
// goes with the totals as a `first_failed:` line: a reader that does not know either passes it over. Any other
// test program writes nothing, and then there is no number at all.
//
// The count is an extra: nothing here fails a run, slows it, or makes a record that is not there.

import * as vfs from "../storage/verify-files.ts";
import type { BusyIo } from "./busy.ts";
import { busyValue } from "./busy.ts";

/** What carries the path of the count's file to the test programs. */
export const COUNTS_ENV = "JIG_VERIFY_COUNTS";
/** How often the totals are copied into the record, in seconds. */
const EVERY = 5;

/** The longest name of a test that is kept, in characters. */
const NAME = 200;

/** A test that failed: its name, in one line, and when it ended, in seconds since the epoch. */
export interface FailedTest {
  readonly name: string;
  readonly at: number;
}

export interface Counts {
  readonly passed: number;
  readonly failed: number;
  /** The test files of the run, where the test program said how many it has. */
  readonly files: number | undefined;
  /** The first test that failed; not there while none did, or where the test program gives no names. */
  readonly first?: FailedTest;
}

/** A test's name as one line: no line break, no control character or mark that hides or reorders text, and no longer than NAME. */
const nameLine = (name: string): string => [...name.slice(0, 4 * NAME).replace(/[\p{C}\p{Z}]+/gu, " ").trim()].slice(0, NAME).join("");

/** What a test program adds to the file for a test that failed, after its line `fail`; "" for one with no name. */
export function failedLine(name: string, at: number): string {
  const line = nameLine(name);
  return line === "" ? "" : `failed ${at} ${line}\n`;
}

const failedTest = (at: string | undefined, name: string | undefined): FailedTest | undefined => (at === undefined || name === undefined ? undefined : { name: nameLine(name), at: Number(at) });

/** The totals of a count's file: a line `pass` or `fail` per test, `failed <time> <name>` after a `fail`, `files <n>` per run of a test program. */
export function tally(text: string): Counts {
  let passed = 0;
  let failed = 0;
  let files: number | undefined;
  for (const line of text.split("\n")) {
    if (line === "pass") passed++;
    else if (line === "fail") failed++;
    else if (/^files [0-9]{1,7}$/.test(line)) files = (files ?? 0) + Number(line.slice(6));
  }
  const [, at, name] = /^failed ([0-9]{1,12}) (.*\S.*)\n/m.exec(text) ?? [];
  const first = failedTest(at, name);
  return { passed, failed, files, ...(first === undefined ? {} : { first }) };
}

/** What is added to a record: its `tests:` line and, once a test failed whose name is known, the `first_failed:` line. */
export const countsLine = (c: Counts): string =>
  `tests: ${c.passed} passed, ${c.failed} failed${c.files === undefined ? "" : `, of ${c.files} files`}\n${c.first === undefined ? "" : `first_failed: ${c.first.at} ${c.first.name}\n`}`;

/** What a record says of the tests of its run: its last whole `tests:` line, and the first failure. */
export function countsIn(record: string): Counts | undefined {
  let found: Counts | undefined;
  for (const m of record.matchAll(/^tests: ([0-9]+) passed, ([0-9]+) failed(?:, of ([0-9]+) files)?\r?\n/gm)) {
    found = { passed: Number(m[1]), failed: Number(m[2]), files: m[3] === undefined ? undefined : Number(m[3]) };
  }
  if (found === undefined) return undefined;
  const [, at, name] = /^first_failed: ([0-9]{1,12}) (.*\S.*)\n/m.exec(record) ?? [];
  const first = failedTest(at, name);
  return first === undefined ? found : { ...found, first };
}

/** A count that is being kept: the file the test programs write to, and the end of it, which gives the totals when there are any. */
export interface Counting {
  readonly file: string;
  readonly end: () => Counts | undefined;
}

/** Begins the count of the run that holds the record in `dir`; undefined when there is no such record or no file can be made. */
export function startCounts(io: BusyIo, dir: string): Counting | undefined {
  // The one directory this code builds: the file is emptied here and removed at the end.
  if (!dir.endsWith("/.ai/runtime/verify")) return undefined;
  const file = `${dir}/counts`;
  if (!vfs.writeText(file, "")) return undefined;
  let told = "";
  const stop = io.every(EVERY, () => {
    told = tell(io, dir, file, told);
  });
  return {
    file,
    end: () => {
      stop();
      // A run that took the record over began a count of its own in the same place.
      if (busyValue(`${dir}/busy/run`, "pid") !== String(io.pid)) return undefined;
      const text = vfs.readText(file) ?? "";
      vfs.removeFile(file);
      return text === "" ? undefined : tally(text);
    },
  };
}

/** Appends the totals to the record when they changed and the record is still this run's; the line last told. */
export function tell(io: BusyIo, dir: string, file: string, told: string): string {
  const text = vfs.readText(file);
  if (text === undefined || text === "") return told;
  const line = countsLine(tally(text));
  const record = `${dir}/busy/run`;
  if (line === told || busyValue(record, "pid") !== String(io.pid)) return told;
  return vfs.appendExisting(record, line) ? line : told;
}
