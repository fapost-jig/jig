// A run that goes beside the run of another checkout (verify.test_files_skip_wait): what it takes, what it writes, and who waits for
// it. The clone's record and the step files are written by hand or by the core; the clock stands, a wait is a call of `sleep`.
// adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass, amendment 2027-01-01.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { beginStep, markedIn, readSteps, stepMarks } from "../src/core/runsteps.ts";
import type { RunStep } from "../src/core/runsteps.ts";
import { busyAcquire, skipKeyOn } from "../src/core/verify/busy.ts";
import type { BusyIo, Held, Marks } from "../src/core/verify/busy.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

const NOW = Math.floor(Date.now() / 1000);
/** The pid of the run under test, of the holder of the clone, and of another marked run. */
const ME = 7;
const HOLDER = 11;
const OTHER = 13;

class World {
  readonly root: string;
  readonly dir: string;
  readonly alive = new Set([ME, HOLDER, OTHER]);
  readonly said: string[] = [];
  readonly held: Held = { clone: "", env: "" };
  slept = 0;
  step: RunStep | undefined;
  /** What happens while the run waits. */
  onSleep: () => void = () => undefined;

  constructor(t: TestCtx) {
    this.root = paths.fromOs(tmpDir(t));
    this.dir = `${this.root}/.ai/runtime/verify`;
  }

  get record(): string {
    return path.join(this.dir, "busy", "run");
  }

  stepFile(pid: number): string {
    return path.join(this.root, ".ai/runtime/steps", String(pid));
  }

  io(pid = ME): BusyIo {
    return {
      now: () => NOW,
      pid,
      alive: (p) => this.alive.has(p),
      sleep: () => {
        if (++this.slept > 5) return Promise.reject(new Error("the run did not stop waiting"));
        this.onSleep();
        return Promise.resolve();
      },
      every: () => () => undefined,
    };
  }

  /** The clone's record of a run in `checkout`, "" for one that names none. */
  hold(checkout: string): void {
    writeFile(this.root, ".ai/runtime/verify/busy/run", `${checkout === "" ? "" : `checkout: ${checkout}\n`}pid: ${HOLDER}\nttl: 1800\nsince: ${NOW}\n`);
  }

  release(): void {
    fs.rmSync(this.record, { force: true });
  }

  /** The marked step of another run, touched `ago` seconds before now. */
  mark(checkout: string, ago = 0): void {
    writeFile(this.root, `.ai/runtime/steps/${OTHER}`, `command: jig verify\ntask: \ncheckout: ${checkout}\npid: ${OTHER}\nbegan: ${NOW}\nskips: clone\nstep: \nwaits: \n`);
    fs.utimesSync(this.stepFile(OTHER), NOW - ago, NOW - ago);
  }

  marked(): boolean {
    return fs.existsSync(this.stepFile(ME)) && fs.readFileSync(this.stepFile(ME), "utf8").includes("\nskips: clone\n");
  }

  async acquire(mayskip: boolean, o: { env?: Record<string, string>; wrap?: (m: Marks) => Marks } = {}): Promise<Record<string, string>> {
    const ctx = coreCtx(this.root, { env: o.env ?? {} });
    const io = this.io();
    this.step = beginStep(ctx, "jig verify", "", io);
    const marks = stepMarks(ctx, this.step, mayskip, io);
    const say = (line: string): void => void this.said.push(line);
    return busyAcquire(io, ctx, { say, info: say }, "", this.held, o.wrap?.(marks) ?? marks);
  }
}

test("beside a holder in another checkout the run goes on at once, marked, leaving the record as it was", async (t) => {
  const w = new World(t);
  w.hold(`${w.root}-other`);
  const before = fs.readFileSync(w.record, "utf8");
  assert.deepEqual(await w.acquire(true), { JIG_VERIFY_BUSY_HELD: w.dir });
  assert.equal(w.slept, 0);
  assert.deepEqual([w.held.clone, w.held.skipped, w.marked()], ["", true, true]);
  assert.equal(fs.readFileSync(w.record, "utf8"), before);
  assert.deepEqual(w.said, [`verify: only test files are named, so this run does not wait for the one in ${w.root}-other (verify.test_files_skip_wait)`]);
  w.step?.end();
  assert.equal(fs.existsSync(w.stepFile(ME)), false);
});

test("it waits like any run for a holder in its own checkout or in none that is named, and takes a free record with no mark", async (t) => {
  for (const holder of ["own", ""]) {
    const w = new World(t);
    w.hold(holder === "own" ? w.root : "");
    w.onSleep = () => {
      assert.equal(w.marked(), false);
      w.release();
    };
    await w.acquire(true);
    assert.deepEqual([w.slept, w.held.clone, w.held.skipped ?? false, w.marked()], [1, w.dir, false, false], holder);
  }
  const free = new World(t);
  await free.acquire(true);
  assert.deepEqual([free.slept, free.held.clone, free.marked()], [0, free.dir, false]);
});

test("without a mark it does not skip: one that cannot be written, and one beside another marked run of its checkout", async (t) => {
  const unwritable = new World(t);
  unwritable.hold(`${unwritable.root}-other`);
  unwritable.onSleep = () => unwritable.release();
  await unwritable.acquire(true, {
    wrap: (m) => {
      // The place the step file is first written at is taken by a folder, so no write of it succeeds.
      fs.mkdirSync(path.join(unwritable.stepFile(ME), "..", `.tmp.${ME}`, "x"), { recursive: true });
      return m;
    },
  });
  assert.deepEqual([unwritable.slept, unwritable.held.skipped ?? false], [1, false]);

  const second = new World(t);
  second.hold(`${second.root}-other`);
  second.mark(second.root);
  second.onSleep = () => {
    assert.equal(second.marked(), false);
    second.release();
    fs.rmSync(second.stepFile(OTHER), { force: true });
  };
  await second.acquire(true);
  assert.equal(second.held.skipped ?? false, false);
});

test("what changes while the mark is written takes it back: a second mark, or the holder now in this checkout", async (t) => {
  for (const change of ["mark", "holder"] as const) {
    const w = new World(t);
    w.hold(`${w.root}-other`);
    w.onSleep = () => {
      assert.equal(w.marked(), false, change);
      w.release();
      fs.rmSync(w.stepFile(OTHER), { force: true });
    };
    await w.acquire(true, {
      wrap: (m) => ({
        ...m,
        mark: () => {
          if (change === "mark") w.mark(w.root);
          else w.hold(w.root);
          return m.mark?.() ?? false;
        },
      }),
    });
    assert.deepEqual([w.slept, w.held.clone, w.held.skipped ?? false, w.marked()], [1, w.dir, false, false], change);
  }
});

test("a run that takes the record waits until no marked run is left in its checkout, holding the record", async (t) => {
  const w = new World(t);
  w.mark(w.root);
  w.onSleep = () => {
    assert.match(fs.readFileSync(w.record, "utf8"), new RegExp(`^pid: ${ME}$`, "m"));
    fs.rmSync(w.stepFile(OTHER), { force: true });
  };
  await w.acquire(false);
  assert.deepEqual([w.slept, w.held.clone], [1, w.dir]);
  assert.equal(w.said.at(-1), `verify: waited 2s for the run in ${w.root}`);
});

test("a mark of another checkout, of a process that is gone or older than verify.busy_ttl is not waited for; a busy one is believed past a minute", async (t) => {
  const w = new World(t);
  const seen = (): boolean => markedIn(w.root, 1800, w.io()) !== undefined;
  w.mark(`${w.root}-other`);
  assert.equal(seen(), false);
  w.mark(w.root, 61);
  assert.equal(seen(), true, "a computer that slept has not ended the run");
  w.mark(w.root, 1801);
  assert.equal(seen(), false);
  w.mark(w.root);
  w.alive.delete(OTHER);
  assert.equal(seen(), false);
  w.alive.add(OTHER);
  assert.equal(markedIn(w.root, 1800, w.io(OTHER)), undefined, "a run does not wait for itself");
});

test("the mark stays on the run's step until it is taken off, and a step that cannot be written leaves a marked file", async (t) => {
  const w = new World(t);
  const step = beginStep(coreCtx(w.root), "jig verify", "", w.io());
  assert.equal(step.mark(), true);
  step.step("tests");
  assert.equal(w.marked(), true);
  assert.equal(readSteps(w.root, w.io(1))[0]?.step, "tests");
  const taken = path.join(w.stepFile(ME), "..", `.tmp.${ME}`);
  fs.mkdirSync(path.join(taken, "x"), { recursive: true });
  step.step("lint");
  assert.equal(w.marked(), true, "better a stale name than a run nobody sees");
  step.unmark();
  assert.equal(fs.existsSync(w.stepFile(ME)), false, "a file that still says it is marked would hold others");
  fs.rmSync(taken, { recursive: true });
  step.end();
});

test("only the person's own `true` turns the skip on, and CI and busy_ttl: 0 leave no record and no mark", async (t) => {
  const w = new World(t);
  const on = (local: string, shared = ""): boolean => {
    writeFile(w.root, ".ai/config.local.yaml", local);
    writeFile(w.root, ".ai/config.yaml", shared);
    return skipKeyOn(coreCtx(w.root));
  };
  assert.equal(on("verify.test_files_skip_wait: true\n"), true);
  for (const local of ["", "verify.test_files_skip_wait: yes\n", "verify.test_files_skip_wait: TRUE\n", "verify.test_files_skip_wait: 1\n"]) assert.equal(on(local), false, local);
  assert.equal(on("", "verify.test_files_skip_wait: true\n"), false, "the project's file does not answer");
  w.hold(`${w.root}-other`);
  assert.deepEqual(await w.acquire(true, { env: { CI: "1" } }), {});
  writeFile(w.root, ".ai/config.local.yaml", "verify.busy_ttl: 0\n");
  assert.deepEqual(await w.acquire(true), {});
  assert.deepEqual([w.marked(), w.slept], [false, 0]);
});
