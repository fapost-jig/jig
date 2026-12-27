// The step a running `jig verify` or `jig task ship` tells of itself (src/core/runsteps.ts): what stands in the clone and what a watcher
// reads after everything that can happen to the command, one row each; and what `jig monitor` makes of the records of these commands,
// this one and those that hold the clone (src/core/monitor/collect.ts), one row for each way they can stand together.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { beginStep, readSteps } from "../src/core/runsteps.ts";
import type { RunStep } from "../src/core/runsteps.ts";
import type { BusyIo } from "../src/core/verify/busy.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, writeFile } from "./kit.ts";
import { T0, iso, touch, writeMain } from "./metrics-helpers.ts";
import { back, bash, told, use } from "./monitor-helpers.ts";
import { mark, still } from "./monitor-project.ts";

const T = Math.floor(Date.now() / 1000);

/** A clone, a clock and the processes of a machine. */
class World {
  now = T;
  readonly root: string;
  readonly alive = new Set<number>();
  readonly ticks = new Set<() => void>();

  constructor(root: string) {
    // As the command line gives it: with `/` on Windows too.
    this.root = paths.fromOs(root);
  }

  io(pid: number): BusyIo {
    const every = (_: number, fn: () => void): (() => void) => {
      this.ticks.add(fn);
      return () => void this.ticks.delete(fn);
    };
    return { now: () => this.now, pid, alive: (p) => this.alive.has(p), sleep: () => Promise.resolve(), every };
  }

  begin(pid: number, command: "jig verify" | "jig task ship" = "jig verify", env: Record<string, string> = {}): RunStep {
    this.alive.add(pid);
    const step = beginStep(coreCtx(this.root, { env }), command, command === "jig verify" ? "" : "T-1", this.io(pid));
    this.at(0, pid);
    return step;
  }

  file(name: string | number): string {
    return path.join(this.root, ".ai/runtime/steps", String(name));
  }

  /** The file was written, or touched last, so many seconds after the start. */
  at(seconds: number, name: string | number): void {
    if (fs.existsSync(this.file(name))) fs.utimesSync(this.file(name), T + seconds, T + seconds);
  }

  /** What is in the directory, and what a watcher reads of it. */
  seen(): { readonly files: string[]; readonly says: string[] } {
    const files = fs.statSync(this.file(""), { throwIfNoEntry: false })?.isDirectory() === true ? fs.readdirSync(this.file("")).sort() : [];
    const says = readSteps(this.root, this.io(1)).map((s) => `${s.command}${s.task === "" ? "" : ` ${s.task}`} ${s.seconds}s ${s.stopped ? "stopped " : ""}${s.waits === "" ? `at:${s.step}` : `waits:${s.waits}`}`);
    return { files, says };
  }
}

/** What happens, the files that are left, and what a watcher reads. */
const EVENTS: ReadonlyArray<readonly [string, (w: World) => void, readonly string[], readonly string[]]> = [
  ["a check at one of its parts", (w) => (w.begin(7).step("tests"), (w.now += 30)), ["7"], ["jig verify 30s at:tests"]],
  ["a ship", (w) => w.begin(7, "jig task ship").step("commits"), ["7"], ["jig task ship T-1 0s at:commits"]],
  ["a check that waits for the clone, then for the environment", (w) => {
    const s = w.begin(7);
    s.step("", "/work/a");
    assert.deepEqual(w.seen().says, ["jig verify 0s waits:/work/a"]);
    s.step("", "/other/b");
  }, ["7"], ["jig verify 0s waits:/other/b"]],
  ["a name of two lines", (w) => w.begin(7).step("tests\npid: 9"), ["7"], ["jig verify 0s at:tests pid: 9"]],
  ["its end, a refusal, a throw or Ctrl-C; what is said after it is not told", (w) => {
    const s = w.begin(7);
    s.end();
    s.step("tests");
    assert.equal(w.ticks.size, 0);
  }, [], []],
  ["TERM or HUP: left, also when the end comes after it", (w) => {
    const s = w.begin(7);
    s.step("tests");
    s.leave();
    s.end();
    w.at(40, 7);
    w.alive.delete(7);
    w.now += 50;
  }, ["7"], ["jig verify 40s stopped at:tests"]],
  ["kill -9: it stays as it was touched last, for ten minutes", (w) => (w.begin(7), w.at(20, 7), w.alive.delete(7), (w.now += 620)), ["7"], ["jig verify 20s stopped at:"]],
  ["after them a watcher says nothing, and removes nothing", (w) => (w.begin(7), w.at(20, 7), w.alive.delete(7), (w.now += 621)), ["7"], []],
  ["the next command removes it then, and not before", (w) => {
    for (const pid of [7, 8]) (w.begin(pid), w.alive.delete(pid));
    w.at(21, 8);
    w.now += 621;
    w.begin(9).step("lint");
    w.at(621, 9);
  }, ["8", "9"], ["jig verify 21s stopped at:", "jig verify 0s at:lint"]],
  ["one that lives and was not touched for a minute is still believed", (w) => (w.begin(7), (w.now += 60)), ["7"], ["jig verify 60s at:"]],
  ["for longer it is not: the process may be another one", (w) => (w.begin(7), (w.now += 61)), ["7"], []],
  ["and is not removed either, however old", (w) => (w.begin(7), (w.now += 9000), w.begin(9), w.at(9000, 9)), ["7", "9"], ["jig verify 0s at:"]],
  ["the command touches it", (w) => {
    w.begin(7);
    w.at(-500, 7);
    w.ticks.forEach((f) => f());
  }, ["7"], ["jig verify 0s at:"]],
  ["what a replacement left half-written is no command, and goes with the next one, unless its process lives", (w) => {
    w.alive.add(5);
    for (const name of [".tmp.5", ".tmp.6"]) writeFile(w.root, `.ai/runtime/steps/${name}`, "command: jig verify\n");
    assert.deepEqual(w.seen().says, []);
    w.begin(7);
  }, [".tmp.5", "7"], ["jig verify 0s at:"]],
  ["a file that is no record of the process it is named after", (w) => {
    w.begin(7);
    fs.copyFileSync(w.file(7), w.file(8));
    w.alive.add(8);
    w.at(0, 8);
    writeFile(w.root, ".ai/runtime/steps/6", "pid: 6\n");
    writeFile(w.root, ".ai/runtime/steps/notes.txt", "mine\n");
  }, ["6", "7", "8", "notes.txt"], ["jig verify 0s at:"]],
  ["what has another name is never removed", (w) => {
    writeFile(w.root, ".ai/runtime/steps/notes.txt", "mine\n");
    w.at(-9000, "notes.txt");
    w.begin(7).end();
  }, ["notes.txt"], []],
  ["CI", (w) => w.begin(7, "jig task ship", { CI: "true" }).step("commits"), [], []],
  ["a check started by another one of this clone", (w) => w.begin(7, "jig verify", { JIG_VERIFY_BUSY_HELD: `${w.root}/.ai/runtime/verify` }).step("tests"), [], []],
  ["a directory that cannot be made", (w) => {
    writeFile(w.root, ".ai/runtime/steps", "a file\n");
    const s = w.begin(7);
    s.step("tests");
    s.end();
  }, [], []],
  ["a write that failed: rather nothing than the step before", (w) => {
    const s = w.begin(7);
    fs.mkdirSync(w.file(".tmp.7/x"), { recursive: true });
    s.step("tests");
  }, [".tmp.7"], []],
];

test("after each event of a command its file is as it should be, and a watcher reads what is true", (t) => {
  for (const [event, happens, files, says] of EVENTS) {
    const w = new World(tmpDir(t));
    fs.mkdirSync(path.join(w.root, ".ai/runtime"), { recursive: true });
    happens(w);
    assert.deepEqual(w.seen(), { files, says }, event);
  }
});

test("since when a check is at its parts is told without its waits, and not anew at the next part", (t) => {
  const w = new World(tmpDir(t));
  const s = w.begin(7);
  const checks = (): number | undefined => readSteps(w.root, w.io(1))[0]?.checks;
  s.step("", "/work/a");
  assert.equal(checks(), T, "not yet: since it began");
  for (const step of ["", "lint", "tests"]) {
    w.now += 10;
    s.step(step);
  }
  assert.equal(checks(), T + 20);
});

/** The records Jig's commands leave in the clone (`.ai/runtime`), those that hold it and those of their steps, and what is seen of them. */
interface Records {
  /** The run that holds the clone since 150: its pid, and lines of its own. */
  readonly busy?: readonly [pid: number, more?: string];
  /** The ship of T-1 that waits for CI since 60: its pid. */
  readonly ship?: number;
  /** The steps: the pid, the lines that tell it from a `jig verify` of T-1 at no step, and when it was touched last; each began at 100. */
  readonly steps?: ReadonlyArray<readonly [pid: number, more: string, touched?: number]>;
  readonly ttl?: string;
}
const LIVE = [77, 78, process.pid];
const WAIT = "waits: /else/where\n";
/** What NOW says beside the agent; the tests of T-1 that run, by their seconds; its stage `verify`. */
const RECORDS: ReadonlyArray<readonly [string, Records, readonly string[], readonly [number | undefined, string | undefined]]> = [
  ["nothing", {}, [], [undefined, undefined]],
  ["a check of an older Jig", { busy: [77] }, ["jig verify 30s "], [30, "runs"]],
  ["the tests of a checkout that is of no task", { busy: [77, "checkout: /else/where\nby: tests/run.sh\n"] }, ["tests/run.sh 30s in where"], [undefined, undefined]],
  ["a check at a part, once for its two records, by the time it has held the clone", { busy: [77], steps: [[77, "step: lint\n"]] }, ["jig verify 30s lint"], [30, "runs"]],
  ["the count of its tests beside another part", { busy: [77, "tests: 5 passed, 0 failed, of 9 files\n"], steps: [[77, "step: lint\n"]] }, ["jig verify 30s lint | 5 passed"], [30, "runs"]],
  ["the count says that it is at the tests", { busy: [77, "tests: 5 passed, 0 failed, of 9 files\n"], steps: [[77, "step: tests\n"]] }, ["jig verify 30s  | 5 passed"], [30, "runs"]],
  ["no count yet", { busy: [77], steps: [[77, "step: tests\n"]] }, ["jig verify 30s tests"], [30, "runs"]],
  ["a step nobody touched for a minute", { busy: [77], steps: [[77, "step: lint\n", 119]] }, ["jig verify 30s "], [30, "runs"]],
  ["a check that waits for one of a checkout that is of no task: no run of tests", { busy: [77, "checkout: /else/where\n"], steps: [[78, WAIT]] }, ["jig verify 30s in where", "jig verify 80s waits for the verify in where"], [undefined, "waits"]],
  ["one that waits for the check of a task", { busy: [77], steps: [[78, "checkout: /else/other\nwaits: ROOT\n"]] }, ["jig verify 30s ", "jig verify 80s in other: waits for the verify of T-1"], [30, "runs"]],
  ["one that waits for tests somebody runs by themselves", { busy: [77, "by: tests/run.sh\n"], steps: [[78, "checkout: /else/other\nwaits: ROOT\n"]] }, ["tests/run.sh 30s ", "jig verify 80s in other: waits for tests/run.sh of T-1"], [30, undefined]],
  ["one that holds the clone and waits for the environment", { busy: [77], steps: [[77, "waits: /other/clone\n"]] }, ["jig verify 80s waits for the verify in clone"], [undefined, "waits"]],
  ["runs leave no record of the clone", { ttl: "0", steps: [[77, "step: tests\n"]] }, ["jig verify 80s tests"], [80, "runs"]],
  ["a check that was cut off is no work", { steps: [[9, "step: tests\n", 170]] }, ["! jig verify 70s stopped before it finished, at: tests"], [undefined, undefined]],
  ["one that was cut off before its first part, in a checkout of no task", { steps: [[9, `checkout: /else/other\n${WAIT}`, 170]] }, ["! jig verify 70s in other: stopped before it finished"], [undefined, undefined]],
  ["a ship of an older Jig", { ship: process.pid }, ["jig task ship 120s waits for CI"], [undefined, undefined]],
  ["a ship at a step", { steps: [[78, "command: jig task ship\ntask: T-1\nstep: pushes the branch\n"]] }, ["jig task ship 80s pushes the branch"], [undefined, undefined]],
  ["a ship that waits for CI, once for its two records", { ship: process.pid, steps: [[process.pid, "command: jig task ship\ntask: T-1\nstep: waits for CI\n"]] }, ["jig task ship 80s waits for CI"], [undefined, undefined]],
  ["a ship that was cut off", { steps: [[9, "command: jig task ship\ntask: T-1\nstep: commits\n", 170]] }, ["! jig task ship 70s stopped before it finished, at: commits"], [undefined, undefined]],
];

test("what Jig's own commands say of themselves is shown once and as it is: at which part, for whom one waits, that one was cut off; and an agent by the step of its plan", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => LIVE.includes(p), sleep: () => Promise.resolve(), every: () => () => undefined } });
  // Its agent waits for a check of the whole task all the while, at a step of its plan.
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), use(3, "p1", "mcp__ccd_turn__update_plan", { items: [{ content: "Checks it", status: "in_progress" }] }), back(4, "p1"), bash(100, "v1", "jig verify", "Checks it")]);
  const runtime = path.join(l.root, ".ai/runtime");
  /** Lines of a record: of a key that stands twice the first counts. */
  const put = (file: string, text: string, touched: number): void => {
    const lines = new Map<string, string>();
    for (const x of text.replaceAll("ROOT", l.root).split("\n")) if (x !== "" && !lines.has(x.split(": ")[0] as string)) lines.set(x.split(": ")[0] as string, x);
    writeFile(l.root, `.ai/runtime/${file}`, `${[...lines.values()].join("\n")}\n`);
    touch(path.join(runtime, file), touched);
  };
  for (const [what, { busy, ship, steps = [], ttl = "30m" }, now, its] of RECORDS) {
    for (const dir of ["verify", "shipping", "steps"]) fs.rmSync(path.join(runtime, dir), { recursive: true, force: true });
    writeFile(l.root, ".ai/config.local.yaml", `verify.busy_ttl: ${ttl}\n`);
    if (busy !== undefined) put("verify/busy/run", `${busy[1] ?? ""}checkout: ROOT\npid: ${busy[0]}\nttl: 1800\nsince: ${NOW - 30}\n`, 170);
    // The deadline is the real clock's: it is a live wait.
    if (ship !== undefined) put("shipping/T-1", `pid: ${ship}\nsince: ${iso(60)}\ndeadline: ${Math.floor(Date.now() / 1000) + 600}\n`, 170);
    for (const [pid, more, touched = 175] of steps) put(`steps/${pid}`, `${more}command: jig verify\ncheckout: ROOT\npid: ${pid}\nbegan: ${T0 + 100}\n`, touched);
    const s = await l.named(undefined).look();
    const [task] = s.tasks;
    const rows = s.active.filter((a) => a.operation === undefined);
    assert.deepEqual(rows.map((a) => `${a.mark === "left" ? "! " : ""}${a.who} ${a.seconds}s ${a.what}${a.tests === undefined ? "" : ` | ${a.tests.passed} passed`}`), now, what);
    assert.deepEqual([task?.tests?.running?.seconds, task?.stages.find((x) => x.name === "verify")?.check?.result], its, what);
    assert.deepEqual([s.unknown, s.active.find((a) => a.operation !== undefined)?.what], [[], "step 1 of 1: Checks it"], what);
  }
});
