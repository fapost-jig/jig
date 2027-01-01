// The step a running `jig verify` or `jig task ship` is at, told to whoever watches the clone (`jig monitor`): one small file for each
// such process, `<clone root>/.ai/runtime/steps/<pid>`, of `key: value` lines. It is written whole beside its place and moved there, and
// its time is set anew every few seconds, so that a reader can tell a process that lives from another one with the same id.
//
// Nothing here may fail or change the exit status of the command it tells of, so every error is swallowed. A run that did not wait for
// the clone because it names only test files (verify.test_files_skip_wait) marks its file `skips: clone`: the marked run is waited for
// by a later `jig verify` of its checkout and asked for by every command that would change the checkout's files, so where the mark
// cannot be written the run does not skip. The command removes its own file when it ends in any way it can see. A file whose process is
// gone tells that the command was cut off; it stays for a while to say so, and the next `jig verify` or `jig task ship` takes it away. A reader removes nothing.

import type { JigCtx } from "./context.ts";
import { paths } from "./os/paths.ts";
import { physicalDir } from "./storage/owntree.ts";
import { cloneRoot } from "./storage/revision.ts";
import { putFile } from "./storage/taskwrite.ts";
import * as vfs from "./storage/verify-files.ts";
import { realBusyIo } from "./verify/busy.ts";
import type { BusyIo, Marks } from "./verify/busy.ts";

const COMMANDS = ["jig verify", "jig task ship"] as const;
type StepCommand = (typeof COMMANDS)[number];

/** How often the file is touched, in seconds. */
const EVERY = 10;
/** One that was not touched for so long is not believed while a process has its id: that may be another one. */
const FRESH = 60;
/** For so long the file of a command that was cut off says so. */
const GONE = 600;

const stepsDir = (root: string): string => paths.join(cloneRoot(root), ".ai", "runtime", "steps");
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, " ");

/** The step of this process. Every call is safe at any time, and does nothing once the command is over or where nothing is told. */
export class RunStep {
  private readonly io: BusyIo;
  /** What does not change: the command, its task and checkout, the process, when it began. */
  private readonly head: string;
  /** The directory of the files; "" where nothing is told, or not any more. */
  private dir: string;
  private now = "";
  /** The line that says since when it is at its parts, the waits before the first of them left out; "" until then. */
  private checks = "";
  /** The run went beside the one that holds the clone, and says so. */
  private marked = false;
  private readonly rest: () => void;

  constructor(io: BusyIo, dir: string, head: string) {
    this.io = io;
    this.dir = dir;
    this.head = head;
    this.step("");
    this.rest = dir === "" ? () => undefined : io.every(EVERY, () => vfs.touchExisting(this.file));
  }

  private get file(): string {
    return paths.join(this.dir, String(this.io.pid));
  }

  /** The command is at `name` now, "" while there is nothing to call it by; or it waits for the run in the checkout `waits`. */
  step(name: string, waits = ""): void {
    const now = `step: ${oneLine(name)}\nwaits: ${oneLine(waits)}\n`;
    if (this.dir === "" || now === this.now) return;
    this.now = now;
    if (name !== "" && this.checks === "") this.checks = `checks: ${this.io.now()}\n`;
    this.write();
  }

  private write(): boolean {
    try {
      const skips = this.marked ? "skips: clone\n" : "";
      putFile(this.file, `${this.head}${skips}${this.checks}${this.now}`, paths.join(this.dir, `.tmp.${this.io.pid}`));
      return true;
    } catch {
      // The step before would be a wrong one; of a marked run a stale one is better than none, which would hide the run.
      if (!this.marked) vfs.removeFile(this.file);
      return false;
    }
  }

  /** Says that the run goes beside the one that holds the clone. False where that cannot be written, and then it must wait. */
  mark(): boolean {
    if (this.dir === "") return false;
    this.marked = true;
    if (this.write()) return true;
    this.marked = false;
    return false;
  }

  unmark(): void {
    if (!this.marked) return;
    this.marked = false;
    if (this.dir !== "") this.write();
  }

  /** The command is over, and nothing of it is left. */
  end(): void {
    const { file } = this;
    if (this.close()) vfs.removeFile(file);
  }

  /** The command is cut off: the file stays, to say so once the process is gone. */
  leave(): void {
    const { file } = this;
    if (this.close()) vfs.touchExisting(file);
  }

  private close(): boolean {
    this.rest();
    const open = this.dir !== "";
    this.dir = "";
    return open;
  }
}

/**
 * Tells of a command that begins, and takes away what others that were cut off long ago have left. Nothing is told under CI, where
 * nobody watches, nor of a `jig verify` that another one started in this clone: that one tells of both.
 */
export function beginStep(ctx: JigCtx, command: StepCommand, task = "", io: BusyIo = realBusyIo): RunStep {
  const dir = stepsDir(ctx.root);
  const nested = ctx.env["JIG_VERIFY_BUSY_HELD"] === paths.join(cloneRoot(ctx.root), ".ai", "runtime", "verify");
  if ((ctx.env["CI"] ?? "") !== "" || nested || !vfs.makeDirs(dir)) return new RunStep(io, "", "");
  sweep(dir, io);
  return new RunStep(io, dir, `command: ${command}\ntask: ${oneLine(task)}\ncheckout: ${oneLine(ctx.root)}\npid: ${io.pid}\nbegan: ${io.now()}\n`);
}

/** Removes the files of processes that are gone: a half-written one at once, a whole one when it has said so for long enough. No other name is touched. */
function sweep(dir: string, io: BusyIo): void {
  for (const { name, kind } of vfs.dirEntries(dir)) {
    const [, tmp, pid] = /^(\.tmp\.)?([1-9][0-9]*)$/.exec(name) ?? [];
    if (pid === undefined || kind !== "file" || io.alive(Number(pid))) continue;
    const file = paths.join(dir, name);
    if (tmp !== undefined || ageOf(file, io) > GONE) vfs.removeFile(file);
  }
}

const ageOf = (file: string, io: BusyIo): number => Math.max(0, io.now() - Math.floor((vfs.mtimeMs(file) ?? 0) / 1000));

const samePlace = (a: string, b: string): boolean => (physicalDir(a) ?? a) === (physicalDir(b) ?? b);

/** The `key: value` lines of a step file. */
const linesOf = (file: string): Map<string, string> =>
  new Map((vfs.readText(file) ?? "").split("\n").map((l) => [l.slice(0, l.indexOf(": ")), l.slice(l.indexOf(": ") + 2)]));

/**
 * A marked run of another process in the checkout `folder`, with the seconds since it began. It is believed as the clone's record is:
 * while its process lives and its file is no older than `ttl` (verify.busy_ttl), not only for the minute a reader of steps allows.
 */
export function markedIn(folder: string, ttl: number, io: BusyIo = realBusyIo): { readonly age: number } | undefined {
  const dir = stepsDir(folder);
  for (const { name } of vfs.dirEntries(dir)) {
    if (!/^[1-9][0-9]*$/.test(name) || Number(name) === io.pid) continue;
    const file = paths.join(dir, name);
    const says = linesOf(file);
    if (says.get("skips") !== "clone" || says.get("pid") !== name || !samePlace(says.get("checkout") ?? "", folder)) continue;
    if (!io.alive(Number(name)) || ageOf(file, io) > ttl) continue;
    return { age: Math.max(0, io.now() - (Number(says.get("began")) || io.now())) };
  }
  return undefined;
}

/** What `busyAcquire` does with the marks: this run's own, which it may set only with `mayskip`, and the others of its checkout. */
export function stepMarks(ctx: JigCtx, step: RunStep, mayskip: boolean, io: BusyIo): Marks {
  return {
    mark: mayskip ? () => step.mark() : undefined,
    unmark: () => step.unmark(),
    otherHere: (ttl) => markedIn(ctx.root, ttl, io) !== undefined,
  };
}

/** What a file says of its command. */
export interface SeenStep {
  readonly command: StepCommand;
  /** Its task, where the command was told one: "" for a `jig verify`, which is of whatever its checkout is of. */
  readonly task: string;
  readonly checkout: string;
  readonly pid: number;
  /** When it began, in seconds since the epoch, and for how long it has run, or had when it was cut off. */
  readonly began: number;
  readonly seconds: number;
  /** When it came to the first of its parts, or began, where that is not said. */
  readonly checks: number;
  readonly step: string;
  /** The checkout whose run it waits for; "" while it waits for none. */
  readonly waits: string;
  /** It was cut off: its process is gone, and it did not say that it ended. */
  readonly stopped: boolean;
}

/** The commands that run in the clone of `root`, and those that were cut off lately, by when they began. */
export function readSteps(root: string, io: BusyIo = realBusyIo): SeenStep[] {
  const dir = stepsDir(root);
  const out: SeenStep[] = [];
  for (const { name } of vfs.dirEntries(dir)) {
    if (!/^[1-9][0-9]*$/.test(name)) continue;
    const file = paths.join(dir, name);
    const says = linesOf(file);
    const of = (key: string): string => says.get(key) ?? "";
    const command = COMMANDS.find((c) => c === of("command"));
    if (command === undefined || of("pid") !== name || !/^[0-9]+$/.test(of("began"))) continue;
    const stopped = !io.alive(Number(name));
    const age = ageOf(file, io);
    if (age > (stopped ? GONE : FRESH)) continue;
    const began = Number(of("began"));
    const checks = /^[0-9]+$/.test(of("checks")) ? Number(of("checks")) : began;
    out.push({ command, task: of("task"), checkout: of("checkout"), pid: Number(name), began, seconds: Math.max(0, io.now() - (stopped ? age : 0) - began), checks, step: of("step"), waits: of("waits"), stopped });
  }
  return out.sort((a, b) => a.began - b.began);
}
