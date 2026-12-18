// Shared by the task-*.test.ts files that drive `jig task` end to end: a project in a real git repository and the command
// line run in-process, with the real git and a forge (`gh`, `glab`) answered from a table the test gives. Running the
// port in-process instead of through its launcher keeps a scenario at the cost of its git calls, not of a Node start.

import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import { exec as realExec } from "../src/core/exec.ts";
import type { ExecCmd, ExecFn, ExecResult } from "../src/core/exec.ts";
import { NO_GIT_MAINTENANCE, cleanEnv, makeProject, packageRoot, proc, tmpDir } from "./helpers.ts";

export interface Result {
  code: number;
  out: string;
  err: string;
}

/** One answer of the fake forge: what the program prints and how it exits. */
export interface ForgeAnswer {
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

/**
 * A fake `gh` / `glab`: each call is matched by the first rule whose `match` the argv (joined by spaces) contains, and
 * answered by it; a call no rule matches is a test failure, so a scenario names every forge call it expects.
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
      if (rule === undefined) return Promise.reject(new Error(`fake forge: unexpected ${cmd} call: ${line}`));
      return Promise.resolve(result(typeof rule.answer === "function" ? rule.answer(args) : rule.answer));
    }
    if (cmd !== "git") return Promise.reject(new Error(`task tests: unexpected ${cmd} call: ${args.join(" ")}`));
    return realExec(cmd, args, { ...opts, env: { ...gitEnv(home), ...(opts.env ?? {}) } });
  };
}

/** The `JIG_NOW` every in-process run is pinned to (seconds since the epoch). */
export const PINNED_NOW = "1795788180";

export interface JigOpts {
  readonly env?: Record<string, string>;
  readonly stdin?: string;
  readonly forge?: Forge;
  /** Wraps the process runner (real git, fake forge) the run gets: to record its calls, or answer or change one before it. */
  readonly wrapExec?: (inner: ExecFn) => ExecFn;
  /** Where the CLI's entry sits, for a run that must not find the framework checkout above it; the package's own by default. */
  readonly entryDir?: string;
  /** Collects stdout as the bytes written, text and bytes in order; `out` of the result stays the text. */
  readonly outBytes?: Buffer[];
}

/** Runs `jig <argv>` in-process in `cwd`, with HOME at `cwd` and the clock pinned unless `env` says otherwise. */
export function jig(cwd: string, argv: readonly string[], o: JigOpts = {}): Promise<Result> {
  let out = "";
  let err = "";
  const home = o.env?.HOME ?? cwd;
  const bytes = o.outBytes;
  const exec = execWith(home, o.forge);
  return run({
    argv,
    env: { HOME: home, JIG_NOW: PINNED_NOW, ...o.env },
    cwd,
    entryDir: o.entryDir ?? path.join(packageRoot, "src", "cli"),
    exec: o.wrapExec === undefined ? exec : o.wrapExec(exec),
    io: {
      out: (t) => {
        out += t;
        bytes?.push(Buffer.from(t, "utf8"));
      },
      ...(bytes === undefined ? {} : { outBytes: (b: Uint8Array) => void bytes.push(Buffer.from(b)) }),
      err: (t) => (err += t),
    },
    stdin: () => Promise.resolve(o.stdin ?? ""),
  }).then((code) => ({ code, out, err }));
}

/** `jig task <args>`. */
export const jigTask = (cwd: string, args: readonly string[], o: JigOpts = {}): Promise<Result> => jig(cwd, ["task", ...args], o);

/** A command that must succeed; its stdout. */
export async function ok(cwd: string, argv: readonly string[], o: JigOpts = {}): Promise<string> {
  const r = await jig(cwd, argv, o);
  if (r.code !== 0) throw new Error(`jig ${argv.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
  return r.out;
}

export function git(dir: string, ...args: string[]): string {
  const r = proc("git", args, { cwd: dir, env: cleanEnv(gitEnv(dir)) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/**
 * A project in a git repository on `main`, its config and ignore rules committed, so the tree is clean: what `jig init`
 * leaves for the bash tests' `task_setup_clean`, without the framework copy no task command reads.
 */
export function taskProject(t: { after(fn: () => void): void }, config = "git.base_branch: main\n"): string {
  const dir = makeProject(tmpDir(t), config);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "config");
  return dir;
}

export const taskDir = (dir: string, id: string): string => path.join(dir, ".ai", "workspace", "tasks", id);

export function writeFile(dir: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

export const readFile = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");

/** The task's state file. */
export const state = (dir: string, id: string): string => fs.readFileSync(path.join(taskDir(dir, id), "state"), "utf8");

/** The value of `key` in the task's state, or undefined when no line sets it. */
export function stateValue(dir: string, id: string, key: string): string | undefined {
  const line = state(dir, id)
    .split("\n")
    .find((l) => l.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim();
}

/**
 * Acknowledge, at `implement`, every document `jig context guard --task <id> --stage implement` owes now, as an agent that
 * read them would: `status ready` refuses a task filed under the context check while one is owed
 * (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds), and a test of another gate reads them as read.
 */
export async function ackContext(dir: string, id: string): Promise<void> {
  const pending = await jig(dir, ["context", "pending", "--task", id, "--stage", "implement"]);
  if (pending.code !== 0) throw new Error(`jig context pending exited ${pending.code}: ${pending.err}`);
  if (pending.out.trim() === "") return;
  await ok(dir, ["context", "acknowledge", "--task", id, "--stage", "implement", "--files", "-"], { stdin: pending.out });
}

/** File a task and start it on its own branch (`task_started` of the bash tests). */
export async function started(dir: string, id: string, ...newArgs: string[]): Promise<void> {
  await ok(dir, ["task", "new", id, ...newArgs]);
  await ok(dir, ["task", "start", id]);
}

/** Append a line to the clone's own settings (`.ai/config.local.yaml`). */
export function localConfig(dir: string, line: string): void {
  fs.appendFileSync(path.join(dir, ".ai", "config.local.yaml"), `${line}\n`);
}

/** A test's `t`: what the helpers need of it. */
export type TestCtx = { after(fn: () => void): void };

/** A project with T-1 filed with `newArgs` (and a goal) and started (`route_task` of the bash tests). */
export async function routeTask(t: TestCtx, ...newArgs: string[]): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--goal", "The goal.", ...newArgs]);
  await ok(dir, ["task", "start", "T-1"]);
  return dir;
}

/** A design.md in the task's workspace (`route_design`). */
export const design = (dir: string, id = "T-1", text = "# design\n\nthe answer\n"): void => writeFile(dir, `.ai/workspace/tasks/${id}/design.md`, text);

/** The journal of the task's autopilot run. */
export const journal = (dir: string, id = "T-1"): string => readFile(dir, `.ai/workspace/tasks/${id}/autopilot`);

/** `jig task autopilot <args>`. */
export const ap = (dir: string, ...args: string[]): ReturnType<typeof jigTask> => jigTask(dir, ["autopilot", ...args]);

/** The clone runs unattended. */
export const unattended = (dir: string): void => localConfig(dir, "autopilot.unattended: true");
