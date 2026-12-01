// The one place a process is started: the only importer of node:child_process, and only core/exec.ts
// (which decides WHICH programs may run) imports this module (test/architecture.test.ts holds both).
//
// No shell, arguments as an array. On POSIX that is `spawn(name, args)`. On Windows Node cannot start
// a program by bare name the way a shell does, and refuses `.cmd`/`.bat` files outright, so the program
// is looked up on PATH (case-insensitively: `Path` is `PATH`) with PATHEXT, a `.exe` is started by its
// full path, and a `.cmd` shim goes through `cmd.exe /d /s /c "<line>"` with every argument quoted the
// way cross-spawn quotes them. An argument that cmd.exe cannot pass safely (`%`, `!`, `"`, a line break) is
// refused rather than escaped.

import { spawn } from "node:child_process";
import { JigError } from "../errors.ts";
import { isExecutableFile, isFile } from "./files.ts";
import { hostPlatform, pathRules } from "./paths.ts";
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

/** `kill -0 <pid>`: a process of that id exists (one this user may not signal counts as existing). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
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

// --- reading what it printed -----------------------------------------------------

export { outputLines, textLines } from "./lines.ts";
