// The run record of `jig verify` (`.ai/runtime/verify/busy/run` in the clone's main checkout), end to end in-process on a project `jig init`
// installed: a run holds it while its profiles run and gives it back; a worktree and its main checkout share one; a run waits while a
// live process holds it, reports having waited and goes on once the holder is gone; a record of a dead pid is taken over at once; and
// CI in the environment or `verify.busy_ttl: 0` turns the whole mechanism off, leaving a live record untouched. The holder is a real
// process of this machine (`pid` alive), since a record of the run's own pid is never a holder. The record's own mechanics (claimed
// exclusively, read by its holder's ttl, refreshed, given back only by its own pid) are in verify-runenv.test.ts, the environment's
// record and a TERM in verify-processes.test.ts, and the setting's value check in verify-busy-ttl-config.test.ts.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): test_verify_writes_and_removes_the_busy_record,
// test_verify_busy_record_resolves_to_main_checkout_from_worktree, test_verify_waits_for_a_live_record_*, test_verify_takes_over_a_dead_pid_*,
// test_verify_ci_env_ignores_a_live_record_*, test_verify_busy_ttl_zero_*.
// Rests on adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass and adr-20261023-a-claim-is-an-exclusive-create.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { cleanEnv, packageRoot, tmpDir } from "./helpers.ts";
import { git, gitEnv, readFile } from "./task-helpers.ts";
import { NO_DOCKER_PATH, installedCopy, jigIn, probeProfile, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";

type T = { after(fn: () => void): void };

/** A process that lives until it is killed: the holder of a record. */
function holder(t: T): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
  t.after(() => {
    child.kill();
  });
  return child;
}

/** `jig verify <args>` started and not awaited: its output as it comes, and the answer once it ends. */
function start(cwd: string, args: readonly string[]): { output(): string; done: Promise<number> } {
  let out = "";
  const done = run({
    argv: ["verify", ...args],
    env: { ...cleanEnv(gitEnv(cwd)), PWD: cwd, PATH: NO_DOCKER_PATH },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (x) => (out += x), err: (x) => (out += x) },
  });
  return { output: () => out, done };
}

/** Wait until `ok()` holds, polling; fail with `why()` once `seconds` have passed (sized for a loaded machine). */
async function until(ok: () => boolean, why: () => string, seconds = 60): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (!ok()) {
    if (Date.now() > end) assert.fail(why());
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const RECORD = path.join(".ai", "runtime", "verify", "busy", "run");

/** An installed project with a passing, unscoped probe profile; `ttl` is its verify.busy_ttl (a duration) when given. */
async function project(t: T, ttl?: string): Promise<string> {
  const root = await installedCopy(t, "verify-busy-generic", "generic");
  probeProfile(root, "probe", "");
  if (ttl !== undefined) {
    const r = await jigIn(root, ["config", "set", "verify.busy_ttl", ttl, "--local"]);
    assert.equal(r.code, 0, r.out);
  }
  return root;
}

const hold = (root: string, pid: number | undefined): void => write(root, RECORD, `checkout: /elsewhere\npid: ${pid}\n`);

test("a run holds the record while its profiles run, naming its checkout and pid, and gives it back", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-busy-generic", "generic");
  write(root, ".ai/profiles/seen/profile.yaml", "name: seen\ndescription: copies the record it runs under.\ndetect: always\n");
  write(root, ".ai/profiles/seen/verify.sh", "#!/usr/bin/env bash\nif [ -f .ai/runtime/verify/busy/run ]; then\n  cp .ai/runtime/verify/busy/run seen-record.txt\nfi\nexit 0\n", 0o755);
  const r = await verify(root, ["--profile", "seen"]);
  assert.equal(r.code, 0, r.out);
  const seen = readFile(root, "seen-record.txt");
  assert.ok(seen.includes(`checkout: ${fs.realpathSync(root)}`), seen);
  assert.ok(/^pid: [0-9]+$/m.test(seen), seen);
  assert.ok(!fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy")));
});

test("a worktree and its main checkout share one record: a run in the worktree writes it in the main checkout, never under its own .ai", skipOnWindows, async (t) => {
  const main = await installedCopy(t, "verify-busy-generic", "generic");
  const wt = path.join(tmpDir(t), "wt");
  git(main, "worktree", "add", "-q", wt, "-b", "wt-branch");
  const mainRecord = path.join(main, RECORD);
  write(wt, ".ai/profiles/seen/profile.yaml", "name: seen\ndescription: copies the main checkout's record.\ndetect: always\n");
  write(wt, ".ai/profiles/seen/verify.sh", `#!/usr/bin/env bash\nif [ -f "${mainRecord}" ]; then\n  cp "${mainRecord}" seen-record.txt\nfi\nexit 0\n`, 0o755);
  const r = await verify(wt, ["--profile", "seen"]);
  assert.equal(r.code, 0, r.out);
  // The record names the checkout the run is in, not the one it lives in: that is the whole claim.
  const seen = readFile(wt, "seen-record.txt");
  assert.ok(seen.includes(`checkout: ${fs.realpathSync(wt)}`), seen);
  assert.ok(/^pid: [0-9]+$/m.test(seen), seen);
  // Never under the worktree's own .ai (its `green` record of a passed run, ADR-20261208, is a checkout's own and may be there).
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "runtime", "verify", "busy")));
  assert.ok(!fs.existsSync(path.join(main, ".ai", "runtime", "verify", "busy")));
});

test("a run waits while a live process holds the record, reports having waited, and goes on once the holder is gone", skipOnWindows, async (t) => {
  // Long on purpose: the expiry must not be what frees the record, or the test would pass for the wrong reason.
  const root = await project(t, "5m");
  const h = holder(t);
  hold(root, h.pid);
  // The holder is killed only once the run has said, itself, that it is waiting, never after a fixed pause: a pause races the run's own startup.
  const v = start(root, ["--profile", "probe"]);
  await until(
    () => v.output().includes("waiting for it"),
    () => `verify never said it was waiting: ${v.output()}; record now: ${readFile(root, RECORD)}`,
  );
  assert.ok(v.output().includes("verify: another run holds this clone (in /elsewhere, started "), v.output());
  assert.ok(v.output().includes("set verify.busy_ttl: 0 in .ai/config.local.yaml never to wait"), v.output());
  h.kill();
  assert.equal(await v.done, 0, v.output());
  assert.ok(v.output().includes("verify: waited"), v.output());
  assert.ok(v.output().includes("RESULT probe: pass"), v.output());
  assert.ok(!fs.existsSync(path.join(root, RECORD)));
});

test("a record of a dead pid is taken over at once; CI in the environment and verify.busy_ttl: 0 each ignore a live record and leave it untouched", skipOnWindows, async (t) => {
  const root = await project(t, "20s");
  // A pid that was reaped before the record is read.
  const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => dead.on("exit", resolve));
  hold(root, dead.pid);
  let r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("verify: waited"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass"), r.out);

  // CI turns the whole mechanism off: a live record is neither waited for nor touched.
  const h = holder(t);
  hold(root, h.pid);
  r = await verify(root, ["--profile", "probe"], { env: { CI: "1" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("verify: waited"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass"), r.out);
  assert.equal(readFile(root, RECORD), `checkout: /elsewhere\npid: ${h.pid}\n`);

  // verify.busy_ttl: 0 is the escape hatch: a live record is ignored outright, nothing waits and nothing is written.
  const off = await jigIn(root, ["config", "set", "verify.busy_ttl", "0", "--local"]);
  assert.equal(off.code, 0, off.out);
  r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("verify: waited"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass"), r.out);
  assert.equal(readFile(root, RECORD), `checkout: /elsewhere\npid: ${h.pid}\n`);
});
