// The watcher of a test file that cannot stop itself (tools/stuck.ts), on files that hang for real: only another process shows that a
// thread caught in a loop is stopped.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, test } from "node:test";
import { ended, runner } from "./stuck-kit.ts";

describe("a test file that hangs", { concurrency: true }, () => {
  for (const [what, body] of [
    ["a loop that never ends", 'test("hangs", () => { for (;;); });'],
    ["a wait that never ends", 'test("hangs", () => new Promise(() => setInterval(() => {}, 50)));'],
  ] as const) {
    test(`${what} is stopped at the limit, and the file and its test are named`, async (t) => {
      const w = runner(t, `test("quick", () => {});\n${body}`, "0.6");
      const { code, out } = await ended(spawn(process.execPath, w.args, { env: w.env, timeout: 60_000 }));
      assert.equal(code, 1, out);
      assert.match(out, /tools\/stuck\.ts: .*hangs\.test\.mjs was stopped: no test started or finished for 0\.6 s; running: "hangs"/);
    });
  }

  test("a file longer than the limit whose tests come and go is left alone", async (t) => {
    const w = runner(t, 'for (let i = 0; i < 6; i++) test(`${i}`, () => new Promise((r) => setTimeout(r, 130)));', "0.6");
    const { code, out } = await ended(spawn(process.execPath, w.args, { env: w.env, timeout: 60_000 }));
    assert.equal(code, 0, out);
  });
});
