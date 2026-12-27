// What the tests of `jig task park` share (park-landed-by-hand.test.ts, park-refused.test.ts): a task taken back from parking for a
// fix, on the staging histories of promote-kit.ts, and the answers the tests read of it.

import assert from "node:assert/strict";
import { parkedRead } from "../src/core/staging/parked.ts";
import { taskPark } from "../src/core/task/park.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { Hist, promoteBase, refusal, stateOf } from "./promote-kit.ts";

export const quiet = (): void => undefined;
export const RESUMED = "park_resumed_at: 2026-11-27T10:00:00Z\n";
const base = promoteBase("git");

/** T-1 ready on task/T-1, checked out, worked here and taken back for a fix; its first commit is on staging already. */
export async function takenBack(t: TestCtx, history?: Hist): Promise<string> {
  const dir = await base(t);
  history?.apply(dir);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T1\nstatus: ready\nbranch: task/T-1\nbase_commit: ${git(dir, "rev-parse", "main").trim()}\n${RESUMED}created_at: 2026-11-27\n`);
  writeFile(dir, ".ai/workspace/tasks/T-2/state", "task_id: T-2\nclass: T1\nstatus: active\ncreated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/T-2/task.md", "# T-2\n\n## Goal\n\nDo it.\n");
  writeFile(dir, ".ai/runtime/working/T-1", "command: verify\n");
  return dir;
}

export const fix = (): Hist => new Hist().commit("task/T-1", "Fix T-1", { "fix.txt": "fixed\n" });
export const reason = async (dir: string): Promise<string | undefined> => (await parkedRead(coreCtx(dir), ["T-1"])).get("T-1")?.reason;
export const park = (dir: string): Promise<string> => taskPark(coreCtx(dir), ["T-1"], quiet);
export const busy = async (dir: string): Promise<string> => (await refusal(taskStart(coreCtx(dir), ["T-2"], quiet))).message;

/** The refusal of `jig task park T-1`, the state found as it was. */
export async function refused(dir: string): Promise<string> {
  const before = stateOf(dir, "T-1");
  const e = await refusal(park(dir));
  assert.equal(stateOf(dir, "T-1"), before, "a refused park changed the state");
  return e.message;
}
