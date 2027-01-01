// The helpers of the new kind of test (convention-test-layers, layers 1 and 2): a function of the core run on data or on a
// repository built once, with no trip through the command dispatcher. Nothing here reaches src/cli/, so a test file that
// imports only this module and src/core/ is not a violator of tools/test-layers.ts; task-helpers.ts, fixture-helpers.ts and
// config-helpers.ts do reach src/cli/run.ts (they run the whole CLI), which is why what a test of the new kind needs of them
// lives here and they re-export it: the files that import it from there go on working unchanged.
//
// What is here:
//   - the record of stray forge calls: a `gh` or `glab` call no fake has an answer for fails the test file;
//   - the fake forge, the git environment of a test, the process runner that is real git with the fake forge (`execWith`);
//   - `git`, `writeFile`, `readFile`, `commitAll`: the small helpers every fixture needs;
//   - `prototype`, `copyProject`: a project built once per test process and copied for each test;
//   - `coreCtx`: a context of the core that behaves as one run of the CLI does (its executor is wrapped in `runExec`, as
//     `run()` wraps it), with the forge faked and the clock pinned, and a record of the git processes it started;
//   - `repoOnce`: `prototype` and `copyProject` in one, for a file that builds its repository once;
//   - `copyFramework`, `writeBundlePlaceholder`, `releaseSource`: a framework source a copy-mode install reads, as a release.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec as realExec, runExec } from "../src/core/exec.ts";
import type { ExecCmd, ExecFn, ExecResult } from "../src/core/exec.ts";
import { NO_GIT_MAINTENANCE, cleanEnv, proc, repoRoot, tmpDir } from "./helpers.ts";

/** A test's `t`: what the helpers need of it. */
export type TestCtx = { after(fn: () => void): void };

// --- the fake forge and the process runner --------------------------------------------------------------------------

/** One answer of the fake forge: what the program prints and how it exits. */
export interface ForgeAnswer {
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

/**
 * The calls this file's tests made that no fake forge had an answer for (`execWith` here, `Stub` of forge-stub.ts,
 * `PromoForge` of promote-kit.ts), as `<cmd> <argv joined by spaces>`. Refusing one is not enough: the core turns a forge that
 * fails into an answer (core/forge/net.ts), which a caller may only warn about. So they are kept here, and one left at the end
 * fails the test file (test/forge-strays.test.ts). A call the core is meant to make gets a rule or a case of its own; a test of
 * a forge that fails says so by an answer that fails.
 */
const strays: string[] = [];
after(() => assert.deepEqual(strays, [], `${process.argv[1] ?? "a test"}: a fake forge was asked for what it has no answer for:\n${strays.join("\n")}`));

/** Keep a call nobody answers. */
export function keepStray(cmd: "gh" | "glab", args: readonly string[]): void {
  strays.push(`${cmd} ${args.join(" ")}`);
}

/** The stray calls so far; taking them forgets them. Only for a test of the fakes themselves, which asserts them. */
export const takeStrays = (): string[] => strays.splice(0);

/**
 * A fake `gh` / `glab`: each call is matched by the first rule whose `match` the argv (joined by spaces) contains, and
 * answered by it; a call no rule matches is rejected and kept as a stray, so a scenario names every forge call it expects.
 */
export interface ForgeRule {
  readonly cmd?: "gh" | "glab";
  readonly match: string | RegExp;
  readonly answer: ForgeAnswer | ((args: readonly string[]) => ForgeAnswer);
}

export interface Forge {
  readonly rules: ForgeRule[];
  /** Every forge call, as `<cmd> <argv joined by spaces>`. */
  readonly calls: string[];
}

export function forge(rules: ForgeRule[] = []): Forge {
  return { rules, calls: [] };
}

const result = (a: ForgeAnswer): ExecResult => ({ code: a.code ?? 0, stdout: Buffer.from(a.stdout ?? ""), stderr: Buffer.from(a.stderr ?? "") });

/** The git identity and isolation every git call of a test gets, whatever the machine's own configuration says. */
export function gitEnv(home: string): Record<string, string> {
  return {
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig-test"),
    GIT_AUTHOR_NAME: "jig-tests",
    GIT_AUTHOR_EMAIL: "tests@jig.invalid",
    GIT_COMMITTER_NAME: "jig-tests",
    GIT_COMMITTER_EMAIL: "tests@jig.invalid",
    TZ: "UTC",
    ...NO_GIT_MAINTENANCE,
  };
}

/** The real process runner for git, the fake forge for `gh` and `glab`, and a refusal of anything else. */
export function execWith(home: string, f: Forge | undefined): ExecFn {
  return (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "gh" || cmd === "glab") {
      const line = args.join(" ");
      f?.calls.push(`${cmd} ${line}`);
      const rule = f?.rules.find((r) => (r.cmd ?? "gh") === cmd && (typeof r.match === "string" ? line.includes(r.match) : r.match.test(line)));
      if (rule === undefined) {
        keepStray(cmd, args);
        return Promise.reject(new Error(`fake forge: unexpected ${cmd} call: ${line}`));
      }
      return Promise.resolve(result(typeof rule.answer === "function" ? rule.answer(args) : rule.answer));
    }
    if (cmd !== "git") return Promise.reject(new Error(`task tests: unexpected ${cmd} call: ${args.join(" ")}`));
    return realExec(cmd, args, { ...opts, env: { ...gitEnv(home), ...(opts.env ?? {}) } });
  };
}

/** The `JIG_NOW` every in-process run is pinned to (seconds since the epoch). */
export const PINNED_NOW = "1795788180";

// --- small readers and writers --------------------------------------------------------------------------------------

export function git(dir: string, ...args: string[]): string {
  const r = proc("git", args, { cwd: dir, env: cleanEnv(gitEnv(dir)) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

export function writeFile(dir: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** A process id that is gone: a process that ran and ended. */
export const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid;

export const readFile = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");

export const commitAll = (dir: string, message: string): void => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

// --- projects built once per process --------------------------------------------------------------------------------

const cleanups: Array<() => void> = [];
process.on("exit", () => {
  for (const f of cleanups) f();
});

const prototypes = new Map<string, unknown>();

/**
 * A project `build` made once per test process (and removed when the process ends), for the tests that copy it with
 * `copyProject`. `build` may be async; the answer is then a promise, which every caller shares.
 */
export function prototype<T extends string | Promise<string>>(key: string, build: (t: TestCtx) => T): T {
  if (!prototypes.has(key)) prototypes.set(key, build({ after: (fn) => void cleanups.push(fn) }));
  return prototypes.get(key) as T;
}

/**
 * `src`'s tree into the existing directory `dest`: directories made, files copied with their modes, symbolic links made
 * again with the same target, a relative one kept relative (`fs.cpSync` made it absolute, into the prototype). A prototype's
 * `.git` holds still while it is copied only because git's detached maintenance is off in the tests (NO_GIT_MAINTENANCE).
 */
function copyTree(src: string, dest: string): void {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else if (e.isDirectory()) {
      fs.mkdirSync(to);
      copyTree(from, to);
      fs.chmodSync(to, fs.statSync(from).mode);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

/**
 * A copy of the project `src` (its repository included) that goes with the test, so one built fixture serves many tests.
 * A bare `origin.git` inside the project is the copy's own origin: the remote is pointed at it.
 */
export function copyProject(t: TestCtx, src: string): string {
  const dir = tmpDir(t);
  copyTree(src, dir);
  if (fs.existsSync(path.join(dir, "origin.git"))) git(dir, "remote", "set-url", "origin", path.join(dir, "origin.git"));
  return dir;
}

/**
 * A repository (or project) `build` makes once per test process, and a function that hands each test a copy of it that goes
 * with the test: the layer-2 shape, one build per file and a copy per test. Name the key after what is built; a file that
 * builds two shapes gives them two keys.
 *
 *     const repo = repoOnce("two-specs", (t) => { const dir = tmpDir(t); …; return dir; });
 *     test("…", async (t) => { const ctx = coreCtx(repo(t)); … });
 */
export function repoOnce(key: string, build: (t: TestCtx) => string): (t: TestCtx) => string {
  return (t) => copyProject(t, prototype(key, build));
}

// --- a context of the core ------------------------------------------------------------------------------------------

export interface CoreCtxOpts {
  /** The fake forge's rules; a forge call outside them fails the test file. Nothing is allowed by default. */
  readonly forge?: Forge;
  /** HOME of the git calls and of the context's environment; the root by default. */
  readonly home?: string;
  /** Variables added to the context's environment (HOME and JIG_NOW are set first). */
  readonly env?: Record<string, string>;
  /**
   * Wraps the executor under the record of `gitCalls` and under `runExec`: a test answers a git call itself (a refused fetch, a
   * git that speaks German) or looks at it, and passes the rest on. `gitCalls` still lists every git call the core asked, the
   * ones the wrapper answered included. Without it the executor is real git and the fake forge, as before.
   */
  readonly wrapExec?: (inner: ExecFn) => ExecFn;
}

/** A `JigCtx` for the core, and the git processes it started. */
export interface CoreCtx extends JigCtx {
  /**
   * Every git process the context's executor really started, as the argv joined by spaces; an answer remembered is not one.
   * Under `wrapExec` a call the wrapper answered itself is listed too: it is a call the core asked.
   */
  readonly gitCalls: string[];
  /** The fake forge; its `calls` hold what the core asked it. */
  readonly forge: Forge;
}

/**
 * A core context over the project at `root` that behaves as one run of the CLI does: its executor is `runExec` over real git
 * and the fake forge, the way `run()` wraps it, so a read git answered stays the answer until a write moves the generation
 * (core/os/generation.ts), the clock is pinned to PINNED_NOW and the environment has HOME and JIG_NOW. One context stands for
 * one run, one command; a test that wants a second run makes a second context, which remembers nothing of the first.
 * `gitCalls` records below that memory, so a test can state how many processes a function of the core costs.
 */
export function coreCtx(root: string, opts: CoreCtxOpts = {}): CoreCtx {
  const home = opts.home ?? root;
  const f = opts.forge ?? forge();
  const gitCalls: string[] = [];
  const base = opts.wrapExec === undefined ? execWith(home, f) : opts.wrapExec(execWith(home, f));
  const recording: ExecFn = (cmd, args, o) => {
    if (cmd === "git") gitCalls.push(args.join(" "));
    return base(cmd, args, o);
  };
  return {
    root,
    exec: runExec(recording),
    clock: fixedClock(Number(PINNED_NOW)),
    env: { HOME: home, JIG_NOW: PINNED_NOW, ...opts.env },
    keys: KEY_LISTS,
    lib: path.join(repoRoot, "scripts", "lib"),
    gitCalls,
    forge: f,
  };
}

// --- a framework source a copy-mode install reads -------------------------------------------------------------------

/** The directories of this checkout a copy-mode install reads. */
export const FRAMEWORK_DIRS = ["scripts", "skills", "templates", "profiles", "adapters"] as const;

/** What a release carries and a copy-mode install needs, `scripts/jig.mjs`: a placeholder stands in for the built bundle. */
export function writeBundlePlaceholder(dir: string): void {
  fs.writeFileSync(path.join(dir, "scripts", "jig.mjs"), "// bundle placeholder\n");
}

/** Copy `dirs` (the framework's, by default) of this checkout into `dir`. */
export function copyFramework(dir: string, dirs: readonly string[] = FRAMEWORK_DIRS): void {
  for (const d of dirs) fs.cpSync(path.join(repoRoot, d), path.join(dir, d), { recursive: true });
}

/** `fixture_release_source <dir>`: the framework tree `dir` is a git repository of its own with one commit, tagged `v<the version it declares>`. */
export function releaseSource(dir: string): void {
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  const lines = fs.readFileSync(path.join(dir, "scripts", "lib", "version.sh"), "utf8").split("\n");
  const version = lines.map((l) => /^JIG_VERSION="([^"]*)"/.exec(l)?.[1]).find((v) => v !== undefined);
  if (version === undefined) throw new Error("the framework tree declares no version");
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", `release ${version}`);
  git(dir, "tag", "-a", `v${version}`, "-m", `v${version}`);
}
