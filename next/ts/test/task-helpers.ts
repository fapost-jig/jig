// Shared by the task-*.test.ts files that drive `jig task` end to end: a project in a real git repository and the command
// line run in-process, with the real git and a forge (`gh`, `glab`) answered from a table the test gives. Running the
// port in-process instead of through its launcher keeps a scenario at the cost of its git calls, not of a Node start.

import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { PINNED_NOW, execWith, git, readFile, writeFile } from "./kit.ts";
import type { Forge, TestCtx } from "./kit.ts";
import { makeProject, packageRoot, tmpDir } from "./helpers.ts";

export interface Result {
  code: number;
  out: string;
  err: string;
}

// The fake forge, the git environment and the process runner live in kit.ts, which does not reach the dispatcher; they are
// re-exported here for the files that take them from this module.
export { PINNED_NOW, execWith, forge, gitEnv, git, readFile, writeFile } from "./kit.ts";
export type { Forge, ForgeAnswer, ForgeRule, TestCtx } from "./kit.ts";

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
