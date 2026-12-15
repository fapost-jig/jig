// `jig verify` where the project's checks run (core/verify/verify.ts with runenv.ts): the plan names the environment or refuses, a
// refusal ends 3 and runs nothing, the prefix goes to a stock profile module that declares `environment` and every command it starts
// carries the run's token, a profile that never declared it is skipped and covers nothing, no JIG_RUN_EXEC of the caller leaks into
// a profile, and Herd's bin is first on PATH for every profile. Docker and the environment's prefix are answered by fakes
// (RunEnvIo, runenv-fake-env.ts); the profiles are real stock profiles installed by `jig init`, or script profiles through a fake runner.
// Moved from tests/runenv.t.sh (task bash-tests-to-ts-6).
// Rests on adr-20261001-checks-run-where-the-project-runs and adr-20261125-verify-ends-the-processes-it-started.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import type { ExecResult, ScriptOpts } from "../src/core/exec.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { fakeEnv } from "./runenv-fake-env.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

type T = { after(fn: () => void): void };

const skipOnWindows = { skip: process.platform === "win32" ? "the prefix is written as words, and a Windows path or a link does not survive that" : false };
const nothingPending = (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] });

interface Outcome {
  readonly code: number;
  readonly out: string;
}

interface Scripted {
  readonly env: Record<string, string | undefined>;
  readonly script: string;
}

/** `jig verify <args>` in-process; `runScript` answers a profile's script, when given (no script is started then). */
async function verify(
  root: string,
  args: readonly string[],
  o: { env?: Record<string, string>; io?: RunEnvIo; runScript?: (script: string, opts: ScriptOpts) => ExecResult } = {},
): Promise<Outcome> {
  let out = "";
  const code = await cmdVerify({
    ctx: { root, exec, clock: systemClock({}), env: { HOME: root, PATH: path.dirname(process.execPath), ...o.env }, keys: KEY_LISTS, lib: undefined },
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: o.io ?? noDocker,
    pending: nothingPending,
    ...(o.runScript !== undefined ? { runScript: (script: string, opts: ScriptOpts) => Promise.resolve((o.runScript as (s: string, p: ScriptOpts) => ExecResult)(script, opts)) } : {}),
  });
  return { code, out };
}

const noDocker: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.reject(new Error("no environment here")) };

/** An environment that answers every prefix run with `code`/`stderr`, and holds no docker. */
function answering(code: number, stderr = ""): RunEnvIo {
  return { exec, onPath: () => false, environment: () => Promise.resolve({ code, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) }) };
}

/** A project of script profiles: `declared` profiles say `scope: [environment]`, the others never declared it. Every script is answered by `runScript`. */
function scripted(t: T, profiles: Record<string, { environment: boolean; covers?: string; checks?: string }>, files: Record<string, string> = {}): string {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(path.join(root, ".ai", "profiles"), { recursive: true });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env: cleanEnv({ HOME: root }) });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), `profiles: [${Object.keys(profiles).join(", ")}]\n`);
  for (const [name, p] of Object.entries(profiles)) {
    const dir = path.join(root, ".ai", "profiles", name);
    fs.mkdirSync(dir);
    const scope = p.environment ? "scope: [changed, explain, environment]\n" : "scope: [changed, explain]\n";
    fs.writeFileSync(path.join(dir, "profile.yaml"), `name: ${name}\ndescription: probe.\ndetect: always\n${scope}${p.covers !== undefined ? `covers: [${p.covers}]\n` : ""}${p.checks !== undefined ? `checks: [${p.checks}]\n` : ""}`);
    fs.writeFileSync(path.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const ok = (stdout = ""): ExecResult => ({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
const profileOf = (script: string): string => path.basename(path.dirname(script));

// --- the plan and the refusal ------------------------------------------------------------------------------------------------

test("--explain names the environment, or refuses (exit 1) when it is not running; a refusal of a run is exit 3 and nothing is started", async (t) => {
  const root = scripted(t, { alpha: { environment: true } });
  let started = 0;
  const runScript = (): ExecResult => {
    started++;
    return ok("PLAN alpha: lint (probe): full (full scope)\n");
  };
  const host = await verify(root, ["--explain", "--profile", "alpha"], { runScript });
  assert.equal(host.code, 0, host.out);
  assert.ok(host.out.includes("verify: checks run in host\n"), host.out);

  // DDEV, as a person's php project under it.
  fs.mkdirSync(path.join(root, ".ddev"));
  fs.writeFileSync(path.join(root, ".ddev", "config.yaml"), "name: x\n");
  const ddev = await verify(root, ["--explain", "--profile", "alpha"], { runScript, io: answering(0) });
  assert.equal(ddev.code, 0, ddev.out);
  assert.ok(ddev.out.includes("verify: checks run in ddev exec --raw (DDEV, detected)\n"), ddev.out);

  const down = await verify(root, ["--explain", "--profile", "alpha"], { runScript, io: answering(1, "ddev: the environment is not running\n") });
  assert.equal(down.code, 1, down.out);
  assert.ok(down.out.includes("verify: refused: the environment is not running"), down.out);

  // Signs of a container with no detector: a run is refused with exit 3, and no check starts.
  const unread = scripted(t, { alpha: { environment: true } }, { "docker-compose.yml": "services:\n  mysql:\n    image: mysql:8\n", ".env": "DB_HOST=mysql\n" });
  started = 0;
  const refused = await verify(unread, ["--profile", "alpha"], { runScript });
  assert.equal(refused.code, 3, refused.out);
  assert.ok(refused.out.includes("verify: refused: this project looks like it runs in a container"), refused.out);
  assert.ok(!refused.out.includes("RESULT"), refused.out);
  assert.equal(started, 0, "no profile was started on the host");
});

// --- what a profile is handed ---------------------------------------------------------------------------------------------------

test("a profile that never declared `environment` is skipped under a prefix and covers nothing; the caller's JIG_RUN_EXEC is never leaked", async (t) => {
  const root = scripted(t, {
    hostonly: { environment: false, covers: "lower:tests" },
    lower: { environment: true, checks: "tests" },
  });
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "run.exec: docker exec -i box\n");
  const seen = new Map<string, Scripted>();
  const r = await verify(root, ["--profile", "hostonly,lower"], {
    io: answering(0),
    runScript: (script, opts) => {
      seen.set(profileOf(script), { env: { ...opts.baseEnv, ...opts.env }, script });
      return ok();
    },
  });
  assert.ok(r.out.includes("RESULT hostonly: skip (not adapted to run in docker exec -i box (run.exec); its checks were not run on the host)"), r.out);
  assert.deepEqual([...seen.keys()], ["lower"], "the unadapted profile never ran");
  // hostonly is not run under the prefix, so it covers nothing for anyone.
  assert.equal(seen.get("lower")?.env["JIG_VERIFY_COVERED"], undefined);
  assert.equal(seen.get("lower")?.env["JIG_RUN_EXEC"], "docker exec -i box");
  // The same profiles on the host: hostonly runs, and what it covers is handed to lower.
  fs.rmSync(path.join(root, ".ai", "config.local.yaml"));
  const onHost = new Map<string, string>();
  await verify(root, ["--profile", "hostonly,lower"], {
    runScript: (script, opts) => {
      onHost.set(profileOf(script), { ...opts.baseEnv, ...opts.env }["JIG_VERIFY_COVERED"] ?? "");
      return ok();
    },
  });
  assert.notEqual(onHost.get("lower"), "", "on the host the cover is handed over");
});

test("on the host no profile is handed a prefix, whatever JIG_RUN_EXEC the caller's environment holds", async (t) => {
  const root = scripted(t, { yes: { environment: true }, no: { environment: false } });
  const seen: Array<Record<string, string | undefined>> = [];
  const r = await verify(root, ["--profile", "yes,no"], {
    env: { JIG_RUN_EXEC: "leak" },
    runScript: (_script, opts) => {
      seen.push({ ...opts.baseEnv, ...opts.env });
      return ok();
    },
  });
  assert.equal(r.code, 0, r.out);
  assert.equal(seen.length, 2);
  for (const env of seen) assert.equal(env["JIG_RUN_EXEC"], undefined, "no prefix leaked");
});

test("Herd's bin is first on PATH for every profile, and the run says so", skipOnWindows, async (t) => {
  const root = scripted(t, { probe: { environment: false } });
  const home = path.join(path.dirname(root), "home");
  const herd = path.join(home, "Library", "Application Support", "Herd");
  fs.mkdirSync(path.join(herd, "bin"), { recursive: true });
  fs.mkdirSync(path.join(herd, "config", "valet"), { recursive: true });
  fs.writeFileSync(path.join(herd, "bin", "php"), "#!/bin/sh\necho herd php\n", { mode: 0o755 });
  fs.writeFileSync(path.join(herd, "config", "valet", "config.json"), JSON.stringify({ tld: "test", paths: [fs.realpathSync(path.dirname(root))] }));
  let first = "";
  const r = await verify(root, ["--profile", "probe"], {
    env: { HOME: home },
    runScript: (_script, opts) => {
      first = ((opts.baseEnv["PATH"] ?? "").split(path.delimiter)[0]) ?? "";
      return ok();
    },
  });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: checks run in host, with ${path.join(herd, "bin")} first on PATH (Laravel Herd, detected)`), r.out);
  assert.equal(first, path.join(herd, "bin"));
});

// --- a stock profile through the environment --------------------------------------------------------------------------------------

/** A repository with `jig init --profiles laravel` from this checkout and a Laravel project's own files, built once. */
async function laravelProject(t: T): Promise<string> {
  return copyProject(
    t,
    await prototype("runenv-laravel", async (p) => {
      const root = path.join(tmpDir(p), "proj");
      fs.mkdirSync(root);
      const env = cleanEnv({ HOME: root });
      proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
      proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
      let out = "";
      const code = await run({ argv: ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", "laravel"], env: { ...env, PWD: root }, cwd: root, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (x) => (out += x), err: (x) => (out += x) } });
      assert.equal(code, 0, out);
      for (const [rel, text] of Object.entries({ artisan: "", "vendor/bin/phpunit": "", "vendor/bin/sail": "", ".env": "DB_HOST=mysql\n" })) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text);
      }
      return root;
    }),
  );
}

test("a Laravel project runs php through the environment: every command carries the run's token, and the profile is the layer's", skipOnWindows, async (t) => {
  const root = await laravelProject(t);
  const env = fakeEnv(tmpDir(t), {
    tools: ["php", "composer", "vendor/bin/phpunit", "sh"],
    answers: [{ includes: "vendor/bin/phpunit --version", stdout: "PHPUnit 11.0.0\n" }],
  });
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), `run.exec: ${env.prefix.join(" ")}\n`);
  const r = await verify(root, ["--profile", "laravel"], { io: answering(0) });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: checks run in ${env.prefix.join(" ")} (run.exec)`), r.out);
  assert.ok(r.out.includes("verify: php:tests: command from laravel"), r.out);
  assert.ok(r.out.includes("php: tests (phpunit): pass (PHPUnit 11.0.0)"), r.out);
  const raw = env.rawCalls().filter((c) => !c.startsWith("sh -c"));
  assert.ok(raw.length > 0 && raw.every((c) => /^env JIG_VERIFY_RUN=\S+ /.test(c)), raw.join("\n"));
  assert.ok(env.calls().includes("php artisan test"), env.calls().join("\n"));
  assert.ok(env.calls().includes("vendor/bin/phpunit --version"), env.calls().join("\n"));
});
