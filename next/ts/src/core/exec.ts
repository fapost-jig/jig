// The one place a process is started.
//
// This module decides which programs may run; core/os/process.ts is the only one that starts a process
// (test/architecture.test.ts holds that).
// A caller names a program of the allow-list (or, for a profile module, a check tool: runCheckTool; for the edit hook of
// core/editcheck, a check tool bounded by a time limit: runBoundedTool) and hands over arguments as an array: there is
// no shell, so no quoting and no injection. Output is bytes, because a path git prints
// need not be UTF-8; `text()` decodes on request.
// Within one run the answers to git's reads and to the forge's reads (`gh`, `glab`) are remembered (runExec) and neither
// moves the generation of the outside world (os/generation.ts); every other program does. A run also starts only so many git
// processes at once (runExec's limit), so work done side by side (`inOrder`) cannot flood the machine.

import type { Ctx } from "./context.ts";
import { JigError } from "./errors.ts";
import { cpuCount, hostName as osHostName, jigVersionOf as osJigVersionOf, onPath, onStop as osOnStop, ownPid as osOwnPid, pidAlive as osPidAlive, runBounded, runHook, runInstaller as osRunInstaller, runJigLauncher, runProfileScript, runProgram, runTool, runToolBounded, startSelfDetached } from "./os/process.ts";
import type { BoundedResult, HookOpts, HookResult, InstallerShell, RunResult, ScriptOpts } from "./os/process.ts";
import { generation, moved } from "./os/generation.ts";

export type ExecCmd = "git" | "gh" | "glab" | "curl" | "ssh" | "docker" | "devcontainer" | "php" | "node" | "python3" | "python" | "lsof";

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
  /** Milliseconds after which the program and what it started are cut off (SIGTERM) and the call returns; unbounded when absent. */
  readonly timeoutMs?: number;
  /**
   * The call writes only the throwaway index its `env` names in `GIT_INDEX_FILE`, and objects: only `reviewTrees` says so. With
   * it, `add`, `read-tree`, `rm --cached`, `update-index` and `write-tree` count as looks (`gitThrowaway`): they are not
   * remembered and make no remembered answer stale. Without it, or without `GIT_INDEX_FILE`, the same commands may write
   * the checkout's own index.
   */
  readonly throwawayIndex?: boolean;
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
// are asked their version only, for the host runtime warnings of `jig verify --explain` (core/verify/hostruntime.ts). lsof is
// asked which processes write to the output files of a runtime's background commands (`jig monitor`, core/monitor/left.ts).
const ALLOWED: readonly string[] = ["git", "gh", "glab", "curl", "ssh", "docker", "devcontainer", "php", "node", "python3", "python", "lsof"];

export const exec: ExecFn = (cmd, args, opts = {}) => {
  if (!ALLOWED.includes(cmd)) {
    return Promise.reject(new JigError("failed", `exec: '${String(cmd)}' is not a program Jig starts`));
  }
  // The location variables are removed first, then the caller's changes apply: the process module merges them in order.
  const overlay: Record<string, string | undefined> = {};
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  for (const [name, value] of Object.entries(opts.env ?? {})) overlay[name] = value;
  // Anything but a git read may change a repository: remembered answers are stale from its start, and from its end. The
  // forge's reads (`forgeRead`) change nothing here, so they leave the generation where it was, as a git read does.
  const run = { cwd: opts.cwd, env: overlay, input: opts.input, inherit: opts.inherit, timeoutMs: opts.timeoutMs };
  if (cmd === "git" && (gitRead(args) || gitLooks(args) || gitThrowaway(args, opts))) return runProgram(cmd, args, run);
  if (asksForge(cmd, args, opts)) return runProgram(cmd, args, run);
  moved();
  return runProgram(cmd, args, run).finally(moved);
};

/** A forge read (`forgeRead`) that is not handed the terminal: it moves no generation, and a run may remember its answer. */
function asksForge(cmd: ExecCmd, args: readonly string[], opts: ExecOpts): boolean {
  return opts.inherit !== true && forgeRead(cmd, args);
}

// The forge's calls that only read, by program: the first word of the arguments names the group, the second the command.
const FORGE_READS: Readonly<Record<string, readonly string[]>> = {
  gh: ["auth status", "auth token", "pr view", "pr list", "pr checks", "repo view"],
  glab: ["auth status", "mr view", "mr list", "repo view"],
};

/**
 * Whether `<cmd> <args>` only reads from the forge (`gh`, `glab`): it changes nothing in a repository, a pull request or the
 * forge, so its answer stays the answer for a run (runExec) and it does not move the generation of the outside world. Only
 * what is named is a read; every other call, and any other program, is a write. `api` is a read unless it names a method
 * other than GET or carries a field or an input, which make `gh` and `glab` send a POST; a command that opens a browser
 * (`--web`) or never ends (`pr checks --watch`) is not a read either.
 */
export function forgeRead(cmd: ExecCmd, args: readonly string[]): boolean {
  if (cmd !== "gh" && cmd !== "glab") return false;
  if (args[0] === "api") return !apiWrites(args.slice(1));
  const known = FORGE_READS[cmd] ?? [];
  if (!known.includes(`${args[0] ?? ""} ${args[1] ?? ""}`)) return false;
  return !args.some((a) => a === "--watch" || a === "--web" || a === "-w");
}

function apiWrites(rest: readonly string[]): boolean {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--") return false;
    let method: string | undefined;
    if (a === "-X" || a === "--method") method = rest[i + 1] ?? "";
    else if (a.startsWith("--method=")) method = a.slice("--method=".length);
    else if (a.startsWith("-X")) method = a.slice(2);
    if (method !== undefined && method.toUpperCase() !== "GET") return true;
    // A field, a raw field or an input turns the request into a POST, in any spelling: `-f k=v`, `-fk=v`, `--field=k=v`.
    if (a === "--field" || a === "--raw-field" || a === "--input" || a.startsWith("--field=") || a.startsWith("--raw-field=") || a.startsWith("--input=")) return true;
    if (/^-[fF]/.test(a) && !a.startsWith("--")) return true;
  }
  return false;
}

/** Where the subcommand of `git <args>` is: past the leading `-c <k>=<v>` and `-C <dir>` pairs. */
function subcommandAt(args: readonly string[]): number {
  let i = 0;
  while (i < args.length && (args[i] === "-c" || args[i] === "-C")) i += 2;
  return i;
}

/**
 * Whether `git <args>` only reads refs, configuration or the layout of repositories (the list of worktrees included) — never
 * the working tree, the index or the network — so that its answer stays the answer until something changes a repository (os/generation.ts). The leading
 * `-c <k>=<v>` and `-C <dir>` pairs are skipped. What this does not know is not a read.
 */
export function gitRead(args: readonly string[]): boolean {
  const i = subcommandAt(args);
  const sub = args[i];
  const rest = args.slice(i + 1);
  const positional = rest.filter((a) => !a.startsWith("-"));
  switch (sub) {
    case "rev-parse":
    case "show-ref":
    case "check-ref-format":
    case "merge-base":
    case "for-each-ref":
      return true;
    case "symbolic-ref":
      // `symbolic-ref <name> <ref>` writes.
      return positional.length <= 1 && !rest.some((a) => a === "-d" || a === "--delete");
    case "tag":
      return rest.some((a) => a === "--points-at" || a.startsWith("--points-at=") || a === "-l" || a === "--list");
    case "remote":
      return rest[0] === "get-url";
    case "worktree":
      // Only a git command, or a directory Jig removes (os/files.ts), changes the list; `add`, `remove` and `prune` do.
      return rest[0] === "list";
    case "config":
      return rest.some((a) => a === "--get" || a === "--get-all" || a === "--get-regexp");
    default:
      return false;
  }
}

/**
 * A profile's `verify.sh`, run by `bash` (os/process.ts `runProfileScript`): the one program besides the three above that Jig starts,
 * and the only way it starts it. Only a project's own script reaches it — a profile of its own, or its copy of a stock profile it
 * changed: every stock profile as jig ships it runs as its module (core/verify/profile-run.ts `runProfileOf`).
 */
export type ProfileScriptFn = (script: string, opts: ScriptOpts) => Promise<RunResult>;
export type { ScriptOpts };

export const runProfile: ProfileScriptFn = (script, opts) => runProfileScript(script, opts).finally(moved);

/**
 * A profile module's check command: the project's own toolchain (`dart`, `cargo`, `phpunit`), named by the check table of the
 * profile and not by Jig. The second program family besides the allow-list above, and started only by the profile modules of
 * core/verify: it is looked up on the PATH of the environment given (the run's, with the project's own directory first), its
 * output is kept as a profile script's is, and one that cannot be started answers 127 as a shell does.
 */
export const runCheckTool = (name: string, args: readonly string[], opts: ScriptOpts): Promise<RunResult> => runTool(name, args, opts).finally(moved);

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

export const runGateHook: GateHookFn = (path, opts) => runHook(path, opts).finally(moved);

/**
 * One check of the edit hook (core/editcheck): a tool of the project's own, started with its arguments in a directory, bounded
 * with its whole process tree and both outputs kept in one (os/process.ts `runToolBounded`). The third way a project's own
 * tool is started besides `runCheckTool`: it is stopped at a limit, which a verify run's tools are not.
 */
export const runBoundedTool = (name: string, args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>>; readonly tmpDir: string; readonly seconds: number }): Promise<HookResult> =>
  runToolBounded(name, args, opts).finally(moved);

/**
 * A command run through the environment a project's checks run in: the words of its prefix (`run.exec`, or what a detector
 * built: `docker compose exec -T -w <dir> <service>`) with `args` after them, split as bash's `read -r -a` splits them, no
 * shell. The prefix is the project's own choice of program, so it is not on the allow-list: `jig verify` starts it to ask
 * whether the environment answers and to end what a run left there (core/verify/runenv.ts). The edit hook asks the same two
 * through it, only where the prefix can start nothing (core/editcheck/container.ts), and runs its checks there with
 * `runBoundedTool`, the prefix's first word as the program.
 */
export type EnvironmentFn = (prefix: readonly string[], args: readonly string[], opts?: ExecOpts) => Promise<ExecResult>;

export const runInEnvironment: EnvironmentFn = (prefix, args, opts = {}) => {
  const [first, ...rest] = prefix;
  if (first === undefined || first === "") return Promise.reject(new JigError("failed", "exec: the environment has no command prefix"));
  moved();
  return runProgram(first, [...rest, ...args], { cwd: opts.cwd, env: opts.env, input: opts.input, timeoutMs: opts.timeoutMs }).finally(moved);
};
/**
 * The project's own `worktree.setup` command (`jig_bootstrap_setup`, scripts/lib/bootstrap.sh): the third family besides the
 * allow-list and the profiles, a line of the project's `.ai/config.yaml` run by `sh -c` in a new task worktree, its outputs
 * on Jig's stderr, bounded by `worktree.setup_timeout` with its whole process tree stopped at the limit (os/process.ts
 * `runBounded`). Started by core/task/bootstrap.ts and nothing else.
 */
export type { BoundedResult };
export function runProjectCommand(command: string, opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>>; readonly seconds: number }): Promise<BoundedResult> {
  return runBounded(command, opts).finally(moved);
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
 * Another Jig's launcher (`<root>/scripts/jig`), started by the Node that runs this one, with this process's
 * streams: the family besides the allow-list, the profiles, the gate hooks and the project's commands that only `jig
 * upgrade` starts, to hand a run to newer code (core/install/handoff.ts). `env` goes over this process's environment.
 * Resolves with that jig's exit status.
 */
export type HandToJigFn = (launcher: string, args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>> }) => Promise<number>;

export const handToJig: HandToJigFn = (launcher, args, opts) => {
  // The other jig decides which repository it is in from where it starts, as this one does: no location variables.
  const overlay: Record<string, string | undefined> = { ...opts.env };
  for (const name of GIT_LOCATION_ENV) overlay[name] = undefined;
  return runJigLauncher(launcher, args, { cwd: opts.cwd, env: overlay }).finally(moved);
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
  return osRunInstaller(shell, args, { cwd: opts.cwd, env: overlay }).finally(moved);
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

/**
 * Whether `git <args>` only looks — at the working tree, the index, the objects or the network — and changes no ref, no
 * configuration and no file: its answer is not remembered (the tree it reads is written by this process too), and it does
 * not make remembered answers stale. `status` may refresh the index's stat cache, which changes no answer. What this does
 * not know may change something.
 */
export function gitLooks(args: readonly string[]): boolean {
  const i = subcommandAt(args);
  const sub = args[i];
  const rest = args.slice(i + 1);
  switch (sub) {
    case "status":
    case "diff":
    case "diff-tree":
    case "ls-files":
    case "ls-tree":
    case "check-ignore":
    case "check-attr":
    case "cat-file":
    case "show":
    case "log":
    case "rev-list":
    case "ls-remote":
      return !rest.some((a) => a === "--output" || a.startsWith("--output="));
    case "hash-object":
      return !rest.includes("-w");
    case "merge-tree":
    case "commit-tree":
      // They add objects and nothing else: a merge worked out without a checkout, and a commit of a tree with no ref.
      return true;
    case "var":
    case "patch-id":
      // `var` prints an identity or a setting; `patch-id` hashes the patch it reads on stdin.
      return true;
    default:
      return false;
  }
}

/**
 * Whether `git <args>`, called with `opts`, only changes the throwaway index `opts.env` names in `GIT_INDEX_FILE` and adds
 * objects: it is then a look (`gitLooks`) — no ref, no configuration, no file of the tree and no index of a checkout is written. It
 * takes the caller's word (`opts.throwawayIndex`) and the variable together; of the commands only those that touch the index
 * and nothing else: `read-tree` without `-u` or `-m`, `add`, `rm` with `--cached`, `update-index`, `write-tree`.
 */
export function gitThrowaway(args: readonly string[], opts: ExecOpts): boolean {
  if (opts.throwawayIndex !== true) return false;
  const index = opts.env?.["GIT_INDEX_FILE"];
  if (index === undefined || index === "") return false;
  const i = subcommandAt(args);
  const rest = args.slice(i + 1);
  switch (args[i]) {
    case "add":
    case "update-index":
    case "write-tree":
      return true;
    case "rm": {
      const dashes = rest.indexOf("--");
      return (dashes < 0 ? rest : rest.slice(0, dashes)).includes("--cached");
    }
    case "read-tree":
      // `-u` and `-m` write the working tree; `--index-output` and `--prefix` aim elsewhere.
      return !rest.some((a) => /^-[a-z]*[um]/.test(a) || a.startsWith("--index-output") || a === "--aggressive" || a.startsWith("--exclude-per-directory"));
    default:
      return false;
  }
}

/**
 * The executor of one run (cli/run.ts): `base`, with the answer of every git read (`gitRead`) and of every forge read
 * (`forgeRead`) remembered for the rest of the run while the generation of the outside world stays where it was when the read
 * was asked (os/generation.ts). Within one command Jig asks the same few questions — where the checkout's top is, which
 * branch is checked out, whether origin exists, which tag a source stands on, whether the forge is signed in, what state a
 * pull request is in — tens of times, and every answer is a process, each of which costs a Windows user 50 to 100 ms (the
 * forge's, a round trip over the network too). A git call with input, an inherited terminal or a time limit is never
 * remembered; a forge call is, with no input or an empty one (what `net` gives to close stdin) and with any time limit, since
 * the budget left differs on every call and is no part of the question (two such calls in flight at once would share the
 * first one's budget; Jig asks the forge one call at a time). Only a forge answer that succeeded is kept: a failure
 * or a timeout may be gone on the next ask. A forge read moves nothing, a forge call that is not a read does, as does any
 * other program. The key holds the environment, which may carry a token: it is never printed or logged.
 *
 * At most `limit` git processes of the run are in flight at once (`gitParallelism()` unless given), the others wait their turn in
 * the order they were asked: a place is taken when the process is about to start and given back when it ends, however it ends.
 * A call that may write moves the generation when it is asked, before it waits for its place, and again when it ends.
 * A git call that is handed the terminal or has a time limit never waits (the limit would run while it queued, and a terminal
 * cannot be shared), and no other program waits. An answer asked twice at once is one call, which takes one place.
 */
export function runExec(base: ExecFn, limit: number = gitParallelism()): ExecFn {
  interface Entry {
    readonly at: number;
    readonly answer: Promise<ExecResult>;
  }
  const known = new Map<string, Entry>();
  let flying = 0;
  const waiting: Array<() => void> = [];
  const free = (): void => {
    // The place goes to the next in line as it is given back.
    const next = waiting.shift();
    if (next === undefined) flying--;
    else next();
  };
  const started = async (cmd: ExecCmd, args: readonly string[], opts: ExecOpts): Promise<ExecResult> => {
    if (cmd !== "git" || opts.inherit === true || opts.timeoutMs !== undefined) return base(cmd, args, opts);
    if (flying < limit) flying++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await base(cmd, args, opts);
    } finally {
      free();
    }
  };
  const memo: ExecFn = (cmd, args, opts = {}) => {
    if (cmd === "git" && !gitRead(args) && (gitLooks(args) || gitThrowaway(args, opts))) return started(cmd, args, opts);
    const forge = asksForge(cmd, args, opts);
    const gitRemembered = cmd === "git" && opts.input === undefined && opts.inherit !== true && opts.timeoutMs === undefined && gitRead(args);
    const forgeRemembered = forge && (opts.input === undefined || opts.input === "");
    const remember = gitRemembered || forgeRemembered;
    if (!remember) {
      if (forge) return started(cmd, args, opts);
      moved();
      return started(cmd, args, opts).finally(moved);
    }
    // `undefined` in env removes a variable, which JSON would drop and so confuse with inheriting it. The program is part of
    // the key, so a `gh` and a `glab` call, or either and a git one, never share an answer.
    const env = opts.env === undefined ? null : Object.entries(opts.env).map(([k, v]) => [k, v ?? null]);
    const key = JSON.stringify([cmd, args, opts.cwd ?? null, env]);
    const now = generation();
    const seen = known.get(key);
    if (seen !== undefined && seen.at === now) return seen.answer;
    const answer = started(cmd, args, opts);
    const entry: Entry = { at: now, answer };
    known.set(key, entry);
    const forget = (): void => {
      if (known.get(key) === entry) known.delete(key);
    };
    // A failure to start is not an answer to remember; of the forge's answers only a success is.
    answer.then(
      (r) => {
        if (cmd !== "git" && (r.code !== 0 || r.timedOut === true)) forget();
      },
      forget,
    );
    return answer;
  };
  runCaches.set(memo, new Map());
  return memo;
}

/** How many git processes a run starts at once: the cores, but no more than 8 (a Windows process costs more than it gains past that). */
export function gitParallelism(): number {
  return Math.max(1, Math.min(8, cpuCount()));
}

const runCaches = new WeakMap<ExecFn, Map<string, { readonly at: number; readonly value: Promise<unknown> }>>();

/**
 * A fact a run works out from git reads and files nobody but another program changes (a framework source's cleanliness),
 * remembered like a git read: for the run whose executor `runExec` made, while the generation has not moved. Any other
 * executor computes it every time.
 */
export function runFact<T>(exec: ExecFn, key: string, compute: () => Promise<T>): Promise<T> {
  const cache = runCaches.get(exec);
  if (cache === undefined) return compute();
  const now = generation();
  const seen = cache.get(key);
  if (seen !== undefined && seen.at === now) return seen.value as Promise<T>;
  // Asked again while it is being worked out, it is the same work: the promise is kept from the start, and dropped when the
  // work failed or the generation moved while it ran.
  const value = compute();
  const entry = { at: now, value };
  cache.set(key, entry);
  const drop = (): void => {
    if (cache.get(key) === entry) cache.delete(key);
  };
  value.then(() => (generation() === now ? undefined : drop()), drop);
  return value;
}

/**
 * `f` over `items`, all started at once, the answers in the order of the items. It waits for every item to finish before it
 * answers, and fails with the error of the first item by order — the one a loop in order would have met — so that what an item
 * cleans up after itself has been cleaned when the caller sees the failure. The run's limit on git processes (`runExec`) is what
 * bounds the work, not this. The work handed to it only reads — git's reads, looks and a throwaway index — and writes no file
 * another item reads: a write in one item would race the others' reads, and an answer they remembered while it waited for its
 * place would be taken for one asked after it.
 */
export async function inOrder<T, R>(items: readonly T[], f: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const settled = await Promise.allSettled(items.map(async (item, i) => f(item, i)));
  const answers: R[] = [];
  for (const s of settled) {
    if (s.status === "rejected") throw s.reason;
    answers.push(s.value);
  }
  return answers;
}

/**
 * Wait `seconds`, then count the outside world as moved (os/generation.ts): while this process waits, another — a second
 * Jig, the person's own git — may change a repository, so no git answer remembered before the wait is served after it.
 */
export async function waitSeconds(seconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  moved();
}

/** `kill -0 <pid>`: whether a process of that id exists. */
export function pidAlive(pid: number): boolean {
  return osPidAlive(pid);
}

/** Run `cleanup` when this process is told to stop, then exit 128 + N, `first` at once (os/process.ts onStop); returns the undo. */
export function onStop(cleanup: (signal: number) => Promise<void>, first?: (signal: number) => void): () => void {
  return osOnStop(cleanup, first);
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
