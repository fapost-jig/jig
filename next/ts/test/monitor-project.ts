// Shared by the tests of what `jig monitor` gathers: a project with a task, a runtime's transcripts beside it, and one look at it.

import path from "node:path";
import type { JigCtx } from "../src/core/context.ts";
import type { ExecFn, ExecResult } from "../src/core/exec.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import { Collector } from "../src/core/monitor/collect.ts";
import type { MonitorOpts } from "../src/core/monitor/collect.ts";
import type { Snapshot } from "../src/core/monitor/snapshot.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, configDir, iso, touch } from "./metrics-helpers.ts";
import type { Transcripts } from "./metrics-helpers.ts";
import { bash } from "./monitor-helpers.ts";

const project = repoOnce("monitor-collect", (t) => {
  const dir = tmpDir(t);
  // Without the hooks git puts there as examples: they were half of the files to copy for each test.
  git(dir, "init", "-q", "--template=", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\nclaude-config/\n.ai/config.local.yaml\n");
  commitAll(dir, "init");
  git(dir, "checkout", "-q", "-b", "task/T-1");
  writeFile(dir, "a.txt", "a\n");
  commitAll(dir, "one file");
  writeFile(dir, "b.txt", "b\n");
  return dir;
});

/** A task in its implement stage with a run on, taken by the session sess-1. */
export function begin(dir: string, id: string, branch: string): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T2\nstatus: active\nbranch: ${branch}\nbase_branch: main\nautopilot: on\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/autopilot`, `${iso(0)}\tstart\tattended\n${iso(0)}\tstage\tanalyze\n${iso(60)}\tstage\timplement\n`);
  writeFile(dir, `.ai/runtime/taken/${id}/sess-1`, `checkout: ${dir}\ncommand: task autopilot ${id} stage implement secret-word\n`);
  touch(path.join(dir, ".ai/runtime/taken", id, "sess-1"), 100);
}

/** What git said of the project by what it was asked, the root of the copy left out of both. */
const answers = new Map<string, Promise<ExecResult>>();
const ROOT = "\0root\0";

/** Git over the copy at `root`, asked once in a process for all the copies: each is as `project` made it. */
const askedOnce = (root: string) => (inner: ExecFn): ExecFn => async (cmd, args, opts) => {
  const names = [...new Set([paths.toOs(root).replaceAll("\\", "/"), paths.toOs(root), root])];
  const key = [cmd, ...args].map((a) => names.reduce((x, n) => x.replaceAll(n, ROOT), a)).join("\n");
  const first = answers.get(key) ?? inner(cmd, args, opts).then((r) => ({ ...r, stdout: Buffer.from(names.reduce((x, n) => x.replaceAll(n, ROOT), r.stdout.toString("utf8"))) }));
  answers.set(key, first);
  const r = await first;
  return { ...r, stdout: Buffer.from(r.stdout.toString("utf8").replaceAll(ROOT, names[0] as string)) };
};

/** A project with the task T-1, looked at as the command does, `now` seconds after T0. */
export class Looker {
  now = 180;
  /** The clock goes on by a second each time it is asked. */
  ticks = false;
  readonly root: string;
  readonly tr: Transcripts;
  private c: Collector | undefined;
  private opts: Partial<MonitorOpts>;
  private readonly wrapExec: ((inner: ExecFn) => ExecFn) | undefined;

  constructor(t: TestCtx, opts: Partial<MonitorOpts> = {}, still = false) {
    // In the internal form (core/os/paths.ts), as the command has it and as a run of the checks records it: on Windows a temporary
    // directory is not named so.
    this.root = paths.fromOs(project(t));
    begin(this.root, "T-1", "task/T-1");
    // The files of the task are older than what its agents do.
    for (const name of ["a.txt", "b.txt"]) touch(path.join(this.root, name), 0);
    this.tr = configDir(this.root);
    this.opts = opts;
    this.wrapExec = still ? askedOnce(this.root) : undefined;
  }

  /** Another one at the same project, asked for one task, or for all of them. */
  named(task: string | undefined): Looker {
    const l = Object.assign(Object.create(Looker.prototype) as Looker, this);
    l.c = undefined;
    l.opts = { ...this.opts, task };
    return l;
  }

  look(): Promise<Snapshot> {
    const ctx: JigCtx = { ...coreCtx(this.root, { env: { CLAUDE_CONFIG_DIR: this.tr.config }, ...(this.wrapExec === undefined ? {} : { wrapExec: this.wrapExec }) }), clock: { epoch: () => T0 + (this.ticks ? this.now++ : this.now) } };
    this.c ??= new Collector(ctx, { steps: 10, cpu: () => undefined, ...this.opts });
    return this.c.look();
  }
}

/** One whose files and branches the test leaves as they are: git, the most of what a look costs, is asked for the first of them alone. */
export const still = (t: TestCtx, opts: Partial<MonitorOpts> = {}): Looker => new Looker(t, opts, true);

export const mark = (at: number, id: string): string => bash(at, id, "jig task autopilot T-1 stage implement", "Marks the stage");
/** What NOW says of everybody: `<who> <in all> <known by> / <for how long> <what they do>`, or in one part what there is of it. */
export const says = (s: Snapshot): string[] =>
  s.active.map((a) => {
    const o = a.operation;
    const does = o === undefined ? "" : `${o.seconds}s ${o.text}${o.more > 0 ? ` +${o.more} more` : ""}${o.background > 0 ? ` +${o.background} in background` : ""}`;
    return `${a.who} ${a.what === "" && o !== undefined ? does : [`${a.seconds}s ${a.what}`, does].filter((x) => x !== "").join(" / ")}`;
  });

/** What `jig verify` leaves when it ends. */
export const verified = (l: Looker, at: number, result: string, tests: { passed: number; failed: number } | undefined, more: Record<string, unknown> = {}): void =>
  void recordLines({ ...coreCtx(l.root), clock: { epoch: () => T0 + at } }, [{ kind: "verify_run", fields: { task: "T-1", result, code: 0, seconds: 90, tests_passed: tests?.passed ?? null, tests_failed: tests?.failed ?? null, ...more } }]);
