// The one place a process is started: the only importer of node:child_process, and only core/exec.ts
// (which decides WHICH programs may run) imports this module (test/architecture.test.ts holds both).
//
// No shell, arguments as an array. On POSIX that is `spawn(name, args)`. On Windows Node cannot start
// a program by bare name the way a shell does, and refuses `.cmd`/`.bat` files outright, so the program
// is looked up on PATH (case-insensitively: `Path` is `PATH`) with PATHEXT, a `.exe` is started by its
// full path, and a `.cmd` shim goes through `cmd.exe /d /s /c "<line>"` with every argument quoted the
// way cross-spawn quotes them. An argument that cmd.exe cannot pass safely (`%`, `!`, `"`, a line break) is
// refused rather than escaped.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import nodeOs from "node:os";
import { JigError } from "../errors.ts";
import { isExecutableFile, isFile } from "./files.ts";
import { hostPlatform, pathRules, paths } from "./paths.ts";
import type { Env, Platform } from "./paths.ts";

export interface RunOpts {
  readonly cwd?: string | undefined;
  /** Variables added to (or, with `undefined`, removed from) the child's environment, which starts as this process's. */
  readonly env?: Env | undefined;
  readonly input?: string | Buffer | undefined;
  /** The child takes this process's own stdin, stdout and stderr (a command that is the program it runs, `jig gh`). */
  readonly inherit?: boolean | undefined;
  /** Milliseconds after which the child is sent SIGTERM (git takes its own `.lock` files away on TERM); none when absent. */
  readonly timeoutMs?: number | undefined;
}

export interface RunResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  /** True when the child was cut off at `timeoutMs`. */
  readonly timedOut?: boolean;
}

// --- environment ---------------------------------------------------------------

/**
 * The environment of a child: `base` with `overlay` applied in order (`undefined` removes). On Windows names
 * match regardless of case, so an overlay `Path` replaces `PATH` instead of standing beside it; the spelling
 * already in `base` is kept.
 */
export function mergeEnv(base: Env, overlay: Env, platform: Platform): Record<string, string> {
  const out = new Map<string, string>(); // key: the name as it is kept
  const keyOf = new Map<string, string>(); // folded name -> kept name (Windows only)
  const fold = (n: string): string => (platform === "win32" ? n.toLowerCase() : n);
  const set = (name: string, value: string | undefined): void => {
    const kept = keyOf.get(fold(name));
    if (value === undefined) {
      if (kept !== undefined) {
        out.delete(kept);
        keyOf.delete(fold(name));
      }
      return;
    }
    if (kept !== undefined) {
      out.set(kept, value);
    } else {
      out.set(name, value);
      keyOf.set(fold(name), name);
    }
  };
  for (const [k, v] of Object.entries(base)) set(k, v);
  for (const [k, v] of Object.entries(overlay)) set(k, v);
  return Object.fromEntries(out);
}

// --- finding the program (Windows) ---------------------------------------------

/** The extensions a program can have here, in the order PATHEXT lists them. */
const RUNNABLE = new Set([".com", ".exe", ".bat", ".cmd"]);
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

export interface Found {
  /** The file, in the internal form. */
  readonly file: string;
  readonly kind: "exe" | "cmd";
}

function extOf(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

/**
 * Where a bare program name leads on Windows: for each directory of PATH, the name as it is when it already ends
 * in a runnable extension, and with each extension of PATHEXT. The current directory is not searched (a file
 * planted there would run in place of the program). `exists` answers whether a candidate is a file.
 * Undefined when nothing is found.
 */
export function findProgram(name: string, env: Env, exists: (file: string) => boolean = isFile): Found | undefined {
  const rules = pathRules("win32");
  const pathext = (rules.envGet(env, "PATHEXT") ?? DEFAULT_PATHEXT)
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => RUNNABLE.has(e));
  const norm = rules.fromOs(name);
  const hasDir = norm.includes("/");
  const dirs = hasDir ? [""] : rules.pathEntries(rules.envGet(env, "PATH") ?? "").filter((d) => d !== "");
  const names = RUNNABLE.has(extOf(norm)) ? [norm] : pathext.map((e) => `${norm}${e}`);
  for (const dir of dirs) {
    for (const n of names) {
      const file = dir === "" ? n : `${dir.endsWith("/") ? dir : `${dir}/`}${n}`;
      if (!exists(file)) continue;
      return { file, kind: extOf(file) === ".cmd" || extOf(file) === ".bat" ? "cmd" : "exe" };
    }
  }
  return undefined;
}

// --- quoting for cmd.exe ---------------------------------------------------------

// cross-spawn's set: the characters cmd.exe reads as syntax, and the blank and glob ones it would split on.
const META = /([()\][%!^"`<>&|;, *?])/g;

function refuse(name: string, why: string): JigError {
  return new JigError("failed", `cannot run ${name}: ${why}`);
}

/**
 * Whether an argument can be handed to a `.cmd` at all: `%` and `!` expand in cmd.exe whatever the quoting, a line break
 * ends the line, and a double quote cannot be given safely either — a shim that forwards `%*` makes cmd.exe parse the line
 * a second time, where the `"` of an MSVCRT `\"` toggles cmd's quote state and a later `&` runs a command
 * (`a"&calc&"`, or `a"b` followed by `x&calc`).
 */
export function cmdSafe(arg: string): boolean {
  return !/[%!"\r\n]/.test(arg);
}

/** One argument as it stands in the command line given to cmd.exe: MSVCRT quoting, then every metacharacter caret-escaped. */
export function quoteCmdArg(arg: string): string {
  let a = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  a = a.replace(/(?=(\\+?)?)\1$/, "$1$1");
  return `"${a}"`.replace(META, "^$1");
}

/** The line after `cmd.exe /d /s /c`: the shim's path caret-escaped, the arguments quoted, the whole in quotes (`/s` strips them). */
export function cmdLine(shim: string, args: readonly string[]): string {
  const parts = [shim.replace(META, "^$1"), ...args.map(quoteCmdArg)];
  return `"${parts.join(" ")}"`;
}

// --- the plan --------------------------------------------------------------------

export interface Plan {
  /** What `spawn` is given first (an OS path or a bare name). */
  readonly file: string;
  readonly args: readonly string[];
  readonly verbatim: boolean;
}

/**
 * What to start for `name`: pure, so it is tested on every host. On POSIX the program and its arguments as given.
 * On Windows the file found on PATH, started directly when it is an executable, through `cmd.exe` when it is a shim.
 * Throws `failed` when the program is not found or an argument cannot be passed to a shim.
 */
export function planProgram(name: string, args: readonly string[], env: Env, platform: Platform, exists: (file: string) => boolean = isFile): Plan {
  if (platform !== "win32") return { file: name, args, verbatim: false };
  const rules = pathRules("win32");
  const found = findProgram(name, env, exists);
  if (found === undefined) throw refuse(name, "not found on PATH");
  if (found.kind === "exe") return { file: rules.toOs(found.file), args, verbatim: false };
  const bad = args.find((a) => !cmdSafe(a));
  if (bad !== undefined) throw refuse(name, "an argument holds %, !, a double quote or a line break, which a .cmd file cannot be given safely");
  return {
    file: rules.envGet(env, "ComSpec") ?? "cmd.exe",
    args: ["/d", "/s", "/c", cmdLine(rules.toOs(found.file), args)],
    verbatim: true,
  };
}

// --- running ---------------------------------------------------------------------

/** Start `name` with `args`; resolves with the exit status and both outputs as bytes, rejects with `failed` when it cannot be started. */
export function runProgram(name: string, args: readonly string[], opts: RunOpts = {}): Promise<RunResult> {
  const platform = hostPlatform();
  const env = mergeEnv(process.env, opts.env ?? {}, platform);
  return new Promise<RunResult>((resolve, reject) => {
    let plan: Plan;
    try {
      plan = planProgram(name, args, env, platform);
    } catch (e) {
      reject(e);
      return;
    }
    const rules = pathRules(platform);
    const child = spawn(plan.file, [...plan.args], {
      cwd: opts.cwd === undefined ? undefined : rules.toOs(opts.cwd),
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      stdio: opts.inherit === true ? "inherit" : ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer =
      opts.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
          }, Math.max(0, opts.timeoutMs));
    child.on("error", (e) => {
      if (timer !== undefined) clearTimeout(timer);
      reject(new JigError("failed", `cannot run ${name}: ${e.message}`));
    });
    if (opts.inherit === true) {
      child.on("close", (code, signal) => {
        if (timer !== undefined) clearTimeout(timer);
        resolve({ code: code ?? (signal ? 128 : 1), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), ...(timedOut ? { timedOut: true } : {}) });
      });
      return;
    }
    child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("close", (code, signal) => {
      if (timer !== undefined) clearTimeout(timer);
      resolve({
        code: code ?? (signal ? 128 : 1),
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
        ...(timedOut ? { timedOut: true } : {}),
      });
    });
    // A child that exits before reading its input closes the pipe: not an error here.
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.input);
  });
}

// --- a profile's verify.sh ---------------------------------------------------------------------

/** What a profile's script is started with. */
export interface ScriptOpts {
  /** The directory it runs in (the project root). */
  readonly cwd: string;
  /** The environment it starts from (the caller's, as the dispatcher saw it). */
  readonly baseEnv: Env;
  /** Variables set on top of it (`undefined` removes one). */
  readonly env: Env;
  /**
   * Where its output goes. `merge`: one file for both streams, what `2>&1` is. `separate`: a file for each. `live`: it writes to
   * this process's own standard output and error as it runs and nothing is kept; what this process wrote before is flushed first.
   */
  readonly mode: "merge" | "separate" | "live";
  /** Where the files its output is kept in are made (`TMPDIR`). */
  readonly tmpDir: string;
  /**
   * With `merge`: what the script writes, handed over as it is written (`2>&1 | tee`), read from the one file both streams go to,
   * so the order stays the order it was written in; the result still holds all of it.
   */
  readonly onOutput?: ((chunk: Buffer) => void) | undefined;
  /** `closed`: its standard input is `/dev/null` (`</dev/null`), not this process's; the default inherits it. */
  readonly stdin?: "closed" | undefined;
}

const NAME_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function tempFile(dir: string, prefix: string): { file: string; fd: number } {
  for (let attempt = 0; attempt < 100; attempt++) {
    let suffix = "";
    for (let i = 0; i < 6; i++) suffix += NAME_LETTERS[Math.floor(Math.random() * NAME_LETTERS.length)] as string;
    const file = `${dir}/${prefix}.${suffix}`;
    try {
      return { file, fd: fs.openSync(paths.toOs(file), "wx", 0o600) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") break;
    }
  }
  throw new JigError("failed", "verify: cannot create temporary file");
}

function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise<void>((resolve) => stream.write("", () => resolve()));
}

/** How a program that cannot be started is answered: `reject` throws `failed` (a profile's script), `notFound` answers 127 as a shell does. */
type StartFailure = "reject" | "notFound";

/**
 * Start the program `plan` makes, keeping its output as `opts.mode` says. Output kept (`merge`, `separate`) goes to files and is
 * read back, never through a pipe: with `merge` one file is opened once and given as both stdout and stderr, which is what `2>&1`
 * is, so what it printed stays in the order it was printed. A program that dies of a signal answers 128 + the signal's number, as
 * the shell reports it. `name` is what the messages call the program.
 */
async function runCaptured(name: string, makePlan: (env: Env, platform: Platform) => Plan, opts: ScriptOpts, onFailure: StartFailure): Promise<RunResult> {
  const platform = hostPlatform();
  const env = mergeEnv(opts.baseEnv, opts.env, platform);
  const live = opts.mode === "live";
  const out = live ? undefined : tempFile(opts.tmpDir, "jig-verify-out");
  let err: { file: string; fd: number } | undefined;
  if (out !== undefined && opts.mode === "separate") {
    try {
      err = tempFile(opts.tmpDir, "jig-verify-err");
    } catch (e) {
      fs.closeSync(out.fd);
      fs.rmSync(paths.toOs(out.file), { force: true });
      throw e;
    }
  }
  // The tee: a second descriptor on the output file, read from where the last read stopped.
  let follow: { fd: number; pos: number; timer: ReturnType<typeof setInterval> | undefined } | undefined;
  const pump = (): void => {
    if (follow === undefined || opts.onOutput === undefined) return;
    const buf = Buffer.alloc(65536);
    for (;;) {
      let n = 0;
      try {
        n = fs.readSync(follow.fd, buf, 0, buf.length, follow.pos);
      } catch {
        return;
      }
      if (n <= 0) return;
      follow.pos += n;
      opts.onOutput(Buffer.from(buf.subarray(0, n)));
    }
  };
  if (out !== undefined && opts.mode === "merge" && opts.onOutput !== undefined) {
    try {
      follow = { fd: fs.openSync(paths.toOs(out.file), "r"), pos: 0, timer: undefined };
      follow.timer = setInterval(pump, 50);
    } catch {
      follow = undefined;
    }
  }
  let finished = false;
  const finish = (code: number): RunResult => {
    if (follow !== undefined) {
      if (follow.timer !== undefined) clearInterval(follow.timer);
      pump();
      try {
        fs.closeSync(follow.fd);
      } catch {
        // already closed
      }
      follow = undefined;
    }
    if (finished || out === undefined) return { code, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    finished = true;
    fs.closeSync(out.fd);
    if (err !== undefined) fs.closeSync(err.fd);
    const read = (file: string): Buffer => {
      try {
        return fs.readFileSync(paths.toOs(file));
      } catch {
        return Buffer.alloc(0);
      }
    };
    const result = { code, stdout: read(out.file), stderr: err === undefined ? Buffer.alloc(0) : read(err.file) };
    fs.rmSync(paths.toOs(out.file), { force: true });
    if (err !== undefined) fs.rmSync(paths.toOs(err.file), { force: true });
    return result;
  };
  // A program that cannot be started: rejected, or 127 with the message where a shell's "command not found" goes.
  const cannotStart = (message: string): RunResult => {
    const r = finish(onFailure === "reject" ? 1 : 127);
    if (onFailure === "reject") return r;
    const line = Buffer.from(`${message}\n`);
    if (live) {
      process.stderr.write(line);
      return r;
    }
    return opts.mode === "merge" ? { ...r, stdout: Buffer.concat([r.stdout, line]) } : { ...r, stderr: Buffer.concat([r.stderr, line]) };
  };
  if (live) await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  return new Promise<RunResult>((resolve, reject) => {
    let plan: Plan;
    try {
      plan = makePlan(env, platform);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (onFailure === "reject") {
        finish(1);
        reject(e);
      } else {
        resolve(cannotStart(message));
      }
      return;
    }
    // Nothing new is started once a stop has begun: onStop ends the trees that run, and one started after it would outlive Jig.
    if (stoppedBy !== undefined) {
      resolve(finish(128 + stoppedBy));
      return;
    }
    // It leads a process group of its own (POSIX), so that a Jig told to stop ends the whole tree under it (onStop), a test
    // runner's workers included, and not the leader alone.
    const child = spawn(plan.file, [...plan.args], {
      cwd: paths.toOs(opts.cwd),
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      detached: platform !== "win32",
      stdio: [opts.stdin === "closed" ? "ignore" : "inherit", out === undefined ? "inherit" : out.fd, out === undefined ? "inherit" : err === undefined ? out.fd : err.fd],
    });
    const pid = child.pid;
    if (pid !== undefined) liveTrees.add(pid);
    child.on("exit", () => {
      if (pid !== undefined) liveTrees.delete(pid);
    });
    child.on("error", (e) => {
      if (onFailure === "reject") {
        finish(1);
        reject(new JigError("failed", `cannot run ${name}: ${e.message}`));
      } else {
        resolve(cannotStart(`${name}: command not found`));
      }
    });
    child.on("close", (code, signal) => {
      const n = signal === null ? undefined : (nodeOs.constants.signals as Record<string, number>)[signal];
      resolve(finish(code ?? (n === undefined ? 128 : 128 + n)));
    });
  });
}

/**
 * Run a profile's `verify.sh` the way `jig verify` always has: `bash <script>`, never the file itself (a profile committed from
 * Windows has lost its executable bit), in `opts.cwd`. This is the one place `bash` is started (test/architecture.test.ts holds
 * that): a project's own profile is a bash program, and the compatibility path that runs it is the one thing left of bash in
 * `jig verify` — no stock profile reaches it. Output is kept as `runCaptured` keeps it.
 */
export function runProfileScript(script: string, opts: ScriptOpts): Promise<RunResult> {
  return runCaptured("bash", (env, platform) => planProgram("bash", [script], env, platform), opts, "reject");
}

/**
 * Start the program `name` (looked up on the PATH of `opts.baseEnv` with `opts.env` over it, not this process's) with `args` and
 * keep its output as `opts.mode` says, as a profile's script is kept. What a profile module runs: the project's own toolchain.
 * A program that cannot be started answers 127, as a shell does, with the message where its own errors go; never rejects for that.
 */
export function runTool(name: string, args: readonly string[], opts: ScriptOpts): Promise<RunResult> {
  return runCaptured(name, (env, platform) => planProgram(name, args, env, platform), opts, "notFound");
}

// --- a project's gate hook ---------------------------------------------------------------

/** What a gate hook is started with (`_task_gate_hook_run`, `jig_run_bounded` of scripts/lib/common.sh). */
export interface HookOpts {
  /** The task's tree: the hook's path is relative to it, and it runs there. */
  readonly cwd: string;
  /** Variables set on top of this process's environment. */
  readonly env: Env;
  /** Where the file its output is kept in is made (`TMPDIR`). */
  readonly tmpDir: string;
  /** Seconds after which it is stopped with its whole process tree; 0 waits for ever. */
  readonly timeoutSecs: number;
}

export interface HookResult {
  /** Its exit status (128 + N for a signal), or `timeout` when it was still running at the limit and was stopped. */
  readonly code: number | "timeout";
  /** Both of its outputs, in the order written (`>file 2>&1`). */
  readonly output: Buffer;
}

/**
 * End the process tree `pid` leads with `signal`: on Windows, where a signal reaches no native program, its tree is ended
 * first (`taskkill /T /F`); then its group on POSIX (it was started detached), else the process alone. Quiet when it is gone.
 */
function stopTree(pid: number, signal: NodeJS.Signals, platform: Platform): void {
  if (platform === "win32") {
    try {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
    } catch {
      // no taskkill: the signal below is the whole stop
    }
  } else {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // no such group: the process alone
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // gone already
  }
}

/** How a bounded process tree ended: its exit status (128 + N for a signal), stopped at the limit, or it never ran. */
type TreeEnd = { readonly kind: "exit"; readonly code: number } | { readonly kind: "timeout" } | { readonly kind: "error"; readonly message: string };

/**
 * Wait for `child`, the leader of a process tree started detached, for at most `seconds` (0: for ever): at the limit the
 * whole tree is sent SIGTERM, and SIGKILL five seconds later or as soon as its leader is gone, as bash waits 25 ticks of
 * 0.2 s. A Jig that is told to stop ends the tree the same way (onStop). The one supervisor of `runHook` and `runBounded`.
 */
function superviseTree(child: ReturnType<typeof spawn>, seconds: number, platform: Platform): Promise<TreeEnd> {
  const pid = child.pid;
  return new Promise<TreeEnd>((resolve) => {
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killer: ReturnType<typeof setTimeout> | undefined;
    const undoStop = onStop(async () => {
      if (pid !== undefined) stopTree(pid, "SIGTERM", platform);
    });
    const settle = (end: TreeEnd): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (killer !== undefined) clearTimeout(killer);
      undoStop();
      resolve(end);
    };
    if (seconds > 0 && pid !== undefined) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        stopTree(pid, "SIGTERM", platform);
        killer = setTimeout(() => stopTree(pid, "SIGKILL", platform), 5000);
      }, seconds * 1000);
    }
    child.on("error", (e) => settle(timedOut ? { kind: "timeout" } : { kind: "error", message: e.message }));
    child.on("exit", (code, signal) => {
      if (timedOut) {
        // What is left of the group after its leader went: SIGKILL, as the limit's second step.
        if (pid !== undefined) stopTree(pid, "SIGKILL", platform);
        settle({ kind: "timeout" });
        return;
      }
      const n = signal === null ? undefined : (nodeOs.constants.signals as Record<string, number>)[signal];
      settle({ kind: "exit", code: code ?? (n === undefined ? 128 : 128 + n) });
    });
  });
}

/**
 * Run a project's gate hook at `path` (relative to `opts.cwd`) as `_task_gate_hook_run` does: by its path when it is
 * executable, else `bash ./<path>` — the fallback ADR-0037 gives a checkout that lost the executable bit, and on Windows
 * always, where no script carries one. Its stdin is the null device and both outputs go to one file. It leads a process
 * group of its own, so that at the limit the whole tree under it is sent SIGTERM, and SIGKILL five seconds later; a
 * Jig that is told to stop ends it the same way. The second place `bash` is started (test/architecture.test.ts).
 */
export async function runHook(path: string, opts: HookOpts): Promise<HookResult> {
  const platform = hostPlatform();
  const env = mergeEnv(process.env, opts.env, platform);
  const rel = `./${path}`;
  const direct = platform !== "win32" && isExecutableFile(`${opts.cwd}/${path}`);
  const plan = direct ? { file: rel, args: [] as string[], verbatim: false } : planProgram("bash", [rel], env, platform);
  const out = tempFile(opts.tmpDir, "jig-hook");
  const read = (): Buffer => {
    try {
      return fs.readFileSync(paths.toOs(out.file));
    } catch {
      return Buffer.alloc(0);
    }
  };
  const done = (code: number | "timeout"): HookResult => {
    try {
      fs.closeSync(out.fd);
    } catch {
      // closed already
    }
    const output = read();
    fs.rmSync(paths.toOs(out.file), { force: true });
    return { code, output };
  };
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(plan.file, [...plan.args], {
      cwd: paths.toOs(opts.cwd),
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      detached: platform !== "win32",
      stdio: ["ignore", out.fd, out.fd],
    });
  } catch (e) {
    fs.writeSync(out.fd, `${path}: ${e instanceof Error ? e.message : String(e)}\n`);
    return done(126);
  }
  const end = await superviseTree(child, opts.timeoutSecs, platform);
  if (end.kind === "timeout") return done("timeout");
  if (end.kind === "exit") return done(end.code);
  try {
    fs.writeSync(out.fd, `${path}: ${end.message}\n`);
  } catch {
    // the file is gone
  }
  return done(126);
}

// --- being stopped -------------------------------------------------------------------

const STOPS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** The process trees `runCaptured` started and that still run: their leaders' pids, each leading a group of its own (POSIX). */
const liveTrees = new Set<number>();

/** Whether anything of the group `pgid` still runs; on Windows, whether its leader does. */
function treeAlive(pgid: number, platform: Platform): boolean {
  try {
    process.kill(platform === "win32" ? pgid : -pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

let treesStopping: Promise<void> | undefined;
/** The number of the signal a stop began with; from then on `runCaptured` starts nothing. */
let stoppedBy: number | undefined;

/**
 * End every process tree `runCaptured` started that still runs: `signal` to each group (Windows: `taskkill /T /F`, the one stop
 * there), then SIGKILL to what is left of them after five seconds, as superviseTree's limit does. Once per stop, however many
 * handlers ask for it.
 */
function stopLiveTrees(signal: NodeJS.Signals): Promise<void> {
  if (treesStopping !== undefined) return treesStopping;
  stoppedBy = (nodeOs.constants.signals as Record<string, number>)[signal] ?? 15;
  const platform = hostPlatform();
  const trees = [...liveTrees];
  for (const pid of trees) stopTree(pid, signal, platform);
  treesStopping = (async () => {
    const end = Date.now() + 5000;
    while (trees.some((pid) => treeAlive(pid, platform)) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    for (const pid of trees) if (treeAlive(pid, platform)) stopTree(pid, "SIGKILL", platform);
  })();
  return treesStopping;
}

/**
 * Run `cleanup` when this process is told to stop (INT, TERM, HUP), then exit with 128 + the signal's number, as a shell's EXIT
 * trap does before the shell dies of the signal. The process trees a profile started (runCaptured) are ended first, with the
 * same signal, so that what `cleanup` gives back (a run's records) is given back only once nothing of the run is left. Returns
 * what takes the handlers away again.
 */
export function onStop(cleanup: (signal: number) => Promise<void>): () => void {
  let stopping = false;
  const handlers = STOPS.map((name) => {
    const h = (): void => {
      if (stopping) return;
      stopping = true;
      const n = (nodeOs.constants.signals as Record<string, number>)[name] ?? 15;
      void stopLiveTrees(name)
        .then(() => cleanup(n))
        .catch(() => undefined)
        .finally(() => process.exit(128 + n));
    };
    process.on(name, h);
    return [name, h] as const;
  });
  return () => {
    for (const [name, h] of handlers) process.off(name, h);
  };
}

// --- a project's command, bounded -------------------------------------------------------

/** What `runBounded` answers: the command's exit status (128 + N for a signal), or `timeout` when it was stopped at the limit. */
export type BoundedResult = number | "timeout";

/**
 * `jig_run_bounded <var> <secs> <command>` (scripts/lib/common.sh): run the project's command `sh -c <command>` in `cwd`, with
 * `env` over this process's environment, its stdin empty and both its outputs on this process's stderr, and wait for it; `0`
 * seconds waits for ever. The command leads a process group of its own (POSIX: a session, `detached`), so that at the limit
 * the whole group — `make`, the `docker exec` under it, the `composer` under that — is sent SIGTERM, and SIGKILL five seconds
 * later; on Windows, where a signal reaches no native program, its process tree is ended first (`taskkill /T /F`). Whatever
 * ends Jig ends the group with it (onStop). The shell is the project's (`sh`), never bash.
 */
export async function runBounded(command: string, opts: { readonly cwd: string; readonly env: Env; readonly seconds: number }): Promise<BoundedResult> {
  const platform = hostPlatform();
  const env = mergeEnv(process.env, opts.env, platform);
  let child: ReturnType<typeof spawn>;
  try {
    const plan = planProgram("sh", ["-c", command], env, platform);
    child = spawn(plan.file, [...plan.args], {
      cwd: pathRules(platform).toOs(opts.cwd),
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      detached: platform !== "win32",
      stdio: ["ignore", 2, 2],
    });
  } catch {
    return 127;
  }
  const end = await superviseTree(child, opts.seconds, platform);
  return end.kind === "exit" ? end.code : end.kind === "timeout" ? "timeout" : 127;
}

// --- processes by id ----------------------------------------------------------------

/** `kill -0 <pid>`: a process of that id exists (one this user may not signal counts as existing). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

/** This machine's name, `uname -n`. */
export function hostName(): string {
  try {
    return nodeOs.hostname();
  } catch {
    return "";
  }
}

/** This process's id, bash's `$$`. */
export function ownPid(): number {
  return process.pid;
}

/** Whether `name` would be found and started: on PATH as a shell's `command -v` finds it (POSIX), or as planProgram finds it (Windows). */
export function onPath(name: string, env: Env = process.env, platform: Platform = hostPlatform()): boolean {
  if (platform === "win32") return findProgram(name, env) !== undefined;
  const rules = pathRules(platform);
  for (const dir of rules.pathEntries(rules.envGet(env, "PATH") ?? "")) {
    if (dir === "") continue;
    if (isExecutableFile(`${dir.endsWith("/") ? dir : `${dir}/`}${name}`)) return true;
  }
  return false;
}

// --- this program, started again ------------------------------------------------------

/**
 * Start this program again with `args`, detached: in a process group (POSIX) or a console (Windows) of its own, every
 * descriptor on the null device, not waited for. What `( set -m; { ... } & )` does in bash: the work outlives the command
 * that started it, and a runtime that kills the command's group does not take it along. Never throws; false when it could
 * not be started.
 */
export function startSelfDetached(args: readonly string[], opts: { readonly cwd?: string | undefined; readonly env?: Env | undefined } = {}): boolean {
  const platform = hostPlatform();
  const script = process.argv[1];
  if (script === undefined || script === "") return false;
  const rules = pathRules(platform);
  try {
    const child = spawn(process.execPath, [...process.execArgv, script, ...args], {
      cwd: opts.cwd === undefined ? undefined : rules.toOs(opts.cwd),
      env: mergeEnv(process.env, opts.env ?? {}, platform),
      shell: false,
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Hand the run to another Jig: `launcher` (a jig's JavaScript launcher, `scripts/jig-next-ts`) started by the Node running
 * this program, with this process's stdin, stdout and stderr, once what this process wrote to them has left it, so the
 * lines stay in order. What bash's `exec bash <dispatcher>` does in `_upgrade_handoff`: the other jig answers, and its exit
 * status (128 + N for a signal) is this command's. Rejects with `failed` when it cannot be started.
 */
export async function runJigLauncher(launcher: string, args: readonly string[], opts: { readonly cwd: string; readonly env: Env }): Promise<number> {
  const platform = hostPlatform();
  const rules = pathRules(platform);
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  return new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, [rules.toOs(launcher), ...args], {
      cwd: rules.toOs(opts.cwd),
      env: mergeEnv(process.env, opts.env, platform),
      shell: false,
      windowsHide: true,
      stdio: "inherit",
    });
    child.on("error", (e) => reject(new JigError("failed", `cannot run ${launcher}: ${e.message}`)));
    child.on("close", (code, signal) => resolve(code ?? (signal ? 128 + (nodeOs.constants.signals[signal] ?? 0) : 1)));
  });
}

// --- an installer of Jig, run ------------------------------------------------------

/** The program that runs an installer: `bash` for install.sh, PowerShell for install.ps1 (Windows only). */
export type InstallerShell = "sh" | "powershell";

/**
 * Run a Jig installer a release shipped (`jig self-update`, core/install/self-update.ts): `bash <args>` for install.sh,
 * `powershell <args>` for install.ps1, with this process's stdin, stdout and stderr, once what this process wrote to them
 * has left it. The third program besides a project's own scripts that the port starts through bash: what `self-update` of
 * bash does by running the installer. Resolves with its exit status (128 + N for a signal); rejects with `failed` when it
 * cannot be started.
 */
export async function runInstaller(shell: InstallerShell, args: readonly string[], opts: { readonly cwd: string; readonly env: Env }): Promise<number> {
  const platform = hostPlatform();
  const rules = pathRules(platform);
  const env = mergeEnv(process.env, opts.env, platform);
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  return new Promise<number>((resolve, reject) => {
    let plan: Plan;
    try {
      plan = shell === "sh" ? planProgram("bash", args, env, platform) : planProgram("powershell", args, env, platform);
    } catch (e) {
      reject(e);
      return;
    }
    const child = spawn(plan.file, [...plan.args], {
      cwd: rules.toOs(opts.cwd),
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      stdio: "inherit",
    });
    child.on("error", (e) => reject(new JigError("failed", `cannot run ${shell === "sh" ? "bash" : "powershell"}: ${e.message}`)));
    child.on("close", (code, signal) => resolve(code ?? (signal ? 128 + (nodeOs.constants.signals[signal] ?? 0) : 1)));
  });
}

/**
 * What a Jig directory's own launcher answers to `jig version`, the way 0.51.2's `jig self-update` asks a release it has
 * just checked out: `bash <root>/scripts/jig version` (that launcher is bash in 0.51.2 and sh, which bash reads, after
 * it), or `<root>\scripts\jig.cmd version` on Windows. The `X.Y.Z` of exactly one line `jig X.Y.Z` on stdout; undefined for
 * any other answer, a failure, or a launcher that cannot be started. Only `jig self-update` asks it, of the single
 * checkout of 0.51.2's layout it moved in place (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version,
 * amendment of machine-upgrade-0512).
 */
export async function jigVersionOf(root: string, opts: { readonly env: Env }): Promise<string | undefined> {
  const platform = hostPlatform();
  try {
    const r =
      platform === "win32"
        ? await runProgram(paths.join(root, "scripts", "jig.cmd"), ["version"], { env: opts.env })
        : await runProgram("bash", [paths.join(root, "scripts", "jig"), "version"], { env: opts.env });
    if (r.code !== 0) return undefined;
    const m = /^jig ([^\r\n]+)\r?\n?$/.exec(r.stdout.toString("utf8"));
    return m?.[1];
  } catch {
    return undefined;
  }
}

// --- reading what it printed -----------------------------------------------------

export { outputLines, textLines } from "./lines.ts";
