// `jig verify` as the command line gives it (cli/verify.ts, core/verify/verify.ts): what it refuses before anything runs, `--list`,
// and a run of a profile through a fake script runner (the profile is not started: next/ts/test/profile-*.test.ts run the modules).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { cmdVerify, countLeftToCi, skipLinesAllScoped } from "../src/core/verify/verify.ts";
import { exec } from "../src/core/exec.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import type { ScriptOpts } from "../src/core/exec.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { makeProject, packageRoot, tmpDir } from "./helpers.ts";

interface Result {
  code: number;
  out: string;
  err: string;
}

// The PATH of a run here: this one without a directory that holds docker, so no detector asks this machine's containers.
const NO_DOCKER_PATH = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "docker")))
  .join(path.delimiter);

/** The environment as a host without docker sees it: nothing to ask, no prefix run. */
const noDocker: RunEnvIo = {
  exec,
  onPath: () => false,
  environment: () => Promise.reject(new Error("no environment here")),
};

/** An install with nothing left for `jig upgrade` to place: the staleness gate lets the run go on. */
const nothingPending = (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] });

async function jigVerify(cwd: string, args: readonly string[], stdin = ""): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: ["verify", ...args],
    env: { HOME: cwd, PATH: NO_DOCKER_PATH },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    stdin: () => Promise.resolve(stdin),
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  });
  return { code, out, err };
}

function withProfiles(t: { after(fn: () => void): void }, config = "profiles: [alpha]\n"): string {
  const root = makeProject(tmpDir(t), config);
  for (const [name, yaml] of [["generic", "detect: always\nverifies: nothing\n"], ["alpha", "detect: [\"**/*.sh\"]\nscope: [changed]\n"]] as const) {
    const dir = path.join(root, ".ai", "profiles", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "profile.yaml"), yaml);
    fs.writeFileSync(path.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
  }
  return root;
}

test("the arguments are refused in plain text, `--json` too, and before anything runs", async (t) => {
  const root = withProfiles(t);
  for (const [args, message] of [
    [["--bogus"], "verify: unknown argument: --bogus"],
    [["--json"], "verify: unknown argument: --json"],
    [["--profile"], "verify: --profile requires a value"],
    [["--profile", ""], "invalid profile name: "],
    [["--profile", "a b"], "invalid profile name: a b"],
    [["--profile", "a,,b"], "invalid profile name: "],
    [["--base"], "verify: --base requires a value"],
    [["--files"], "verify: --files requires a value"],
    [["--list", "--explain"], "verify: --list cannot be combined with --explain"],
    [["--full", "--changed"], "verify: --full cannot be combined with --changed or --base"],
    [["--base", "main"], "verify: --base requires --changed"],
    [["--files", "a", "--full"], "verify: --files cannot be combined with --full"],
    [["--files", "a", "--changed"], "verify: --files cannot be combined with --changed"],
    [["--files", "a", "--base", "x"], "verify: --files cannot be combined with --base"],
    [["--files", ","], "verify: --files is empty"],
    [["--files", "../x"], "verify: --files path is outside the project (.. segment): ../x"],
    [["--changed", "--base", "nope"], "verify: not a commit: nope"],
  ] as const) {
    const r = await jigVerify(root, args);
    assert.deepEqual(r, { code: 1, out: "", err: `jig: error: ${message}\n` }, args.join(" "));
  }
});

test("outside an initialised project it asks for init, before it reads an argument", async (t) => {
  const dir = tmpDir(t);
  assert.equal((await jigVerify(dir, ["--bogus"])).err, "jig: error: not inside a git repository\n");
  const repo = makeProject(tmpDir(t));
  fs.rmSync(path.join(repo, ".ai", "config.yaml"));
  assert.equal((await jigVerify(repo, ["--bogus"])).err, "jig: error: project is not initialised; run: jig init\n");
});

test("--list names what is installed and a stack that does not resolve; an invalid verify.full_run is refused", async (t) => {
  const root = withProfiles(t, "profiles: [alpha, ghost]\nverify.full_run: sometimes\n");
  assert.deepEqual(await jigVerify(root, ["--list"]), { code: 0, out: "generic: installed\nalpha: installed\nghost: not installed\n", err: "" });
  assert.equal((await jigVerify(root, [])).err, "jig: error: verify: invalid verify.full_run: sometimes (expected local or ci)\n");
  const bad = withProfiles(t, "profiles: [alpha]\n");
  fs.writeFileSync(path.join(bad, ".ai", "profiles", "alpha", "profile.yaml"), "extends: nowhere\n");
  const listed = await jigVerify(bad, ["--list"]);
  assert.equal(listed.code, 1);
  assert.match(listed.out, /^generic: installed\nalpha: installed\nFAIL alpha: extends 'nowhere', which is not installed \(run jig upgrade\)\n$/);
});

// The root in the port's own form, forward slashes on Windows too, as the command line finds it (storage/project.ts).
function ctxOf(root: string) {
  return { root: root.replaceAll("\\", "/"), exec, clock: systemClock({}), env: { HOME: root, PATH: process.env["PATH"] }, keys: KEY_LISTS, lib: undefined };
}

test("a run: each profile's status is a result and the summary says what the run was", async (t) => {
  const root = withProfiles(t);
  const answers: Record<string, { code: number; text: string }> = {
    generic: { code: 2, text: "generic: repository: skip (nothing)\n" },
    alpha: { code: 0, text: "alpha: lint: pass\n" },
  };
  const seen: ScriptOpts[] = [];
  let out = "";
  const code = await cmdVerify({
    ctx: ctxOf(root),
    args: [],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: noDocker,
    pending: nothingPending,
    runScript: (script, opts) => {
      seen.push(opts);
      const a = answers[path.basename(path.dirname(script))] as { code: number; text: string };
      return Promise.resolve({ code: a.code, stdout: Buffer.from(opts.mode === "live" ? "" : a.text), stderr: Buffer.alloc(0) });
    },
  });
  assert.equal(code, 0);
  assert.equal(out, "RESULT generic: skip\nRESULT alpha: pass\nverify: 2 profiles, 1 pass, 0 fail, 1 skip, 0 incomplete\n");
  // Nothing narrows an unscoped run, so the profile is told no scope and its output stays live.
  assert.deepEqual(seen.map((o) => o.mode), ["live", "live"]);
  for (const o of seen) {
    assert.equal(o.env["JIG_VERIFY_SCOPE"], undefined);
    assert.ok("JIG_VERIFY_SCOPE" in o.env);
    assert.equal(o.env["JIG_PROJECT"], root);
  }
});

test("a profile killed by a signal is incomplete and the run did not finish (exit 3)", async (t) => {
  const root = withProfiles(t);
  fs.writeFileSync(path.join(root, "a.sh"), "x\n");
  const codes = [137];
  let out = "";
  const code = await cmdVerify({
    ctx: ctxOf(root),
    args: ["--files", "a.sh"],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: noDocker,
    pending: nothingPending,
    runScript: (_script, opts) => {
      // A narrowed run is given the scope as the env contract has it, and its streams merged.
      assert.equal(opts.mode, "merge");
      assert.equal(opts.env["JIG_VERIFY_SCOPE"], "changed");
      assert.equal(opts.env["JIG_VERIFY_FULL_RUN"], "ci");
      return Promise.resolve({ code: codes.shift() as number, stdout: Buffer.from(""), stderr: Buffer.alloc(0) });
    },
  });
  assert.equal(code, 3);
  assert.match(out, /^verify: scope named files \(--files, 1 files\); a full set is never started here/);
  assert.match(out, /RESULT alpha: incomplete \(killed by signal 9\) \(scope: changed, 1 files\)\n/);
  assert.match(out, /verify: the run did not finish, so it neither passed nor failed — run it again\n$/);
});

test("in an environment: the prefix and the run's token go to a profile that declares it, another is skipped, the record is given back", async (t) => {
  const root = withProfiles(t, "profiles: [alpha, beta]\n");
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "run.exec: docker exec -i box\n");
  fs.writeFileSync(path.join(root, ".ai", "profiles", "alpha", "profile.yaml"), 'detect: ["**/*.sh"]\nscope: [changed, environment]\n');
  const beta = path.join(root, ".ai", "profiles", "beta");
  fs.mkdirSync(beta);
  fs.writeFileSync(path.join(beta, "profile.yaml"), "detect: always\n");
  fs.writeFileSync(path.join(beta, "verify.sh"), "exit 0\n");
  const swept: string[][] = [];
  const envIo: RunEnvIo = {
    exec,
    onPath: () => false,
    environment: (_prefix, args) => {
      if (args[0] === "sh" && args[1] === "-c" && args.length > 3) swept.push([...args.slice(4)]);
      return Promise.resolve({ code: 0, stdout: Buffer.from(args.length > 3 && args[4] === "list" ? "" : ""), stderr: Buffer.alloc(0) });
    },
  };
  const seen: Array<Record<string, string | undefined>> = [];
  let out = "";
  const code = await cmdVerify({
    ctx: { ...ctxOf(root), env: { HOME: root, JIG_VERIFY_RUN_HOST: "testhost" } },
    args: ["--profile", "alpha,beta"],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: envIo,
    pending: nothingPending,
    runScript: (_script, opts) => {
      seen.push({ ...opts.baseEnv, ...opts.env });
      return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    },
  });
  assert.equal(code, 0, out);
  assert.match(out, /^verify: checks run in docker exec -i box \(run\.exec\)\n/);
  assert.match(out, /RESULT beta: skip \(not adapted to run in docker exec -i box \(run\.exec\); its checks were not run on the host\)\n/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.["JIG_RUN_EXEC"], "docker exec -i box");
  assert.match(seen[0]?.["JIG_VERIFY_RUN_TOKEN"] ?? "", /^testhost-[0-9]+-[0-9]+$/);
  assert.equal(seen[0]?.["JIG_VERIFY_BUSY_HELD"], `${root.replaceAll("\\", "/")}/.ai/runtime/verify`);
  // Leftovers of dead runs are asked for once; a run that ended its profiles ends nothing.
  assert.deepEqual(swept, [["list", "", "5"]]);
  assert.ok(fs.existsSync(path.join(root, ".ai", "runtime", "verify")));
  assert.ok(!fs.existsSync(path.join(root, ".ai", "runtime", "verify", "busy")), "the record is given back");
});

// The orphan sweep with real pids (tests/verify.t.sh's test_verify_orphans_a_later_run_ends_a_dead_runs_processes_and_spares_a_live_ones
// at v0.51.2, which the parity replay could not hold: the processes it plants are gone by then).
test("a later run ends what a dead run of this host left, and spares a live run's and another host's", async (t) => {
  const root = withProfiles(t, "profiles: [alpha]\n");
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "run.exec: docker exec -i box\n");
  fs.writeFileSync(path.join(root, ".ai", "profiles", "alpha", "profile.yaml"), 'detect: ["**/*.sh"]\nscope: [changed, environment]\n');
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const live = process.pid;
  const ended: string[] = [];
  const envIo: RunEnvIo = {
    exec,
    onPath: () => false,
    environment: (_prefix, args) => {
      let stdout = "";
      if (args[4] === "list") stdout = `testhost-${dead}-777\ntesthost-${live}-888\nelsewhere-${dead}-999\n`;
      else if (args[4] === "end") {
        ended.push(args[5] ?? "");
        stdout = "1\n";
      }
      return Promise.resolve({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
    },
  };
  let out = "";
  const code = await cmdVerify({
    ctx: { ...ctxOf(root), env: { HOME: root, JIG_VERIFY_RUN_HOST: "testhost" } },
    args: ["--profile", "alpha"],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: envIo,
    pending: nothingPending,
    runScript: () => Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
  });
  assert.equal(code, 0, out);
  assert.deepEqual(ended, [`testhost-${dead}-777`]);
  assert.ok(out.includes(`verify: ended 1 processes a dead run (pid ${dead}) left in docker exec -i box (run.exec)\n`), out);
  assert.ok(!out.includes(`(pid ${live})`), out);
});

test("a narrowed run's output is shown as it is written, once", async (t) => {
  const root = withProfiles(t);
  fs.writeFileSync(path.join(root, "a.sh"), "x\n");
  const shown: string[] = [];
  const code = await cmdVerify({
    ctx: ctxOf(root),
    args: ["--files", "a.sh"],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => shown.push(x), err: () => {} },
    runEnvIo: noDocker,
    pending: nothingPending,
    runScript: (_script, opts) => {
      assert.equal(opts.mode, "merge");
      opts.onOutput?.(Buffer.from("alpha: lint: pa"));
      shown.push("<between>");
      opts.onOutput?.(Buffer.from("ss\n"));
      return Promise.resolve({ code: 0, stdout: Buffer.from("alpha: lint: pass\n"), stderr: Buffer.alloc(0) });
    },
  });
  assert.equal(code, 0);
  const i = shown.indexOf("<between>");
  assert.equal(shown[i - 1], "alpha: lint: pa");
  assert.equal(shown[i + 1], "ss\n");
  assert.equal(shown.filter((s) => s.includes("alpha: lint")).length, 1, "printed once, as it came");
});

test("the readers of a profile's own lines: what a skip says, and what a narrowed run left to CI", () => {
  assert.equal(skipLinesAllScoped("a: skip (scope: nothing changed)\nb: skip (scope: x)"), true);
  assert.equal(skipLinesAllScoped("a: skip (scope: nothing changed)\nb: skip (tool missing)"), false);
  assert.equal(skipLinesAllScoped("a: pass"), false);
  assert.equal(countLeftToCi("a: skip (scope: x, full set left to CI)\nb: pass (changed, full set left to CI)\nRESULT c: skip (x, full set left to CI)\nd: pass"), 2);
});

test("a stale install is refused before any profile runs; a pending state that cannot be read lets the run go on", async (t) => {
  const root = withProfiles(t);
  let ran = 0;
  const go = async (pending: Pending): Promise<{ code: number; out: string }> => {
    let out = "";
    const code = await cmdVerify({
      ctx: ctxOf(root),
      args: [],
      stdin: () => Promise.resolve(""),
      out: { out: (x) => (out += x), err: () => {} },
      runEnvIo: noDocker,
      pending: () => Promise.resolve(pending),
      runScript: () => {
        ran++;
        return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
      },
    });
    return { code, out };
  };
  assert.deepEqual(await go({ code: 0, lines: ["install .ai/profiles/shell/profile.yaml", "install .ai/profiles/shell/verify.sh"] }), {
    code: 1,
    out: "install .ai/profiles/shell/profile.yaml\ninstall .ai/profiles/shell/verify.sh\nFAIL framework: 2 framework files not installed (run jig upgrade)\n",
  });
  assert.equal((await go({ code: 0, lines: ["link .ai/profiles/shell"] })).out, "link .ai/profiles/shell\nFAIL framework: 1 framework file not installed (run jig upgrade)\n");
  assert.equal(ran, 0);
  assert.equal((await go({ code: 3, lines: [] })).code, 0);
  assert.equal(ran, 2);
});
