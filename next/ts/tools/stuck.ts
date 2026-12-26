// Stops a test file that will not end by itself (convention-test-layers, "No test runs for ever").
//
// Loaded before a test file by tools/test.ts (`--import`), and by test/helpers.ts, so that a file run by hand
// (`node --test test/x.test.ts`) has it too: ES modules load once, so a file that gets it both ways has one watcher. It starts only in
// the process of a test file: node sets NODE_TEST_CONTEXT there, and the name tells it from the programs a test starts, which inherit
// that variable and may outlive the test. It stops that process in two cases:
//
//   stuck     no test of the file started or finished for LIMIT_SECONDS: one waits for ever, or the thread is caught in a loop or in a
//             child it waits for synchronously.
//   orphan    the runner that started the file is gone. Nobody reads its answer, and a loop in it would hold a core until the
//             machine is switched off.
//
// The watcher is a thread of its own, because a loop never lets a timer of its own thread fire. It counts its own ticks and reads no
// clock: a machine that slept ticks once when it wakes, so sleep is not time a test took. Node's `--test-timeout` is not used for both
// reasons. SIGKILL ends the process of the file, not a child it waits for.

import fs from "node:fs";
import { afterEach, beforeEach } from "node:test";
import { Worker, isMainThread, workerData } from "node:worker_threads";

/**
 * How long a file may go with no test of it starting or finishing, in seconds. The longest test in two whole runs of CI (2026-12-26,
 * 29,000 results) took 75 s and the longest group of tests 94 s, both on Windows; 14 s on macOS and 12 s on Linux. This is three times
 * the worst: it is there for what hangs, and tools/budget.ts looks after what is slow.
 */
export const LIMIT_SECONDS = 300;

/** How often the watcher looks: twice a second, more often for a limit under two seconds (its own test's). */
const tickOf = (limit: number): number => Math.min(500, limit * 250);

const NAMES_BYTES = 600;

interface Watch {
  /** Counts the tests that started and finished. */
  readonly moves: SharedArrayBuffer;
  /** The tests that run now, for the message; zero-ended. */
  readonly names: SharedArrayBuffer;
  readonly file: string;
  readonly limit: number;
  readonly runner: number;
}

/** Whether the process that started this one is still there. Windows keeps the number of a parent that is gone, so it is asked. */
function runnerIsThere(runner: number): boolean {
  if (process.ppid !== runner) return false;
  try {
    process.kill(runner, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Calls `stuck` at every tick from the one at which `look` has given the same number for `limit` seconds of ticks. The ticks are what is
 * counted: after a sleep, of the machine or of this thread, the timer fires once.
 */
export function whenStill(limit: number, look: () => number, stuck: () => void): NodeJS.Timeout {
  const tick = tickOf(limit);
  let seen = -1;
  let still = 0;
  return setInterval(() => {
    const now = look();
    still = now === seen ? still + 1 : 0;
    seen = now;
    if (still * tick >= limit * 1000) stuck();
  }, tick);
}

function watch(w: Watch): void {
  const moves = new Int32Array(w.moves);
  const names = new Uint8Array(w.names);
  const stop = (why: string): void => {
    try {
      fs.writeSync(2, `tools/stuck.ts: ${w.file} was stopped: ${why}\n`);
    } catch {
      // The other end of an orphan's stderr is closed: that must not save it.
    }
    process.kill(process.pid, "SIGKILL");
  };
  const look = (): number => {
    if (!runnerIsThere(w.runner)) stop("the run that started it is gone");
    return Atomics.load(moves, 0);
  };
  whenStill(w.limit, look, () => {
    const running = Buffer.from(names.slice(0, names.indexOf(0))).toString();
    stop(`no test started or finished for ${w.limit} s; running: ${running === "" ? "no test" : running}`);
  });
}

function start(): void {
  const moves = new SharedArrayBuffer(4);
  const names = new SharedArrayBuffer(NAMES_BYTES);
  const count = new Int32Array(moves);
  const text = new Uint8Array(names);
  const running: string[] = [];
  const moved = (): void => {
    text.fill(0);
    new TextEncoder().encodeInto(running.map((n) => `"${n}"`).join(", "), text.subarray(0, NAMES_BYTES - 1));
    Atomics.add(count, 0, 1);
  };
  beforeEach((t) => {
    running.push((t as { name: string }).name);
    moved();
  });
  afterEach((t) => {
    const at = running.indexOf((t as { name: string }).name);
    if (at !== -1) running.splice(at, 1);
    moved();
  });
  const limit = Number(process.env["JIG_TEST_STUCK_SECONDS"] ?? "") || LIMIT_SECONDS;
  const data: Watch = { moves, names, file: process.argv[1] ?? "", limit, runner: process.ppid };
  new Worker(new URL(import.meta.url), { workerData: { stuck: data }, execArgv: [] }).unref();
}

const given = (workerData as { stuck?: Watch } | null)?.stuck;
if (!isMainThread && given !== undefined) watch(given);
else if (isMainThread && process.env["NODE_TEST_CONTEXT"] !== undefined && /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? "")) start();
