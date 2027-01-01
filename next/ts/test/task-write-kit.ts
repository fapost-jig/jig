// What the tests of the writes of a task's files share (task-write-*.test.ts): a project with T-1, its lock held by the test
// itself, and the words a command refuses and warns with.

import fs from "node:fs";
import path from "node:path";
import { paths } from "../src/core/os/paths.ts";
import { lockFile } from "../src/core/os/sqlite.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

export const DIR = ".ai/workspace/tasks/T-1";
export const STATE = `${DIR}/state`;
export const FINDINGS = `${DIR}/findings`;
export const QUEUE = ".ai/runtime/queue";
export const REQUEST = "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n";

export const quiet = (): void => undefined;

/** T-1 live on `main`, one committed file, and a clean tree. */
export const project = repoOnce("task-write", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, "sample", "base\n");
  commitAll(dir, "base");
  writeFile(dir, STATE, "task_id: T-1\nstatus: active\nclass: T2\nbranch: main\ncreated_at: 2026-11-27\n");
  writeFile(dir, `${DIR}/task.md`, "# T-1\n\n## Goal\n\nG.\n");
  return dir;
});

/** A run over `dir` that does not wait long for a lock another holds. */
export const impatient = (dir: string, o: CoreCtxOpts = {}): CoreCtx & { lockWaitMs: number } => ({ ...coreCtx(dir, o), lockWaitMs: 50 });

/**
 * The test takes the lock of T-1 as another command would; what gives it back. The test calls it before it ends: the hooks of a
 * test run in the order they were added, so its folder is removed first, and Windows does not remove a file held open.
 */
export function hold(t: TestCtx, dir: string): () => void {
  const lock = lockFile(paths.fromOs(path.join(dir, DIR, ".write.lock")), 0);
  if (lock.state !== "taken") throw new Error(`the lock of T-1 is ${lock.state}`);
  let held = true;
  const release = (): void => {
    if (held) lock.release();
    held = false;
  };
  t.after(release);
  return release;
}

/** A run in which <second> happens once, the first time the clock is read: after a command's first look, before it writes. */
export function atClock(dir: string, second: () => void): CoreCtx {
  const ctx = coreCtx(dir);
  let done = false;
  return {
    ...ctx,
    clock: {
      epoch: () => {
        if (!done) {
          done = true;
          second();
        }
        return ctx.clock.epoch();
      },
    },
  };
}

/** A run in which <second> happens once, before the <nth> git call whose arguments hold <match>. */
export function atGit(dir: string, match: string, second: () => void, nth = 1): CoreCtx {
  let seen = 0;
  return coreCtx(dir, {
    wrapExec: (inner) => (cmd, args, opts) => {
      if (cmd === "git" && args.join(" ").includes(match) && ++seen === nth) second();
      return inner(cmd, args, opts);
    },
  });
}

/** Another writer's line, added to a file of T-1 as it stands on disk. */
export const addLine = (dir: string, rel: string, line: string): void => fs.appendFileSync(path.join(dir, rel), line);

export const lockPath = (dir: string): string => paths.join(paths.fromOs(dir), DIR, ".write.lock");

export const busy = (dir: string, command: string): string =>
  `${command}: another jig command has been writing to task T-1 for 2 seconds; this write was not made. Run the command again; if it goes on, end the stopped jig process that holds ${lockPath(dir)} (lsof ${lockPath(dir)} names it)`;

export const unlocked = (dir: string): string =>
  `wrote task T-1 without its lock (another jig command has held ${lockPath(dir)} for 2 seconds): if another jig command was writing it just then, one of the two writes may be lost`;

export const text = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");

export const ledgerLine = (id: string, severity: string, status: string, summary: string): string => `${id}\t${severity}\t${status}\t-\t${summary}\t2026-11-27\t\t\t\n`;
