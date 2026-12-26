// The watcher of a test file (tools/stuck.ts) when the machine sleeps, which is not a hang, and when the runner of the file is gone.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { whenStill } from "../tools/stuck.ts";
import { STUCK, TELLS_PID, ended, pidOf, runner, there } from "./stuck-kit.ts";

describe("a test file whose machine or runner stops", { concurrency: true }, () => {
  // The watcher's thread sleeps here and nothing else does. Stopping a process (SIGSTOP) would be nearer to a sleeping machine, but on
  // GitHub's macOS machines a job's steps share a process group with the program that runs the job, and a stopped process in it
  // gets the whole group killed: the job hangs to its limit and leaves no log (actions/runner#4775; two runs of pull request #1044).
  test("time the machine slept is not time a test took", async (t) => {
    let looks = 0;
    let stuck = 0;
    const timer = whenStill(0.4, () => (looks++, 0), () => void (stuck ||= looks));
    t.after(() => clearInterval(timer));
    while (looks < 2) await sleep(5);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    while (stuck === 0) await sleep(5);
    // The first look has nothing to compare with; four ticks of 0.1 s after it make the limit, asleep or not.
    assert.equal(stuck, 5);
  });

  test("a program a test starts may outlive it: it is not a test file, though it inherits the test's environment", async (t) => {
    // The test ends once the program is up, so that the program sees its parent go.
    const w = runner(
      t,
      `import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const at = (name) => fileURLToPath(new URL(name, import.meta.url));
test("starts it", async () => {
  spawn(process.execPath, [at("program.mjs")], { detached: true, stdio: "ignore" }).unref();
  while (!fs.existsSync(at("up"))) await new Promise((r) => setTimeout(r, 10));
});`,
      "0.6",
    );
    const program = `import fs from "node:fs";
import ${JSON.stringify(STUCK)};
const at = (name) => new URL(name, import.meta.url);
fs.writeFileSync(at("up"), "");
setTimeout(() => fs.writeFileSync(at("answer"), ""), 600);
`;
    fs.writeFileSync(path.join(w.dir, "program.mjs"), program);
    const { code, out } = await ended(spawn(process.execPath, w.args, { env: w.env, timeout: 60_000 }));
    assert.equal(code, 0, out);
    const answer = path.join(w.dir, "answer");
    for (let i = 0; i < 150 && !fs.existsSync(answer); i++) await sleep(20);
    assert.ok(fs.existsSync(answer), "the program was stopped with the test that started it");
  });

  test("a loop whose runner was killed ends by itself, long before the limit", async (t) => {
    const w = runner(t, `test("tells its pid", () => { ${TELLS_PID} for (;;); });`, "60");
    const child = spawn(process.execPath, w.args, { env: w.env, stdio: "ignore" });
    const pid = await pidOf(w.dir);
    t.after(() => void (there(pid) && process.kill(pid, "SIGKILL")));
    child.kill("SIGKILL");
    for (let i = 0; i < 200 && there(pid); i++) await sleep(50);
    assert.equal(there(pid), false, "the file still runs with nobody to read it");
  });
});
