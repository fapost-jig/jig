// The host runtime check of `jig doctor` and the report it reads (core/verify/hostruntime.ts `hostRuntimeReport`, which
// `jig verify --explain` reads as well): the runtime the project's commands would meet on this machine, against what the
// project asks for in composer.json, package.json and .python-version.
//
// Moved from tests/hostruntime.t.sh (task bash-tests-to-ts-7). The runtimes are answered by the process runner the run is given
// (`php -r`, `node --version`, `python3 --version`); a file of each name on the run's PATH only says the program exists.
// Rests on adr-20261001-checks-run-where-the-project-runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import type { ExecFn, ExecResult } from "../src/core/exec.ts";
import { hostRuntimeReport } from "../src/core/verify/hostruntime.ts";
import { jig, localConfig, taskProject, writeFile } from "./task-helpers.ts";

type Answers = Readonly<Record<string, string | { code: number }>>;

/** A directory holding an empty file for each program name, so that the run finds the program on its PATH. */
function onPath(dir: string, names: readonly string[]): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(dir, process.platform === "win32" ? `${name}.exe` : name), "", { mode: 0o755 });
  return dir;
}

/** A process runner that answers the runtime questions from `answers` (the program's stdout) and hands git on to `inner`. */
function runtimes(answers: Answers | ((cmd: string, pathFirst: string) => string | { code: number }), calls: string[] = []) {
  return (inner: ExecFn): ExecFn =>
    (cmd, args, opts) => {
      if (cmd !== "php" && cmd !== "node" && cmd !== "python3" && cmd !== "python") return inner(cmd, args, opts);
      calls.push(`${cmd} ${args.join(" ")}`);
      const a = typeof answers === "function" ? answers(cmd, opts?.env?.["PATH"] ?? "") : (answers[cmd] ?? { code: 127 });
      const r: ExecResult = typeof a === "string" ? { code: 0, stdout: Buffer.from(a), stderr: Buffer.alloc(0) } : { code: a.code, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      return Promise.resolve(r);
    };
}

const COMPOSER = (php: string): string =>
  `{\n  "name": "a/b",\n  "require": {\n    "php": "${php}",\n    "ext-json": "*"\n  },\n  "require-dev": {"php": "^7"},\n  "config": {"platform": {"php": "8.1"}}\n}\n`;

/** A project that asks for PHP `php`, and a bin directory with php, node and python3 in it. */
function project(t: { after(fn: () => void): void }, php?: string): { dir: string; bin: string } {
  const dir = taskProject(t);
  if (php !== undefined) writeFile(dir, "composer.json", COMPOSER(php));
  return { dir, bin: onPath(path.join(dir, "fake-bin"), ["php", "node", "python3"]) };
}

const doctor = (dir: string, bin: string, wrapExec: ReturnType<typeof runtimes>): ReturnType<typeof jig> => jig(dir, ["doctor"], { env: { PATH: bin }, wrapExec });

// --- jig doctor ----------------------------------------------------------------------------------------------------

test("doctor warns when the host php is older than composer.json asks, and says where to run the checks instead", async (t) => {
  const { dir, bin } = project(t, "^8.4");
  const r = await doctor(dir, bin, runtimes({ php: "8.2.12" }));
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /^warn {2}host php: php 8\.2\.12 on this machine does not meet \^8\.4 \(composer\.json require\.php\)$/m);
  assert.match(r.out, /jig config set run\.exec/);
});

test("doctor is satisfied when the host php meets the requirement", async (t) => {
  const { dir, bin } = project(t, ">=8.2 <8.5");
  const r = await doctor(dir, bin, runtimes({ php: "8.4.1" }));
  assert.match(r.out, /^ok {4}host php: php 8\.4\.1 meets >=8\.2 <8\.5 \(composer\.json require\.php\)$/m);
  assert.doesNotMatch(r.out, /warn {2}host php/);
});

test("doctor says it could not compare for a form it does not read, and for a runtime that does not answer", async (t) => {
  const odd = project(t, "8.1 - 8.5");
  const a = await doctor(odd.dir, odd.bin, runtimes({ php: "8.4.1" }));
  assert.match(a.out, /^warn {2}host php: could not compare: php 8\.4\.1 against 8\.1 - 8\.5 \(composer\.json require\.php\) is a form jig does not read$/m);
  assert.doesNotMatch(a.out, /ok {4}host php/);

  const silent = project(t, "^8.4");
  const b = await doctor(silent.dir, silent.bin, runtimes({ php: { code: 127 } }));
  assert.match(b.out, /^warn {2}host php: could not compare: php is not available on this machine \(composer\.json require\.php asks for \^8\.4\)$/m);
  assert.match(b.out, /compare the versions by hand/);

  const absent = project(t, "^8.4");
  fs.rmSync(path.join(absent.bin, process.platform === "win32" ? "php.exe" : "php"));
  const c = await doctor(absent.dir, absent.bin, runtimes({ php: "8.4.0" }));
  assert.match(c.out, /^warn {2}host php: could not compare: php is not available on this machine/m);
});

test("doctor says nothing of the host's runtimes when the project asks for none", async (t) => {
  const { dir, bin } = project(t);
  const calls: string[] = [];
  const r = await doctor(dir, bin, runtimes({ php: "8.2.12" }, calls));
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /host (php|node|python)/);
  assert.deepEqual(calls, [], "no runtime is asked");
});

test("doctor does not ask the host when the checks run elsewhere", async (t) => {
  const { dir, bin } = project(t, "^8.4");
  localConfig(dir, "run.exec: env");
  const calls: string[] = [];
  const r = await doctor(dir, bin, runtimes({ php: "8.2.12" }, calls));
  assert.doesNotMatch(r.out, /host php/);
  assert.deepEqual(calls, []);
});

test("doctor reads the node requirement of package.json and the python of .python-version", async (t) => {
  const { dir, bin } = project(t);
  writeFile(dir, "package.json", '{"name":"x","engines":{"node":">=20"}}\n');
  writeFile(dir, ".python-version", "3.12\n");
  const r = await doctor(dir, bin, runtimes({ node: "v18.19.0\n", python3: "Python 3.12.3\n" }));
  assert.match(r.out, /^warn {2}host node: node 18\.19\.0 on this machine does not meet >=20 \(package\.json engines\.node\)$/m);
  assert.match(r.out, /^ok {4}host python: python 3\.12\.3 meets 3\.12 \(\.python-version\)$/m);
});

test("the php the checks would run with is the one on run.path, and doctor says it meets the requirement", { skip: process.platform === "win32" ? "run.path names a POSIX directory" : false }, async (t) => {
  const { dir, bin } = project(t, "^8.4");
  const herd = onPath(path.join(dir, "herd-bin"), ["php"]);
  localConfig(dir, `run.path: ${herd}`);
  const asked: string[] = [];
  const r = await doctor(
    dir,
    bin,
    runtimes((cmd, pathFirst) => {
      asked.push(`${cmd} ${pathFirst.split(path.delimiter)[0]}`);
      return pathFirst.startsWith(herd) ? "8.4.1" : "8.2.12";
    }),
  );
  assert.match(r.out, /^ok {4}host php: php 8\.4\.1 meets \^8\.4 \(composer\.json require\.php\)$/m);
  assert.doesNotMatch(r.out, /warn {2}host php/);
  assert.deepEqual(asked, [`php ${herd}`], "the question went to the folder first on the PATH");
});

// --- the report `jig verify --explain` reads ------------------------------------------------------------------------

/** The context of a host runtime report: the project's root and a process runner of the test's own. */
function ctxOf(root: string, bin: string, exec: ExecFn): JigCtx {
  const env = { PATH: bin };
  return { root, exec, clock: systemClock({}), env, keys: KEY_LISTS, lib: undefined };
}

test("the host runtime report has a mismatch row where the host is older and an ok row where it meets the requirement", async (t) => {
  const { dir, bin } = project(t, "^8.4");
  const none: ExecFn = () => Promise.reject(new Error("unexpected call"));
  const older = await hostRuntimeReport(ctxOf(dir, bin, runtimes({ php: "8.2.12" })(none)), "");
  assert.deepEqual(older, [["mismatch", "php", "php 8.2.12 on this machine does not meet ^8.4 (composer.json require.php)"]]);
  const meets = await hostRuntimeReport(ctxOf(dir, bin, runtimes({ php: "8.4.0" })(none)), "");
  assert.deepEqual(meets, [["ok", "php", "php 8.4.0 meets ^8.4 (composer.json require.php)"]]);
});

test("the host runtime report asks the folder it is given first, so a better php there is the one that counts", async (t) => {
  const { dir, bin } = project(t, "^8.4");
  const herd = onPath(path.join(dir, "herd-bin"), ["php"]);
  const none: ExecFn = () => Promise.reject(new Error("unexpected call"));
  const exec = runtimes((_cmd, pathFirst) => (pathFirst.startsWith(herd) ? "8.4.1" : "8.2.12"))(none);
  assert.deepEqual(await hostRuntimeReport(ctxOf(dir, bin, exec), herd), [["ok", "php", "php 8.4.1 meets ^8.4 (composer.json require.php)"]]);
  assert.equal((await hostRuntimeReport(ctxOf(dir, bin, exec), ""))[0]?.[0], "mismatch");
});

// --- `jig verify --explain`, the report's second reader --------------------------------------------------------------

test("verify --explain on the host warns of a php older than composer.json asks, and is quiet when the host meets it", async (t) => {
  const { dir, bin } = project(t, "^8.4");
  const older = await jig(dir, ["verify", "--explain"], { env: { PATH: bin }, wrapExec: runtimes({ php: "8.2.12" }) });
  assert.match(older.out + older.err, /^verify: warning: host php: php 8\.2\.12 on this machine does not meet \^8\.4 \(composer\.json require\.php\)$/m);
  const meets = await jig(dir, ["verify", "--explain"], { env: { PATH: bin }, wrapExec: runtimes({ php: "8.4.0" }) });
  assert.match(meets.out + meets.err, /^verify: checks run in /m);
  assert.doesNotMatch(meets.out + meets.err, /verify: warning: host/);
});
