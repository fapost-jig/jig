// How `removeTree`, the cleanup behind `tmpDir`, meets files Windows still holds.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanEnv, packageRoot, removeTree, tmpDir } from "./helpers.ts";

const HELD = ["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"];
const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

test("removeTree: errors that pass on Windows are retried with growing waits", () => {
  const waits: number[] = [];
  let calls = 0;
  removeTree("d", {
    platform: "win32",
    sleep: (ms) => waits.push(ms),
    rm: () => {
      const code = HELD[calls++];
      if (code !== undefined) throw failure(code);
    },
  });
  assert.equal(calls, HELD.length + 1);
  assert.equal(waits.length, HELD.length);
  assert.ok(waits.every((ms, i) => i === 0 || ms > (waits[i - 1] as number)), `the waits grow: ${waits}`);
});

test("removeTree: an error that stays is thrown after a bounded wait, the last one", () => {
  for (const code of HELD) {
    const thrown: Error[] = [];
    let slept = 0;
    assert.throws(
      () =>
        removeTree("d", {
          platform: "win32",
          sleep: (ms) => (slept += ms),
          rm: () => {
            const e = failure(code);
            thrown.push(e);
            // A retry with no end fails here and does not hang the file.
            if (thrown.length > 100) throw new Error("no bound");
            throw e;
          },
        }),
      (e) => e === thrown.at(-1),
    );
    assert.ok(slept >= 4000 && slept <= 6000, `${code}: waited ${slept} ms`);
  }
});

test("removeTree: another code on Windows, and any error elsewhere, is thrown at once", () => {
  for (const [platform, code] of [["win32", "EIO"], ["linux", "EPERM"], ["darwin", "EBUSY"]] as const) {
    let calls = 0;
    assert.throws(
      () =>
        removeTree("d", {
          platform,
          sleep: () => assert.fail("no wait"),
          rm: () => {
            calls++;
            throw failure(code);
          },
        }),
      { code },
    );
    assert.equal(calls, 1, `${platform} ${code}`);
  }
});

/** `p`, or a failure when it has not settled in 10 s. */
async function within<T>(p: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), 10_000);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

test("removeTree removes a directory whose node.exe is still running", { skip: process.platform === "win32" ? false : "only Windows holds a running program's file" }, async (t) => {
  const dir = tmpDir(t);
  const exe = path.join(dir, "node.exe");
  fs.copyFileSync(process.execPath, exe);
  // The child lives until the file `go` appears, then 500 ms more by its own timer: removeTree blocks this process, so
  // nothing here could end it meanwhile.
  const go = path.join(tmpDir(t), "go");
  const body = "process.stdout.write('up'); const w = setInterval(() => { if (require('node:fs').existsSync(process.argv[1])) { clearInterval(w); setTimeout(() => {}, 500); } }, 20)";
  const child = spawn(exe, ["-e", body, go], { cwd: packageRoot, env: cleanEnv(), stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  try {
    await within(
      new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`the child ended before it wrote: ${code}`)));
        child.stdout.once("data", () => resolve());
      }),
      "the child's first output",
    );
    assert.throws(
      () => fs.rmSync(dir, { recursive: true, force: true }),
      (e: NodeJS.ErrnoException) => HELD.includes(e.code ?? ""),
      "one rmSync fails while the program runs",
    );
    fs.writeFileSync(go, "");
    removeTree(dir);
    assert.equal(fs.existsSync(dir), false);
  } finally {
    child.kill();
    await within(exited, "the child's end");
  }
});
