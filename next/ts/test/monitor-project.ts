// Shared by the tests of what `jig monitor` gathers: a project with a task, a runtime's transcripts beside it, and one look at it.

import path from "node:path";
import type { JigCtx } from "../src/core/context.ts";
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
  git(dir, "init", "-q", "-b", "main", ".");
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

/** A project with the task T-1, looked at as the command does, `now` seconds after T0. */
export class Looker {
  now = 180;
  readonly root: string;
  readonly tr: Transcripts;
  private c: Collector | undefined;
  private opts: Partial<MonitorOpts>;

  constructor(t: TestCtx, opts: Partial<MonitorOpts> = {}) {
    // In the internal form (core/os/paths.ts), as the command has it and as a run of the checks records it: on Windows a temporary
    // directory is not named so.
    this.root = paths.fromOs(project(t));
    begin(this.root, "T-1", "task/T-1");
    this.tr = configDir(this.root);
    this.opts = opts;
  }

  /** Another one at the same project, asked for one task, or for all of them. */
  named(task: string | undefined): Looker {
    const l = Object.assign(Object.create(Looker.prototype) as Looker, this);
    l.c = undefined;
    l.opts = { ...this.opts, task };
    return l;
  }

  look(): Promise<Snapshot> {
    const ctx: JigCtx = { ...coreCtx(this.root, { env: { CLAUDE_CONFIG_DIR: this.tr.config } }), clock: { epoch: () => T0 + this.now } };
    this.c ??= new Collector(ctx, { steps: 10, cpu: () => undefined, ...this.opts });
    return this.c.look();
  }
}

export const mark = (at: number, id: string): string => bash(at, id, "jig task autopilot T-1 stage implement", "Marks the stage");
/** What NOW says, a line for each thing that goes on. */
export const says = (s: Snapshot): string[] => s.active.map((a) => `${a.who} ${a.seconds}s ${a.test ? "test: " : ""}${a.text}`);
