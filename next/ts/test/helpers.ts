// Shared by the tests. The tests may start processes themselves (bash, git, node): the rule that only
// core/exec.ts imports node:child_process holds for src/, not for the checks of it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// A file run by hand is stopped too when it hangs; tools/test.ts loads the same module itself.
import "../tools/stuck.ts";
import { systemClock } from "../src/core/clock.ts";
import type { Ctx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { sleepMs } from "../src/core/os/files.ts";

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = path.resolve(packageRoot, "..", "..");

/**
 * What a child process left behind. `code` is its exit status, or 128 when a signal killed it; `signal` then names the
 * signal (null when the child exited by itself), and `proc` adds a line saying so to `stderr`.
 */
export interface Proc {
  code: number;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * No automatic maintenance after a git command. Git 2.47 and later run `git maintenance run --auto --detach` after a
 * commit, and the detached child takes and drops `.git/objects/maintenance.lock` after git has returned; a fixture copied
 * at that moment (`fs.cpSync` of a project built once) lists the lock and fails to read it (ENOENT on Linux and macOS CI).
 */
export const NO_GIT_MAINTENANCE: Readonly<Record<string, string>> = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
};

/** NO_GIT_MAINTENANCE with one more configuration entry, for a git call that needs a setting of its own. */
export function gitConfigEnv(key: string, value: string): Record<string, string> {
  return { ...NO_GIT_MAINTENANCE, GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_2: key, GIT_CONFIG_VALUE_2: value };
}

/** A clean environment for child processes: no inherited JIG_*, a fixed time zone, git identity and locale. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "SystemRoot", "TMPDIR", "TEMP", "TMP"]) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  return {
    ...env,
    TZ: "UTC",
    LC_ALL: "C.UTF-8",
    GIT_AUTHOR_NAME: "jig-tests",
    GIT_AUTHOR_EMAIL: "tests@jig.invalid",
    GIT_COMMITTER_NAME: "jig-tests",
    GIT_COMMITTER_EMAIL: "tests@jig.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    ...NO_GIT_MAINTENANCE,
    ...extra,
  };
}

/**
 * Runs a command to the end. A child killed by a signal has no exit status; it reads as code 128 and used to leave no
 * trace of the signal, so a failed assertion printed a bare 128 with empty output. Now `stderr` ends with a line such as
 * `[node killed by SIGKILL]`, and every assertion that prints the run's output names the signal.
 */
export function proc(cmd: string, args: readonly string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}): Proc {
  const r = spawnSync(cmd, [...args], {
    cwd: opts.cwd,
    env: opts.env ?? cleanEnv(),
    input: opts.input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  let stderr = r.stderr;
  if (r.signal) {
    if (stderr !== "" && !stderr.endsWith("\n")) stderr += "\n";
    stderr += `[${path.basename(cmd)} killed by ${r.signal}]\n`;
  }
  return { code: r.status ?? 128, signal: r.signal, stdout: r.stdout, stderr };
}

/**
 * A path bash printed, in the form Node gives: on Windows Git Bash prints `/c/Users/...`, which
 * `cygpath -w` turns into `C:\\Users\\...`; elsewhere it is returned as it is.
 */
export function nativePath(p: string): string {
  if (process.platform !== "win32") return p;
  const r = proc("cygpath", ["-w", p]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.replace(/\r?\n$/, "");
}

/** A path as the port prints it: Node's own form, with `/` for Windows' `\\` (`C:/Users/...`). */
export function portPath(p: string): string {
  return process.platform === "win32" ? p.replaceAll("\\", "/") : p;
}

/**
 * Make the framework tree `dir` declare `version`: scripts/VERSION, and the JIG_VERSION line of
 * scripts/lib/version.sh that repeats it for bash and for Jig 0.51.2.
 */
export function setDeclaredVersion(dir: string, version: string): void {
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), `${version}\n`);
  const sh = path.join(dir, "scripts", "lib", "version.sh");
  fs.writeFileSync(sh, fs.readFileSync(sh, "utf8").replace(/^JIG_VERSION=.*$/m, `JIG_VERSION="${version}"`));
}

/** The waits between the attempts of `removeTree`, about 5 s in all. */
const REMOVE_WAITS = [50, 100, 200, 400, 800, 1600, 2000];
/** What Windows answers while a program's file is running or has just exited. */
const HELD = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/**
 * Removes a directory with all in it. On Windows an error of `HELD` is retried after a growing wait; any other error,
 * and every error elsewhere, is thrown at once. The last error is thrown when the attempts are used up.
 *
 * Do not replace the loop with `maxRetries` and `retryDelay` of `fs.rmSync`: on Node 24.15 its `rmSync` does not retry
 * EPERM, and it waits about 0 ms between the attempts it does make.
 */
export function removeTree(dir: string, opts: { rm?: (dir: string) => void; platform?: NodeJS.Platform; sleep?: (ms: number) => void } = {}): void {
  const rm = opts.rm ?? ((d: string) => fs.rmSync(d, { recursive: true, force: true }));
  const platform = opts.platform ?? process.platform;
  const sleep = opts.sleep ?? sleepMs;
  for (let attempt = 0; ; attempt++) {
    try {
      rm(dir);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const wait = REMOVE_WAITS[attempt];
      if (platform !== "win32" || code === undefined || !HELD.has(code) || wait === undefined) throw e;
      sleep(wait);
    }
  }
}

/** A temporary directory removed with the test; its real path (macOS /var is a link). */
export function tmpDir(t: { after(fn: () => void): void }, prefix = "jig-ts-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => removeTree(dir));
  return dir;
}

/** A git repository with one commit, and `.ai/config.yaml` so that Jig takes it for its own. */
export function makeProject(dir: string, config = "git.base_branch: main\n"): string {
  const env = cleanEnv({ HOME: dir });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir, env });
  fs.mkdirSync(path.join(dir, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), config);
  return dir;
}

export function ctxFor(root: string, env: Record<string, string> = {}): Ctx {
  return { root, exec, clock: systemClock(env), env };
}

/**
 * The rollback baseline of the rewrite (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language):
 * the bash the storage readers and writers are checked against is `scripts/lib` at this tag, not the checkout, which is an
 * epic branch that keeps changing bash.
 */
const BASELINE_TAG = "v0.51.2";

let baselineDir: string | undefined;

/**
 * `scripts/` as at the baseline tag, whole (the dispatcher, its hooks and `lib/`), plus the clock seam, put once per process
 * into a temporary directory that goes with the process. Files come from `git cat-file`, the committed bytes whatever
 * autocrlf says. The seam is `lib/clock.sh`, the clock section of the last bash common.sh (test/fixtures/clock.sh), and
 * `clock-env.sh`, which lays it over a whole bash process (see baselineJig).
 */
function baselineTree(): string {
  if (baselineDir !== undefined) return baselineDir;
  const git = (...args: string[]): Buffer => {
    const r = spawnSync("git", ["-C", repoRoot, ...args], { maxBuffer: 64 * 1024 * 1024 });
    if (r.error || r.status !== 0) {
      throw new Error(
        `the bash oracle needs the rollback baseline tag ${BASELINE_TAG}: run \`git fetch origin tag ${BASELINE_TAG}\` (git ${args.join(" ")}: ${r.error?.message ?? r.stderr.toString().trim()})`,
      );
    }
    return r.stdout;
  };
  const files = git("ls-tree", "-r", "--name-only", BASELINE_TAG, "scripts/").toString("utf8").split("\n").filter((f) => f !== "");
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-oracle-baseline-")));
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of files) {
    const to = path.join(dir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, git("cat-file", "blob", `${BASELINE_TAG}:${f}`), { mode: 0o755 });
  }
  fs.copyFileSync(path.join(packageRoot, "test", "fixtures", "clock.sh"), path.join(dir, "scripts", "lib", "clock.sh"));
  fs.writeFileSync(path.join(dir, "clock-env.sh"), CLOCK_ENV);
  baselineDir = dir;
  return dir;
}

/** `scripts/lib` of the baseline tree plus `clock.sh`. */
export function baselineLib(): string {
  return path.join(baselineTree(), "scripts", "lib");
}

// The baseline reads the clock through `date` and knows nothing of JIG_NOW; the last bash clock section (clock.sh) is the
// clock seam, and the `date` function lays it over the baseline: with JIG_NOW set, a `date` that reads "now" answers the
// pinned instant. Pinning is blanket: it also pins the few reads the baseline makes for waits and mtimes, which these
// tests do not call. The pinned form of jig_now_date runs `date -d @N` / `date -r N`, which carry -d / -r and so go to the
// real `date` (no recursion).
const DATE_OVER_CLOCK = `date() {
  local a
  if [ -n "\${JIG_NOW:-}" ]; then
    for a in "$@"; do
      case "$a" in
        -d* | -r* | -j | -f*) command date "$@"; return ;;
      esac
    done
    jig_now_date "$@"
    return
  fi
  command date "$@"
}
`;

const FRAMEWORK = `
set -eu
export JIG_LIB
. "$JIG_LIB/version.sh"
. "$JIG_LIB/common.sh"
. "$JIG_LIB/config.sh"
. "$JIG_LIB/clock.sh"
${DATE_OVER_CLOCK}`;

// What BASH_ENV sources for baselineJig: the same overlay, on a whole bash process. The clock functions need jig_die and
// jig_utc_from_epoch of common.sh, which the dispatcher sources later; they are looked up when called. Its pinned
// jig_now_date asks the one form of `date` this system knows (BSD -r, GNU -d @), never trying the other first: under
// macOS's bash 3.2 a failing `date -d` inside 0.51.2's command substitutions ended them before the `||` fallback ran.
const CLOCK_ENV = `. "$JIG_LIB/clock.sh"
${DATE_OVER_CLOCK}
if command date -r 0 +%s >/dev/null 2>&1; then _JIG_TEST_DATE_BSD=1; else _JIG_TEST_DATE_BSD=; fi
jig_now_date() {
  local u=""
  if [ "$1" = -u ]; then
    u=-u
    shift
  fi
  _jig_now_pin
  if [ -z "$_JIG_NOW_PIN" ]; then
    command date \${u:+"$u"} "$1"
  elif [ -n "$_JIG_TEST_DATE_BSD" ]; then
    command date \${u:+"$u"} -r "$_JIG_NOW_PIN" "$1"
  else
    command date \${u:+"$u"} -d "@$_JIG_NOW_PIN" "$1"
  fi
}
`;

/**
 * Runs a bash body with the baseline's libraries sourced and the epic's clock laid over them; $JIG_HOME is this checkout,
 * $JIG_LIB the baseline.
 */
export function bashLib(cwd: string, body: string, args: readonly string[] = [], env: Record<string, string> = {}): Proc {
  return proc("bash", ["-c", `${FRAMEWORK}\n${body}`, "bash", ...args], {
    cwd,
    env: cleanEnv({ HOME: cwd, JIG_HOME: repoRoot, JIG_LIB: baselineLib().replaceAll("\\", "/"), ...env }),
  });
}

/**
 * Jig 0.51.2's own dispatcher (`scripts/jig` of the baseline tag), run against the project `cwd`: the rollback proof, what the
 * last released bash reads and writes. It is not the checkout's Jig, and it knows nothing of JIG_NOW; the clock seam of the
 * epic's bash is laid over it through BASH_ENV, so a test that pins the clock gets the pinned instant from it too.
 */
export function baselineJig(cwd: string, args: readonly string[], env: Record<string, string> = {}): Proc {
  const tree = baselineTree();
  return proc("bash", [path.join(tree, "scripts", "jig"), ...args], {
    cwd,
    env: cleanEnv({
      HOME: cwd,
      JIG_LIB: path.join(tree, "scripts", "lib").replaceAll("\\", "/"),
      BASH_ENV: path.join(tree, "clock-env.sh").replaceAll("\\", "/"),
      ...env,
    }),
  });
}

/**
 * What bash's `jig_task_state_var` answers for each key of task `id` in the project `cwd`:
 * `undefined` when the key has no line.
 */
export function bashStateValues(cwd: string, id: string, keys: readonly string[]): Map<string, string | undefined> {
  const r = bashLib(
    cwd,
    `jig_require_repo
id=$1; shift
for key in "$@"; do
  jig_task_state_var v "$id" "$key"
  printf '%s\\0%s\\0' "$_JIG_TS_FOUND" "$v"
done`,
    [id, ...keys],
  );
  if (r.code !== 0) throw new Error(`bash state read failed: ${r.stderr}`);
  const parts = r.stdout.split("\0");
  const out = new Map<string, string | undefined>();
  keys.forEach((key, i) => out.set(key, parts[2 * i] === "1" ? parts[2 * i + 1] : undefined));
  return out;
}

export interface BashFm {
  /** `fm_get`: empty for an absent key or a list. */
  scalar: string;
  /** `fm_list`: the items, one per line. */
  list: string[];
}

/** What bash's `fm_get` and `fm_list` answer for each key of each file (`file\0key` order). */
export function bashFrontmatter(files: ReadonlyArray<readonly [string, readonly string[]]>): Map<string, BashFm> {
  const spec = files.map(([f, keys]) => [f, ...keys].join("\t")).join("\n");
  const r = bashLib(
    repoRoot,
    `. "$JIG_LIB/frontmatter.sh"
while IFS=$'\\t' read -r -a parts; do
  file=\${parts[0]}
  block=$(fm_block "$file")
  for key in "\${parts[@]:1}"; do
    fm_get_block_v s "$block" "$key"
    fm_list_block_v l "$block" "$key"
    printf '%s\\0%s\\0%s\\0%s\\0' "$file" "$key" "$s" "$l"
  done
done <<< "$FM_SPEC"`,
    [],
    { FM_SPEC: spec },
  );
  if (r.code !== 0) throw new Error(`bash frontmatter read failed: ${r.stderr}`);
  const parts = r.stdout.split("\0");
  const out = new Map<string, BashFm>();
  for (let i = 0; i + 3 < parts.length; i += 4) {
    const l = parts[i + 3] as string;
    out.set(`${parts[i]}\t${parts[i + 1]}`, { scalar: parts[i + 2] as string, list: l === "" ? [] : l.split("\n") });
  }
  return out;
}
