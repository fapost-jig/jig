// `jig verify` run as a process of its own (scripts/jig), with another process beside it: a live holder of the record
// of the environment it shares with another clone, a TERM sent while a profile runs, and a reader of a narrowed run's output
// that answers it. What tests/verify-bash.t.sh held for bash and a replay cannot: it runs each call alone.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

const skipOnWindows = { skip: process.platform === "win32" };
const launcher = path.join(repoRoot, "scripts", "jig");

interface Started {
  readonly child: ChildProcess;
  /** Everything the run wrote so far, both streams. */
  output(): string;
  /** Its exit status once it ended (128 + N for a signal); not waiting for its outputs, which a process it left may hold. */
  readonly done: Promise<number>;
}

/** `jig verify <args>` as a process of its own, its output collected as it comes. */
function startVerify(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv): Started {
  const child = spawn(process.execPath, [launcher, "verify", ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout?.on("data", (b: Buffer) => (text += b.toString()));
  child.stderr?.on("data", (b: Buffer) => (text += b.toString()));
  const done = new Promise<number>((resolve) => {
    child.on("exit", (code, signal) => resolve(code ?? (signal === null ? 1 : 128 + 15)));
  });
  return { child, output: () => text, done };
}

/** Wait until `ok()` holds, polling; fail with `why()` once `seconds` have passed (sized for a loaded machine). */
async function until(ok: () => boolean, why: () => string, seconds = 60): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (!ok()) {
    if (Date.now() > end) assert.fail(why());
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A process that lives until it is killed: the holder of a record. */
function holder(t: { after(fn: () => void): void }): ChildProcess {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  t.after(() => {
    child.kill();
  });
  return child;
}

async function jigIn(cwd: string, argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  let out = "";
  const code = await run({ argv: [...argv], env, cwd, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (t) => (out += t), err: (t) => (out += t) } });
  assert.equal(code, 0, out);
}

/**
 * A project installed with generic whose checks run in the container `shared-php` through a `docker` stub that runs the
 * command here, the cache directory inside the test's own, and a passing `probe` profile adapted to the environment. CI is
 * left out of the environment: under CI a run holds no record at all.
 */
async function envProject(t: { after(fn: () => void): void }): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const bin = `${root}-stub`;
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "docker"),
    '#!/bin/sh\nshift\nwhile [ $# -gt 0 ]; do\n  case "$1" in\n    -u|-w) shift 2 ;;\n    -*) shift ;;\n    *) break ;;\n  esac\ndone\nshift\nexec "$@"\n',
    { mode: 0o755 },
  );
  const env = cleanEnv({ HOME: root, XDG_CACHE_HOME: path.join(root, "cache"), PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}` });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  await jigIn(root, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", "generic"], { ...env, PWD: root });
  await jigIn(root, ["config", "set", "verify.busy_ttl", "5m", "--local"], env);
  await jigIn(root, ["config", "set", "run.exec", "docker exec -i -w /srv/app shared-php", "--local"], env);
  const probe = path.join(root, ".ai", "profiles", "probe");
  fs.mkdirSync(probe, { recursive: true });
  fs.writeFileSync(path.join(probe, "profile.yaml"), "name: probe\ndescription: a probe.\ndetect: always\nscope: [environment]\n");
  fs.writeFileSync(path.join(probe, "verify.sh"), '#!/usr/bin/env bash\necho "probe: tests: pass"\nexit 0\n', { mode: 0o755 });
  return { root, env };
}

/** The environment's record of `shared-php`, held by a live process of another clone; with `ttl`, the holder's own. */
function holdEnvironment(root: string, pid: number, ttl?: number): string {
  const busy = path.join(root, "cache", "jig", "verify-env", "shared-php", "busy");
  fs.mkdirSync(busy, { recursive: true });
  fs.writeFileSync(path.join(busy, "run"), `checkout: /other-clone\npid: ${pid}\n${ttl === undefined ? "" : `ttl: ${ttl}\n`}`);
  return path.join(busy, "run");
}

test("a run waits for a live run of another clone in the environment they share, holding its own clone, then goes on", skipOnWindows, async (t) => {
  const { root, env } = await envProject(t);
  const h = holder(t);
  holdEnvironment(root, h.pid as number);
  const v = startVerify(root, ["--profile", "probe"], env);
  await until(
    () => v.output().includes("waiting for it"),
    () => `the run never said it was waiting: ${v.output()}`,
  );
  assert.match(v.output(), /verify: another run holds the environment shared-php \(in \/other-clone, started /);
  assert.ok(v.output().includes("set verify.busy_ttl: 0 in .ai/config.local.yaml never to wait"), v.output());
  // The clone's own record was taken first, and is held while it waits.
  assert.match(fs.readFileSync(path.join(root, ".ai", "runtime", "verify", "busy", "run"), "utf8"), /pid: /);
  h.kill();
  assert.equal(await v.done, 0, v.output());
  assert.ok(v.output().includes("for the run in /other-clone (environment shared-php)"), v.output());
  assert.ok(v.output().includes("RESULT probe: pass"), v.output());
  assert.ok(!fs.existsSync(path.join(root, "cache", "jig", "verify-env", "shared-php", "busy")));
  assert.ok(!fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy")));
});

test("the waiter believes the holder's own ttl in the record over its own", skipOnWindows, async (t) => {
  const { root, env } = await envProject(t);
  await jigIn(root, ["config", "set", "verify.busy_ttl", "30m", "--local"], env);
  const h = holder(t);
  // 31 minutes old: past the waiter's 30m, within the holder's two hours.
  const record = holdEnvironment(root, h.pid as number, 7200);
  const then = new Date(Date.now() - 1860 * 1000);
  fs.utimesSync(record, then, then);
  const v = startVerify(root, ["--profile", "probe"], env);
  await until(
    () => v.output().includes("waiting for it"),
    () => `the run took a record whose holder's ttl had not run out: ${v.output()}`,
  );
  assert.match(fs.readFileSync(record, "utf8"), /ttl: 7200/);
  h.kill();
  assert.equal(await v.done, 0, v.output());
  assert.ok(v.output().includes("RESULT probe: pass"), v.output());
});

test("a TERM while a profile runs gives back both records", skipOnWindows, async (t) => {
  const { root, env } = await envProject(t);
  fs.writeFileSync(path.join(root, ".ai", "profiles", "probe", "verify.sh"), "#!/usr/bin/env bash\necho $$ > probe.started\nexec sleep 120\n", { mode: 0o755 });
  const v = startVerify(root, ["--profile", "probe"], env);
  // The profile's sleep outlives the run and holds its outputs: it is ended, and the outputs let go, with the test.
  let leftover = 0;
  t.after(() => {
    v.child.kill("SIGKILL");
    v.child.stdout?.destroy();
    v.child.stderr?.destroy();
    if (leftover > 0) {
      try {
        process.kill(leftover, "SIGKILL");
      } catch {
        // gone already
      }
    }
  });
  await until(
    () => fs.existsSync(path.join(root, "probe.started")) && fs.readFileSync(path.join(root, "probe.started"), "utf8").trim() !== "",
    () => `the probe never started: ${v.output()}`,
  );
  leftover = Number(fs.readFileSync(path.join(root, "probe.started"), "utf8").trim());
  assert.ok(fs.existsSync(path.join(root, "cache", "jig", "verify-env", "shared-php", "busy", "run")), v.output());
  assert.ok(fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy", "run")), v.output());
  v.child.kill("SIGTERM");
  let ended = false;
  void v.done.then(() => (ended = true));
  await until(
    () => ended,
    () => `verify did not end after TERM: ${v.output()}`,
  );
  assert.ok(!fs.existsSync(path.join(root, "cache", "jig", "verify-env", "shared-php", "busy")), v.output());
  assert.ok(!fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy")), v.output());
});

/** Whether a process of that id still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

test("a TERM while a profile runs ends the profile's whole process tree before it gives back both records, and starts no other", skipOnWindows, async (t) => {
  const { root, env } = await envProject(t);
  // The profile starts a grandchild that would outlive it, and waits; the grandchild writes its pid once it runs.
  fs.writeFileSync(
    path.join(root, ".ai", "profiles", "probe", "verify.sh"),
    "#!/usr/bin/env bash\nsleep 120 &\necho $! > grandchild.pid\nwait\n",
    { mode: 0o755 },
  );
  // A second profile, next in line: a run being stopped must not start it, for nothing would end it.
  const after = path.join(root, ".ai", "profiles", "after");
  fs.mkdirSync(after, { recursive: true });
  fs.writeFileSync(path.join(after, "profile.yaml"), "name: after\ndescription: runs after the probe.\ndetect: always\nscope: [environment]\n");
  fs.writeFileSync(path.join(after, "verify.sh"), "#!/usr/bin/env bash\necho ran > after.ran\nexec sleep 120\n", { mode: 0o755 });
  const v = startVerify(root, ["--profile", "probe,after"], env);
  let grandchild = 0;
  t.after(() => {
    v.child.kill("SIGKILL");
    v.child.stdout?.destroy();
    v.child.stderr?.destroy();
    if (grandchild > 0 && alive(grandchild)) process.kill(grandchild, "SIGKILL");
  });
  const pidFile = path.join(root, "grandchild.pid");
  await until(
    () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== "",
    () => `the profile never started its grandchild: ${v.output()}`,
  );
  grandchild = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(alive(grandchild));
  v.child.kill("SIGTERM");
  assert.equal(await v.done, 143, v.output());
  // Gone by the time verify ended; a moment for the system to reap what it adopted.
  await until(
    () => !alive(grandchild),
    () => `the profile's grandchild ${grandchild} outlived the TERM: ${v.output()}`,
    5,
  );
  assert.ok(!fs.existsSync(path.join(root, "cache", "jig", "verify-env", "shared-php", "busy")), v.output());
  assert.ok(!fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy")), v.output());
  assert.ok(!fs.existsSync(path.join(root, "after.ran")), `the next profile ran after the TERM: ${v.output()}`);
});

test("a narrowed run shows a profile's line while the profile still runs", skipOnWindows, async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const env = cleanEnv({ HOME: root });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  await jigIn(root, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", "generic"], { ...env, PWD: root });
  const probe = path.join(root, ".ai", "profiles", "probe");
  fs.mkdirSync(probe, { recursive: true });
  fs.writeFileSync(path.join(probe, "profile.yaml"), "name: probe\ndescription: a probe.\ndetect: always\nscope: [changed, explain]\n");
  // It prints a progress line, then waits for the reader to have seen it: under a run that held the output until the profile
  // ended, the line never shows in time and the profile gives up.
  fs.writeFileSync(
    path.join(probe, "verify.sh"),
    '#!/usr/bin/env bash\n[ -z "${JIG_VERIFY_EXPLAIN:-}" ] || { echo "PLAN probe: tests: filtered (named files)"; exit 0; }\necho "probe: 63 / 287 ( 21%)"\ni=0\nwhile [ ! -f go ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done\n[ -f go ] || { echo "probe: tests: fail (nobody saw the progress line)"; exit 1; }\necho "probe: tests: pass (scope: 1 filters, full set left to CI)"\n',
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(root, "a.sh"), "x\n");
  proc("git", ["add", "-A"], { cwd: root, env });
  proc("git", ["commit", "-q", "-m", "add probe profile"], { cwd: root, env });
  const v = startVerify(root, ["--files", "a.sh", "--profile", "probe"], env);
  await until(
    () => v.output().includes("63 / 287"),
    () => `the progress line never showed while the profile ran: ${v.output()}`,
    20,
  );
  fs.writeFileSync(path.join(root, "go"), "");
  assert.equal(await v.done, 0, v.output());
  assert.ok(v.output().includes("probe: tests: pass"), v.output());
  // The summary still reads the kept output: the full set left to --files.
  assert.ok(v.output().includes("verify: 1 check(s) left their full set to the task's jig verify (--files)"), v.output());
});
