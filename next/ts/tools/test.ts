// The TypeScript suite, or one share of it, in the environment tests/run.sh gives a test: what `npm test` runs locally and
// the `ts` job of .github/workflows/ci.yml runs on Linux, macOS and Windows
// (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).
//
//   node tools/test.ts [--shard <i>/<n>] [--concurrency <n>] [--reporter <name>] [<file or glob>...]
//
// `--shard` is node's own `--test-shard`: the files, sorted, dealt out one by one, so every share runs every file that falls
// to it and no file runs twice. No file named runs `test/**/*.test.ts`. The exit status is the test runner's.
//
// The environment is the one tests/run.sh's enter_test_env gives a test, for the same reasons, so a share in CI and a run on
// a developer's machine see the same thing: HOME is a directory of the run's own (no person's ~/.gitconfig, no machine-wide
// Jig), git reads no system configuration (Git for Windows sets core.autocrlf there) and commits as one fixed identity, and
// what describes another run — CI, a verify's scope, a Jig process's exports, git location variables, the runtime's session
// id, the output overrides, anything that looks like a secret — is not inherited. A test that needs one sets it itself.

import { spawn } from "node:child_process";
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
  "JIG_VERIFY_MAPPED",
  "JIG_VERIFY_MAPPED_ALL",
  "JIG_VERIFY_BASE",
  "JIG_VERIFY_FULL_RUN",
  "JIG_VERIFY_EXPLAIN",
  "JIG_VERIFY_COVERED",
  "JIG_VERIFY_CHECKS",
  "JIG_VERIFY_BUSY_HELD",
  "JIG_VERIFY_ENV_HELD",
  "CLAUDE_CODE_SESSION_ID",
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

/** A name that looks like a secret (tests/run.sh's pattern): a stub that logs `env`, or a failure log, would carry it. */
export function looksSecret(name: string): boolean {
  return /token|secret|password|passwd|credential|api_key|access_key/i.test(name) || /_key$/i.test(name) || /_pat$/i.test(name);
}

/** The environment of the run: `base` without what no test inherits, with HOME and git's settings of the run's own. */
export function testEnv(base: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    // Windows names are case-insensitive: compare upper-cased.
    if (DROPPED.includes(name.toUpperCase()) || looksSecret(name)) continue;
    env[name] = value;
  }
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
  readonly files: readonly string[];
}

/** The command line, read; throws with the reason on a word it does not know. */
export function parseArgs(argv: readonly string[]): TestArgs {
  let shard: string | undefined;
  let concurrency: string | undefined;
  let reporter = "spec";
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
    } else if (a.startsWith("-")) {
      throw new Error(`unknown option: ${a}`);
    } else {
      files.push(a);
    }
  }
  return { ...(shard === undefined ? {} : { shard }), ...(concurrency === undefined ? {} : { concurrency }), reporter, files: files.length === 0 ? ["test/**/*.test.ts"] : files };
}

/** node's own arguments for the run. */
export function nodeArgs(a: TestArgs): string[] {
  return [
    "--test",
    ...(a.shard === undefined ? [] : [`--test-shard=${a.shard}`]),
    ...(a.concurrency === undefined ? [] : [`--test-concurrency=${a.concurrency}`]),
    `--test-reporter=${a.reporter}`,
    ...a.files,
  ];
}

async function main(): Promise<number> {
  let args: TestArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`tools/test.ts: ${(e as Error).message}\n`);
    return 2;
  }
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-ts-home-")));
  try {
    return await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, nodeArgs(args), { cwd: root, env: testEnv(process.env, home), stdio: "inherit" });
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
