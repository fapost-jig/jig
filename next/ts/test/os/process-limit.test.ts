// A call with a time limit returns at the limit even when what the program started still holds its output: `git fetch`
// leaves `git-remote-http` or ssh behind, and `close` of the pipes never came (core/os/process.ts, runProgram). No network:
// the programs are a shell (node on Windows). Each process here ends by itself after a few seconds, and is killed after the test.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { pidAlive, runProgram } from "../../src/core/os/process.ts";
import type { RunResult } from "../../src/core/os/process.ts";
import { tmpDir } from "../helpers.ts";

const posix = process.platform !== "win32";

/** The directory of one test; the pids its programs wrote to `pid*` files are killed when it ends, whatever the result. */
function scene(t: TestContext): { dir: string; pid: (name: string) => number } {
  let dir = "";
  const pid = (name: string): number => Number(fs.readFileSync(path.join(dir, name), "utf8").trim());
  // Registered before `tmpDir`'s own hook, which removes the directory with the pids.
  t.after(() => {
    for (const name of fs.readdirSync(dir).filter((f) => f.startsWith("pid"))) {
      try {
        process.kill(pid(name), "SIGKILL");
      } catch {
        // gone already
      }
    }
  });
  dir = tmpDir(t);
  return { dir, pid };
}

/** The result and the milliseconds it took. */
async function timed(run: Promise<RunResult>): Promise<{ r: RunResult; ms: number }> {
  const t0 = Date.now();
  const r = await run;
  return { r, ms: Date.now() - t0 };
}

/** Whether `pid` is gone, giving the kernel a second to reap it. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 10));
  return !pidAlive(pid);
}

test("at the limit what the program started is stopped too, one that ignores TERM included, and what was printed is returned", async (t) => {
  const { dir, pid } = scene(t);
  // Windows starts two nodes before the limit: it gets a longer one, and helpers that outlive the longer bound.
  const limit = posix ? 300 : 3000;
  const held = "setTimeout(() => {}, 15000)";
  const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(held)}], { stdio: "inherit" }); require("node:fs").writeFileSync("pid1", String(c.pid)); process.stdout.write("before\\n"); setTimeout(() => {}, 15000);`;
  const { r, ms } = posix
    ? await timed(runProgram("sh", ["-c", "echo before; sleep 8 & echo $! > pid1; (trap '' TERM; exec sleep 8) & echo $! > pid2; wait"], { cwd: dir, timeoutMs: limit }))
    : await timed(runProgram(process.execPath, ["-e", script], { cwd: dir, timeoutMs: limit }));
  assert.ok(ms < limit + 3500, `returned after ${ms} ms`);
  assert.equal(r.timedOut, true);
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout.toString("utf8"), "before\n");
  for (const name of posix ? ["pid1", "pid2"] : ["pid1"]) assert.ok(await gone(pid(name)), `${name} is gone`);
});

test("a program that left its output to a background job: the call returns at the limit and the job is left running", { skip: !posix }, async (t) => {
  const { dir, pid } = scene(t);
  const { r, ms } = await timed(runProgram("sh", ["-c", "echo before; sleep 8 & echo $! > pid1"], { cwd: dir, timeoutMs: 300 }));
  assert.ok(ms < 4000, `returned after ${ms} ms`);
  assert.deepEqual([r.code, r.timedOut, r.stdout.toString("utf8")], [0, true, "before\n"]);
  assert.ok(pidAlive(pid("pid1")), "a job that is no longer the program's child is not signalled");
});

test("a call that ends in time waits for all its output, and its program stays in the caller's process group", { skip: !posix }, async () => {
  const r = await runProgram("sh", ["-c", "(sleep 0.1; echo late) & ps -o pgid= -p $$; exit 3"], { timeoutMs: 10_000 });
  const own = await runProgram("sh", ["-c", "ps -o pgid= -p $PPID"]);
  assert.deepEqual([r.code, r.timedOut], [3, undefined]);
  assert.equal(r.stdout.toString("utf8"), `${own.stdout.toString("utf8")}late\n`);
});
