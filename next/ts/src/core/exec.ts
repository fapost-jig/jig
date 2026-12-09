// The one place a process is started.
//
// This module decides which programs may run; core/os/process.ts is the only one that starts a process
// (test/architecture.test.ts holds that).
// A caller names a program of the allow-list (or, for a profile module, a check tool: runCheckTool) and hands over arguments as an array: there is
// no shell, so no quoting and no injection. Output is bytes, because a path git prints
// need not be UTF-8; `text()` decodes on request.

import type { Ctx } from "./context.ts";
import { JigError } from "./errors.ts";
import { hostName as osHostName, jigVersionOf as osJigVersionOf, onPath, onStop as osOnStop, ownPid as osOwnPid, pidAlive as osPidAlive, runBounded, runHook, runInstaller as osRunInstaller, runJigLauncher, runProfileScript, runProgram, runTool, startSelfDetached } from "./os/process.ts";
import type { BoundedResult, HookOpts, HookResult, InstallerShell, RunResult, ScriptOpts } from "./os/process.ts";

export type ExecCmd = "git" | "gh" | "glab" | "curl" | "ssh" | "docker" | "devcontainer" | "php" | "node" | "python3" | "python";

export interface ExecResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  /** True when the call was cut off at `timeoutMs`. */
  readonly timedOut?: boolean;
}

export interface ExecOpts {
  readonly cwd?: string;
  /** Variables added to (or, with `undefined`, removed from) the child's environment. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly input?: string | Buffer;
  /** The child takes this process's stdin, stdout and stderr; the result's outputs are then empty. */
  readonly inherit?: boolean;
  /** Milliseconds after which the program is cut off (SIGTERM); unbounded when absent. */
  readonly timeoutMs?: number;
}

export type ExecFn = (cmd: ExecCmd, args: readonly string[], opts?: ExecOpts) => Promise<ExecResult>;

// jig_clear_git_location_env (scripts/lib/common.sh): Jig decides which repository it is
// in from where it was started, not from what the environment says.
export const GIT_LOCATION_ENV: readonly string[] = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
];

// curl sends a Telegram message (notify); ssh only answers `ssh -G <host>`: the host an alias in the origin URL
// reaches, with no connection made. docker is asked which container a project runs in (`docker ps`, `docker inspect`:
// `jig verify`'s detectors, core/verify/runenv.ts); devcontainer is only looked for on PATH. php, node, python3 and python
// are asked their version only, for the host runtime warnings of `jig verify --explain` (core/verify/hostruntime.ts).
const ALLOWED: readonly string[] = ["git", "gh", "glab", "curl", "ssh", "docker", "devcontainer", "php", "node", "python3", "python"];

export const exec: ExecFn = (cmd, args, opts = {}) => {
  if (!ALLOWED.includes(cmd)) {
    return Promise.reject(new JigError("failed", `exec: '${String(cmd)}' is not a program Jig starts`));
  }
  // The location variables are removed first, then the caller's changes apply: the process module merges them in order.
  const overlay: Record<string, string | undefined> = {};
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  for (const [name, value] of Object.entries(opts.env ?? {})) overlay[name] = value;
  return runProgram(cmd, args, { cwd: opts.cwd, env: overlay, input: opts.input, inherit: opts.inherit, timeoutMs: opts.timeoutMs });
};

/**
 * A profile's `verify.sh`, run by `bash` (os/process.ts `runProfileScript`): the one program besides the three above that Jig starts,
 * and the only way it starts it. Only a project's own script reaches it — a profile of its own, or its copy of a stock profile it
 * changed: every stock profile as jig ships it runs as its module (core/verify/profile-run.ts `runProfileOf`).
 */
export type ProfileScriptFn = (script: string, opts: ScriptOpts) => Promise<RunResult>;
export type { ScriptOpts };

export const runProfile: ProfileScriptFn = (script, opts) => runProfileScript(script, opts);

/**
 * A profile module's check command: the project's own toolchain (`dart`, `cargo`, `phpunit`), named by the check table of the
 * profile and not by Jig. The second program family besides the allow-list above, and started only by the profile modules of
 * core/verify: it is looked up on the PATH of the environment given (the run's, with the project's own directory first), its
 * output is kept as a profile script's is, and one that cannot be started answers 127 as a shell does.
 */
export const runCheckTool = (name: string, args: readonly string[], opts: ScriptOpts): Promise<RunResult> => runTool(name, args, opts);

/** Whether a check tool is on the PATH of `env` (`command -v <name>`), the PATH a profile module's run starts it with. */
export function toolOnPath(name: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return onPath(name, env);
}

/**
 * A project's gate hook (`hooks.ready`, `hooks.consolidate`): the project's own script, named in its `.ai/config.yaml`, run
 * by its path or through bash (os/process.ts `runHook`), bounded by `hooks.timeout` with its whole process tree. Only the
 * completion gates of `jig task set` start it (core/task/hooks.ts).
 */
export type GateHookFn = (path: string, opts: HookOpts) => Promise<HookResult>;
export type { HookOpts, HookResult };

export const runGateHook: GateHookFn = (path, opts) => runHook(path, opts);

/**
 * A command run through the environment a project's checks run in: the words of its prefix (`run.exec`, or what a detector
 * built: `docker compose exec -T -w <dir> <service>`) with `args` after them, split as bash's `read -r -a` splits them, no
 * shell. The prefix is the project's own choice of program, so it is not on the allow-list: `jig verify` starts it to ask
 * whether the environment answers and to end what a run left there (core/verify/runenv.ts), and nothing else does.
 */
export type EnvironmentFn = (prefix: readonly string[], args: readonly string[], opts?: ExecOpts) => Promise<ExecResult>;

export const runInEnvironment: EnvironmentFn = (prefix, args, opts = {}) => {
  const [first, ...rest] = prefix;
  if (first === undefined || first === "") return Promise.reject(new JigError("failed", "exec: the environment has no command prefix"));
  return runProgram(first, [...rest, ...args], { cwd: opts.cwd, env: opts.env, input: opts.input, timeoutMs: opts.timeoutMs });
};
/**
 * The project's own `worktree.setup` command (`jig_bootstrap_setup`, scripts/lib/bootstrap.sh): the third family besides the
 * allow-list and the profiles, a line of the project's `.ai/config.yaml` run by `sh -c` in a new task worktree, its outputs
 * on Jig's stderr, bounded by `worktree.setup_timeout` with its whole process tree stopped at the limit (os/process.ts
 * `runBounded`). Started by core/task/bootstrap.ts and nothing else.
 */
export type { BoundedResult };
export function runProjectCommand(command: string, opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>>; readonly seconds: number }): Promise<BoundedResult> {
  return runBounded(command, opts);
}

/** Whether a program Jig may start is on PATH (`command -v <cmd>`). */
export function programOnPath(cmd: ExecCmd, env?: Readonly<Record<string, string | undefined>>): boolean {
  return ALLOWED.includes(cmd) && onPath(cmd, env);
}

/** `command -v <name>` for a program Jig never starts, only asks about (`cmd`: can this shell hand work to cmd.exe). */
export function commandOnPath(name: string, env?: Readonly<Record<string, string | undefined>>): boolean {
  return onPath(name, env);
}

/** Start this program again, detached, with `args` (bash's `( set -m; { ... } & )`); false when it could not. */
export function startSelf(args: readonly string[], opts?: { readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> }): boolean {
  return startSelfDetached(args, opts);
}

/**
 * Another Jig's launcher (`<root>/scripts/jig-next-ts`), started by the Node that runs this one, with this process's
 * streams: the family besides the allow-list, the profiles, the gate hooks and the project's commands that only `jig
 * upgrade` starts, to hand a run to newer code (core/install/handoff.ts). `env` goes over this process's environment.
 * Resolves with that jig's exit status.
 */
export type HandToJigFn = (launcher: string, args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>> }) => Promise<number>;

export const handToJig: HandToJigFn = (launcher, args, opts) => {
  // The other jig decides which repository it is in from where it starts, as this one does: no location variables.
  const overlay: Record<string, string | undefined> = { ...opts.env };
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  return runJigLauncher(launcher, args, { cwd: opts.cwd, env: overlay });
};

/**
 * A release's installer (`install.sh`, or `install.ps1` on Windows) started with this process's streams, only by `jig
 * self-update` (core/install/self-update.ts). `shell` names the interpreter, `args` start with the script. The install
 * runs in `cwd` with `env` over this process's environment; resolves with its exit status.
 */
export type InstallerFn = (shell: InstallerShell, args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>> }) => Promise<number>;
export type { InstallerShell };

export const runInstaller: InstallerFn = (shell, args, opts) => {
  const overlay: Record<string, string | undefined> = { ...opts.env };
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  return osRunInstaller(shell, args, { cwd: opts.cwd, env: overlay });
};

/**
 * What a Jig directory's launcher answers to `jig version` (`X.Y.Z`), asked as 0.51.2's `jig self-update` asks it; only by
 * `jig self-update`, of the single checkout of 0.51.2's layout it moved in place. Undefined for any other answer.
 */
export type JigVersionFn = (root: string, opts: { readonly env: Readonly<Record<string, string | undefined>> }) => Promise<string | undefined>;

export const jigVersion: JigVersionFn = (root, opts) => {
  const overlay: Record<string, string | undefined> = { ...opts.env };
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  return osJigVersionOf(root, { env: overlay });
};

/** `git -c core.fsmonitor=false -C <dir> <args>`: every git read of the core. */
export function git(ctx: Pick<Ctx, "exec">, dir: string, args: readonly string[], opts?: ExecOpts): Promise<ExecResult> {
  return ctx.exec("git", ["-c", "core.fsmonitor=false", "-C", dir, ...args], opts);
}

/** `kill -0 <pid>`: whether a process of that id exists. */
export function pidAlive(pid: number): boolean {
  return osPidAlive(pid);
}

/** Run `cleanup` when this process is told to stop, then exit 128 + N (os/process.ts onStop); returns the undo. */
export function onStop(cleanup: (signal: number) => Promise<void>): () => void {
  return osOnStop(cleanup);
}

/** This machine's name (`uname -n`). */
export function hostName(): string {
  return osHostName();
}

/** This process's id, bash's `$$`. */
export function ownPid(): number {
  return osOwnPid();
}

/** The stdout of a result as UTF-8 text. */
export function text(buf: Buffer): string {
  return buf.toString("utf8");
}

// --- the test double ----------------------------------------------------------

export interface FakeAnswer {
  readonly cmd: ExecCmd;
  readonly args: readonly string[];
  readonly code?: number;
  readonly stdout?: string | Buffer;
  readonly stderr?: string | Buffer;
}

export interface FakeCall {
  readonly cmd: ExecCmd;
  readonly args: readonly string[];
  readonly opts: ExecOpts | undefined;
}

export interface FakeExec {
  readonly exec: ExecFn;
  /** Every call, in order, answered or not. */
  readonly calls: FakeCall[];
}

function key(cmd: string, args: readonly string[]): string {
  return JSON.stringify([cmd, ...args]);
}

/**
 * A process runner for tests: answers by exact argv, throws on any call it was not given an
 * answer for, and logs every call (the way bash tests log what a stub was asked).
 */
export function fakeExec(table: readonly FakeAnswer[]): FakeExec {
  const answers = new Map<string, FakeAnswer>();
  for (const a of table) answers.set(key(a.cmd, a.args), a);
  const calls: FakeCall[] = [];
  const run: ExecFn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const a = answers.get(key(cmd, args));
    if (!a) return Promise.reject(new Error(`fakeExec: unexpected call: ${cmd} ${args.join(" ")}`));
    return Promise.resolve({
      code: a.code ?? 0,
      stdout: Buffer.from(a.stdout ?? ""),
      stderr: Buffer.from(a.stderr ?? ""),
    });
  };
  return { exec: run, calls };
}

/**
 * `_status_open <path>` of scripts/lib/status.sh: open a file in the default browser with what the system already has —
 * `open` on macOS, `cmd /c start` from Git Bash (the path made a Windows one by `cygpath -w`), `explorer.exe` inside
 * WSL, `xdg-open` elsewhere — the system told by `uname -s` as bash asks it. The fourth family besides the allow-list,
 * the profiles and the project's own commands: the system's opener, started only by `jig status --open`. False when
 * none opened it; never an error.
 */
export async function openInBrowser(path: string, env: Readonly<Record<string, string | undefined>>): Promise<boolean> {
  const run = async (name: string, args: readonly string[], extra: Readonly<Record<string, string>> = {}): Promise<RunResult | undefined> => {
    if (!onPath(name, env)) return undefined;
    try {
      return await runProgram(name, args, { env: { ...env, ...extra } });
    } catch {
      return undefined;
    }
  };
  const ok = (r: RunResult | undefined): boolean => r !== undefined && r.code === 0;
  const line = (r: RunResult | undefined): string => (r === undefined || r.code !== 0 ? "" : text(r.stdout).replace(/\n+$/, ""));
  const system = line(await run("uname", ["-s"]));
  if (system === "Darwin") return ok(await run("open", [path]));
  if (/^(MINGW|MSYS|CYGWIN)/.test(system)) {
    if (!onPath("cmd", env)) return false;
    const win = line(await run("cygpath", ["-w", path]));
    if (win === "") return false;
    return ok(await run("cmd", ["/c", "start", "", win], { MSYS2_ARG_CONV_EXCL: "*" }));
  }
  if (onPath("wslpath", env) && onPath("explorer.exe", env)) {
    const win = line(await run("wslpath", ["-w", path]));
    if (win !== "") {
      // explorer.exe exits 1 even when it opened the file.
      await run("explorer.exe", [win]);
      return true;
    }
  }
  return ok(await run("xdg-open", [path]));
}
