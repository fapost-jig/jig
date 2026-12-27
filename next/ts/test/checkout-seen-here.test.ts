// The `seen here:` lines of `jig status` (fapost-jig/jig#1057): the records that stop nobody, told apart from the task that holds the
// checkout, and never the report's own command (core/status/checkout.ts; adr-20260924-a-checkout-records-what-is-happening-in-it).
// Who holds it: checkout-held.test.ts. Through the core (convention-test-layers, layer 2), on the "git" base of promote-kit.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutLines } from "../src/core/status/checkout.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { promoteBase } from "./promote-kit.ts";

const base = promoteBase("git");
const T1 = "task_id: T-1\nclass: T1\nbranch: task/T-1\nbase_commit: 0000000000000000000000000000000000000000\ncreated_at: 2026-11-27\n";
const HELD = "checkout held by: task T-1; another task does not start here";

/** T-1 with `state` more in its state file and a record of `record` run a moment ago. */
async function project(t: TestCtx, state: string, record: string): Promise<string> {
  const dir = await base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `${T1}${state}`);
  writeFile(dir, ".ai/runtime/working/T-1", `command: ${record}\n`);
  return dir;
}

/** The two kinds of lines, their ages cut off, without the one that says whether sessions are named here. */
const lines = async (dir: string, session = ""): Promise<string[]> =>
  (await checkoutLines(coreCtx(dir, { env: { CLAUDE_CODE_SESSION_ID: session } }))).filter((l) => !l.startsWith("sessions:")).map((l) => l.replace(/, \d+s ago\)$/, ")"));

test("a session that only read the queue is seen here and holds nothing; a read does not hide who holds the checkout", async (t) => {
  // The last command of the task that holds the checkout was a read, and so was the other session's.
  const dir = await project(t, "status: active\n", "queue list");
  writeFile(dir, ".ai/runtime/working/reader", "command: queue list\n");
  assert.deepEqual(await lines(dir), [HELD, "seen here: another session (jig queue list)"]);
  // The reader itself is told of the holder, and not of itself.
  assert.deepEqual(await lines(dir, "reader"), [HELD]);
});

test("status says nothing of the task it is asked on once that task is paused or parked: its own record is this very command", async (t) => {
  assert.deepEqual(await lines(await project(t, "status: active\npaused: true\n", "status")), []);
  assert.deepEqual(await lines(await project(t, "status: ready\n", "status")), []);
});
