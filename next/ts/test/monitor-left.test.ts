// Background commands that are still alive (core/monitor/left.ts): which files are asked about, what the machine's answer says of
// them, and what is said where there is no answer. The answers of `lsof` and of `/proc` are given here as they were seen, so the
// tests are the same on every system; no process is started.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { ExecResult } from "../src/core/exec.ts";
import { LeftCommands } from "../src/core/monitor/left.ts";
import { paths } from "../src/core/os/paths.ts";
import { procWritten } from "../src/core/os/machine.ts";
import { tmpDir } from "./helpers.ts";

const T0 = 1_800_000_000_000;
const MIN = 60_000;

const answer = (stdout: string, more: Partial<{ code: number; stderr: string; timedOut: boolean }> = {}): ExecResult => ({ code: more.code ?? 0, stdout: Buffer.from(stdout), stderr: Buffer.from(more.stderr ?? ""), ...(more.timedOut === true ? { timedOut: true } : {}) });
/** The lines of `lsof -Fpan` for one open file; macOS names it by its real path, whichever one it was asked by. */
const open = (pid: number, access: string, id: string): string => `p${pid}\nf1\na${access}\nn/private/somewhere/tasks/${id}.output\n`;

/** A folder of outputs, and a machine without /proc whose `lsof` says what `says` holds. */
function world(t: TestContext) {
  const dir = path.join(tmpDir(t), "tasks");
  fs.mkdirSync(dir);
  const w = {
    dirs: [paths.fromOs(dir)],
    asked: [] as string[][],
    says: (): Promise<ExecResult> => Promise.resolve(answer("")),
    write(id: string, text: string, at = T0): void {
      fs.writeFileSync(path.join(dir, `${id}.output`), text);
      fs.utimesSync(path.join(dir, `${id}.output`), at / 1000, at / 1000);
    },
    look: (now: number, skip?: (id: string) => boolean) => left.look(w.dirs, now, skip).then((all) => all.map((c) => `${c.id} ${c.sure ? "runs" : "may run"}`)),
  };
  const left = new LeftCommands((cmd, args) => {
    assert.equal(cmd, "lsof");
    w.asked.push(args.filter((a) => a.endsWith(".output")).map((a) => path.basename(a, ".output")).sort());
    return w.says();
  }, () => undefined);
  return w;
}

test("a command runs while a process writes to its output: one that ended, or that is only read, does not", async (t) => {
  const w = world(t);
  // Longer than what is read of it, as real outputs are; the runtime's last line stands at its end.
  w.write("ended", `${"x\n".repeat(9000)}\n[exited with code 0]\n`);
  w.write("killed", "[killed]\n");
  w.write("quotes", "[exited with code 0]\nand goes on\n");
  w.write("quiet", "", T0 - 240 * MIN);
  w.write("read", "a line\n");
  w.says = () => Promise.resolve(answer(open(7, "w", "quotes") + open(8, "u", "quiet") + open(9, "r", "read"), { code: 1 }));
  assert.deepEqual(await w.look(T0), ["quiet runs", "quotes runs"]);
  assert.deepEqual(w.asked, [["quiet", "quotes", "read"]]);
});

test("the machine is asked once a minute, and not at all when nothing is left to ask about", async (t) => {
  const w = world(t);
  w.write("mine", "");
  w.write("helper", "");
  w.says = () => Promise.resolve(answer(open(7, "w", "helper")));
  const skip = (id: string): boolean => id === "mine";
  assert.deepEqual(await w.look(T0, skip), ["helper runs"]);
  assert.deepEqual(await w.look(T0 + 55_000, skip), ["helper runs"]);
  assert.deepEqual(w.asked, [["helper"]]);
  // Its end is seen at the next look, without a question.
  w.write("helper", "\n[exited with code 143]\n", T0 + 56_000);
  assert.deepEqual(await w.look(T0 + 57_000, skip), []);
  await w.look(T0 + 5 * MIN, skip);
  assert.equal(w.asked.length, 1);
  // One that nobody writes to and that never said how it ended is not asked about for ever.
  w.write("dead", "cut off");
  await w.look(T0 + 6 * MIN, skip);
  await w.look(T0 + 8 * MIN, skip);
  assert.deepEqual(w.asked, [["helper"], ["dead"]]);
});

test("where the machine gives no answer a command may still run, for an hour from its last output", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const w = world(t);
  w.write("fresh", "a line\n");
  w.write("old", "a line\n", T0 - 61 * MIN);
  const none: Array<() => Promise<ExecResult>> = [
    () => Promise.reject(new Error("cannot run lsof")),
    () => Promise.resolve(answer(open(7, "w", "old"), { timedOut: true, code: 128 })),
    () => Promise.resolve(answer("", { code: 1, stderr: "lsof: illegal option\n" })),
    // One that hangs in the kernel ends by no signal: the screen does not wait for it.
    () => {
      setImmediate(() => t.mock.timers.tick(5000));
      return new Promise(() => {});
    },
  ];
  for (const [i, says] of none.entries()) {
    w.says = says;
    assert.deepEqual(await w.look(T0 + i * MIN), ["fresh may run"], String(i));
  }
  assert.equal(w.asked.length, none.length);
  assert.deepEqual(await w.look(T0 + 59 * MIN), ["fresh may run"]);
  assert.deepEqual(await w.look(T0 + 61 * MIN), []);
});

test("/proc says who writes: by the flags a file was opened with, whatever cannot be read passed over", () => {
  const tree: Record<string, readonly string[] | string> = {
    "/proc": ["1", "self", "7", "9", "meminfo"],
    "/proc/self/fd": ["0"],
    "/proc/7/fd": ["0", "1", "2"],
    "/proc/7/fd/0": "/dev/null",
    "/proc/7/fdinfo/0": "pos:\t0\nflags:\t0100000\n",
    "/proc/7/fd/1": "/tmp/tasks/a.output",
    "/proc/7/fdinfo/1": "pos:\t12\nflags:\t0102001\nmnt_id:\t29\n",
    "/proc/7/fd/2": "/tmp/tasks/b.output",
    "/proc/7/fdinfo/2": "pos:\t12\nflags:\t0100002\n",
    "/proc/9/fd": ["3", "4"],
    "/proc/9/fd/3": "/tmp/tasks/c.output",
    "/proc/9/fdinfo/3": "pos:\t0\nflags:\t0100000\n",
    "/proc/9/fd/4": "/tmp/tasks/gone.output",
  };
  const proc = {
    list: (p: string) => (typeof tree[p] === "object" ? (tree[p] as readonly string[]) : undefined),
    link: (p: string) => (typeof tree[p] === "string" ? (tree[p] as string) : undefined),
    text: (p: string) => (typeof tree[p] === "string" ? (tree[p] as string) : undefined),
  };
  assert.deepEqual(procWritten(proc), ["/tmp/tasks/a.output", "/tmp/tasks/b.output"]);
  // A system without it, or one whose /proc is another thing, has not said that nobody writes.
  assert.equal(procWritten({ ...proc, list: () => undefined }), undefined);
  assert.equal(procWritten({ ...proc, list: (p) => (p === "/proc" ? ["1", "7"] : undefined) }), undefined);
});
