// The watcher of a test file (tools/stuck.ts) when the machine sleeps, which is not a hang, and when the runner of the file is gone.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { STUCK, TELLS_PID, ended, pidOf, runner, there } from "./stuck-kit.ts";

describe("a test file whose machine or runner stops", { concurrency: true }, () => {
  // A stopped process is what a sleeping machine looks like from inside: the clock moves on and nothing ticks. It sleeps once the
  // watcher has looked at the test, or there would be nothing for a clock to count from.
  test("time the machine slept is not time a test took", { skip: process.platform === "win32" && "no SIGSTOP on Windows" }, async (t) => {
    const w = runner(t, `const wait = (ms) => new Promise((r) => setTimeout(r, ms));\ntest("naps", async () => { await wait(300); ${TELLS_PID} await wait(60); await wait(60); });`, "0.8");
    const child = spawn(process.execPath, w.args, { env: w.env, timeout: 60_000 });
    const end = ended(child);
    const pid = await pidOf(w.dir);
    t.after(() => void (there(pid) && process.kill(pid, "SIGKILL")));
    process.kill(pid, "SIGSTOP");
    await sleep(900);
    process.kill(pid, "SIGCONT");
    const { code, out } = await end;
    assert.equal(code, 0, out);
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
