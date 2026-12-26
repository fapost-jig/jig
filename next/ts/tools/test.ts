// The TypeScript suite, or one share of it, in the environment tests/run.sh gives a test: what `npm test` runs locally and
// the `ts` job of .github/workflows/ci.yml runs on Linux, macOS and Windows
// (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).
//
//   node tools/test.ts [--shard <i>/<n>] [--concurrency <n>] [--reporter <name>] [--durations <file>] [<file or glob>...]
//
// `--shard <i>/<n>` runs one share of the files: every file falls to exactly one share, so the shares together run each
// file once. With the table test/durations.tsv (`<seconds>\t<file>`, what `--durations` writes) the files are dealt by
// time, the longest first to the share with the least so far, a file the table does not know costing the table's mean, so
// the shares end together; without it node's own `--test-shard` deals them one by one. `--durations <file>` writes how
// long each file took (tools/durations.ts). `--concurrency <n>` is how many files run at once; without it JIG_TEST_JOBS is, and
// without that a quarter of the cores on a person's machine and node's own number in CI (`concurrencyFor`). No file named
// runs `test/**/*.test.ts`. The exit status is the test runner's. A test file that hangs is stopped
// (tools/stuck.ts).
//
// The environment is the one tests/run.sh's enter_test_env gives a test, for the same reasons, so a share in CI and a run on
// a developer's machine see the same thing, but for Apple's git shim, which a run on a Mac outside CI goes round
// (`realGitDir`): HOME is a directory of the run's own (no person's ~/.gitconfig, no machine-wide Jig), git reads no system configuration (Git for Windows sets core.autocrlf there) and commits as one fixed identity, and
// what describes another run — CI, a verify's scope, a Jig process's exports, git location variables, the runtime's session
// id, the output overrides, anything that looks like a secret — is not inherited. A test that needs one sets it itself.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The variables no test inherits by name (tests/run.sh, enter_test_env). */
export const DROPPED: readonly string[] = [
  "CI",
  "JIG_VERIFY_SCOPE",
  "JIG_VERIFY_FILES",
  // tests/run.sh hands a test the list a narrowed verify named under this name; the files reach this runner as arguments.
  "JIG_TEST_CHANGED_FILES",
  "JIG_VERIFY_MAPPED",
  "JIG_VERIFY_MAPPED_ALL",
  "JIG_VERIFY_BASE",
  "JIG_VERIFY_FULL_RUN",
  "JIG_VERIFY_EXPLAIN",
  "JIG_VERIFY_COVERED",
  "JIG_VERIFY_CHECKS",
  "JIG_VERIFY_BUSY_HELD",
  "JIG_VERIFY_ENV_HELD",
  // Where a running `jig verify` counts its tests: this runner's to write to, no test's (COUNTS_FILE below).
  "JIG_VERIFY_COUNTS",
  "JIG_TEST_COUNTS",
  "JIG_TEST_COUNTS_REPORTER",
  "CLAUDE_CODE_SESSION_ID",
  // A test that reads transcripts reads its own fixtures, never the machine's.
  "CLAUDE_CONFIG_DIR",
  "JIG_TERMINAL",
  "NO_COLOR",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "JIG_PROJECT",
  "JIG_SELF",
  "JIG_LIB",
  "JIG_RUN_EXEC",
  "JIG_VERIFY_RUN_TOKEN",
  "JIG_TASK_ID",
  "JIG_TASK_DIR",
  "JIG_GATE",
  "JIG_BASE",
];

/** The variable tools/counts.ts is told its file by. It is no test's: a run started by a test drops it with the others. */
export const COUNTS_FILE = "JIG_TEST_COUNTS_REPORTER";

/** A name that looks like a secret (tests/run.sh's pattern): a stub that logs `env`, or a failure log, would carry it. */
export function looksSecret(name: string): boolean {
  return /token|secret|password|passwd|credential|api_key|access_key/i.test(name) || /_key$/i.test(name) || /_pat$/i.test(name);
}

/** What `realGitDir` asks of the machine. */
export interface GitAsk {
  readonly platform: NodeJS.Platform;
  /** Whether `p` is a file that can be run. */
  readonly isFile: (p: string) => boolean;
  /** What the command printed, undefined when it could not be run or failed. */
  readonly run: (cmd: string, args: readonly string[]) => string | undefined;
}

export const systemGit: GitAsk = {
  platform: process.platform,
  isFile: (p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  },
  run: (cmd, args) => {
    const r = spawnSync(cmd, [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return r.status === 0 ? r.stdout : undefined;
  },
};

/**
 * On a Mac whose PATH finds Apple's /usr/bin/git: the directory of the git behind it, to go first on the tests' PATH; else
 * undefined. /usr/bin/git is a shim that looks the real git up through xcrun at every start, which costs more than the start
 * itself. The directory is git's own exec path: it holds git's programs and nothing else, where the `bin` beside it
 * would put Apple's python3, make and clang before the person's, and a link to git in a directory of the run's own would lose
 * git its other programs (it looks for them from the path it was started by). CI keeps the PATH it has.
 */
export function realGitDir(env: NodeJS.ProcessEnv, ask: GitAsk): string | undefined {
  if (ask.platform !== "darwin" || (env.CI ?? "") !== "") return undefined;
  const found = (env.PATH ?? "").split(":").find((d) => d !== "" && ask.isFile(`${d}/git`));
  if (found !== "/usr/bin") return undefined;
  const real = ask.run("/usr/bin/xcrun", ["-f", "git"])?.trim() ?? "";
  if (!real.startsWith("/") || !ask.isFile(real)) return undefined;
  const dir = ask.run(real, ["--exec-path"])?.trim() ?? "";
  return dir.startsWith("/") && ask.isFile(`${dir}/git`) ? dir : undefined;
}

/**
 * How many test files run at once: `--concurrency`, else JIG_TEST_JOBS, else in CI node's own number (no value), else a
 * quarter of the cores, one at least. A file keeps more than one core busy through the git and Jig processes it starts, so a
 * quarter leaves the person about half of the machine. tests/run.sh has the same rule for its own tests, and hands the number it
 * came to on as JIG_TEST_JOBS.
 */
export function concurrencyFor(explicit: string | undefined, env: NodeJS.ProcessEnv, cores: number): { value?: string; byDefault: boolean } {
  if (explicit !== undefined) return { value: explicit, byDefault: false };
  const jobs = env.JIG_TEST_JOBS ?? "";
  if (jobs !== "") {
    if (!/^[1-9][0-9]*$/.test(jobs)) throw new Error(`JIG_TEST_JOBS must be a positive integer: ${jobs}`);
    return { value: jobs, byDefault: false };
  }
  if ((env.CI ?? "") !== "") return { byDefault: false };
  return { value: String(Math.max(1, Math.floor(cores / 4))), byDefault: true };
}

/**
 * The environment of the run: `base` without what no test inherits, with HOME and git's settings of the run's own, and
 * `gitDir` (`realGitDir`) first on PATH.
 */
export function testEnv(base: NodeJS.ProcessEnv, home: string, gitDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    // Windows names are case-insensitive: compare upper-cased.
    if (DROPPED.includes(name.toUpperCase()) || looksSecret(name)) continue;
    env[name] = value;
  }
  if (gitDir !== undefined) env.PATH = `${gitDir}:${env.PATH ?? ""}`;
  env.HOME = home;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_AUTHOR_NAME = "jig";
  env.GIT_AUTHOR_EMAIL = "jig@test";
  env.GIT_COMMITTER_NAME = "jig";
  env.GIT_COMMITTER_EMAIL = "jig@test";
  return env;
}

export interface TestArgs {
  readonly shard?: string;
  readonly concurrency?: string;
  readonly reporter: string;
  readonly durations?: string;
  readonly files: readonly string[];
}

/** The suite when no file is named. */
export const SUITE = "test/**/*.test.ts";

/** The command line, read; throws with the reason on a word it does not know. */
export function parseArgs(argv: readonly string[]): TestArgs {
  let shard: string | undefined;
  let concurrency: string | undefined;
  let reporter = "spec";
  let durations: string | undefined;
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined || v === "") throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--shard") {
      shard = value();
      const m = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(shard);
      if (m === null || Number(m[1]) > Number(m[2])) throw new Error(`--shard must be <i>/<n> with 1 <= i <= n: ${shard}`);
    } else if (a === "--concurrency") {
      concurrency = value();
      if (!/^[1-9][0-9]*$/.test(concurrency)) throw new Error(`--concurrency must be a positive integer: ${concurrency}`);
    } else if (a === "--reporter") {
      reporter = value();
    } else if (a === "--durations") {
      durations = value();
    } else if (a.startsWith("-")) {
      throw new Error(`unknown option: ${a}`);
    } else {
      files.push(a);
    }
  }
  return {
    ...(shard === undefined ? {} : { shard }),
    ...(concurrency === undefined ? {} : { concurrency }),
    reporter,
    ...(durations === undefined ? {} : { durations }),
    files: files.length === 0 ? [SUITE] : files,
  };
}

/** The table's `<seconds>\t<file>` lines; anything else is passed over. */
export function readTable(text: string): Map<string, number> {
  const t = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^([0-9]+(?:\.[0-9]+)?)\t(\S.*?)\r?$/.exec(line);
    if (m !== null) t.set(m[2] as string, Number(m[1]));
  }
  return t;
}

/**
 * Share `i` of `n` of `files`, dealt by time: the longest first, each to the share with the least time so far (the lowest
 * number on a tie), a file the table does not know costing its mean (1 s with an empty table). The same files and table
 * give every share the same deal, so each file is in exactly one share.
 */
export function shareOf(files: readonly string[], table: ReadonlyMap<string, number>, i: number, n: number): string[] {
  const known = [...table.values()];
  const mean = known.length === 0 ? 1 : known.reduce((a, b) => a + b, 0) / known.length;
  const cost = (f: string): number => table.get(f) ?? mean;
  const order = [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0));
  const load = new Array<number>(n).fill(0);
  const out: string[] = [];
  for (const f of order) {
    let k = 0;
    for (let j = 1; j < n; j++) if ((load[j] as number) < (load[k] as number)) k = j;
    load[k] = (load[k] as number) + cost(f);
    if (k === i - 1) out.push(f);
  }
  return out.sort();
}

/**
 * node's own arguments for the run; `share`, when given, is the files of this share in place of `--test-shard`. With `counted` each
 * test is counted for the `jig verify` that started the run (tools/counts.ts, which prints nothing).
 */
export function nodeArgs(a: TestArgs, share?: readonly string[], counted = false): string[] {
  const more: Array<readonly [reporter: string, destination: string]> = [];
  if (a.durations !== undefined) more.push(["./tools/durations.ts", a.durations]);
  if (counted) more.push(["./tools/counts.ts", "stdout"]);
  const reporters =
    more.length === 0
      ? [`--test-reporter=${a.reporter}`]
      : [[a.reporter, "stdout"] as const, ...more].flatMap(([r, to]) => [`--test-reporter=${r}`, `--test-reporter-destination=${to}`]);
  return [
    // By its full address: Jig starts its background programs with its own node options, in another directory.
    `--import=${new URL("./stuck.ts", import.meta.url).href}`,
    "--test",
    ...(a.shard === undefined || share !== undefined ? [] : [`--test-shard=${a.shard}`]),
    ...(a.concurrency === undefined ? [] : [`--test-concurrency=${a.concurrency}`]),
    ...reporters,
    ...(share ?? a.files),
  ];
}

/** The files of this run's share when the suite is dealt by the table, else undefined (node deals them, or no share). */
function tableShare(a: TestArgs): string[] | undefined {
  if (a.shard === undefined || a.files.length !== 1 || a.files[0] !== SUITE) return undefined;
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, "test", "durations.tsv"), "utf8");
  } catch {
    return undefined;
  }
  const [i, n] = a.shard.split("/").map(Number) as [number, number];
  const files = fs.globSync(SUITE, { cwd: root }).map((f) => f.replaceAll("\\", "/"));
  return shareOf(files, readTable(text), i, n);
}

/**
 * The file the `jig verify` that started this run counts its tests in, with the number of this run's test files told to it; undefined
 * when nobody counts. A file that is not there, or cannot be written, is nobody's count, and never the run's concern.
 */
export function beginCount(env: NodeJS.ProcessEnv, files: readonly string[]): string | undefined {
  const file = env.JIG_TEST_COUNTS ?? "";
  if (file === "" || !fs.existsSync(file)) return undefined;
  try {
    fs.appendFileSync(file, `files ${fs.globSync([...files], { cwd: root }).length}\n`);
    return file;
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  let args: TestArgs;
  try {
    const given = parseArgs(process.argv.slice(2));
    const { value, byDefault } = concurrencyFor(given.concurrency, process.env, os.availableParallelism());
    args = value === undefined ? given : { ...given, concurrency: value };
    if (byDefault) process.stdout.write(`tools/test.ts: ${value ?? ""} test file(s) at a time, a quarter of the cores; JIG_TEST_JOBS=<n> sets another number\n`);
  } catch (e) {
    process.stderr.write(`tools/test.ts: ${(e as Error).message}\n`);
    return 2;
  }
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-ts-home-")));
  try {
    return await new Promise<number>((resolve) => {
      const share = tableShare(args);
      if (share !== undefined) process.stdout.write(`tools/test.ts: share ${args.shard ?? ""}: ${share.length} file(s), dealt by test/durations.tsv\n`);
      if (share !== undefined && share.length === 0) {
        resolve(0);
        return;
      }
      const counts = beginCount(process.env, share ?? args.files);
      const env = testEnv(process.env, home, realGitDir(process.env, systemGit));
      if (counts !== undefined) env[COUNTS_FILE] = counts;
      const child = spawn(process.execPath, nodeArgs(args, share, counts !== undefined), { cwd: root, env, stdio: "inherit" });
      child.on("error", (e) => {
        process.stderr.write(`tools/test.ts: ${e.message}\n`);
        resolve(2);
      });
      child.on("close", (code, signal) => resolve(code ?? (signal === null ? 1 : 128 + (os.constants.signals[signal] ?? 0))));
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
