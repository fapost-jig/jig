// What `jig status` says of the checkout (fapost-jig/jig#1057): `checkout held by:` exactly when `jig task start` of another task
// refuses for it (core/status/checkout.ts over core/checkout/held.ts;
// adr-20260924-a-checkout-records-what-is-happening-in-it). The records that stop nobody: checkout-seen-here.test.ts. Through the core (convention-test-layers, layer 2), on the "git" base
// of promote-kit.ts: the staging flow, T-1 with its work on staging, its branch checked out.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutLines } from "../src/core/status/checkout.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { configSet, has, promoteBase, refusal } from "./promote-kit.ts";

const base = promoteBase("git");
const T1 = "task_id: T-1\nclass: T1\nbranch: task/T-1\nbase_commit: 0000000000000000000000000000000000000000\ncreated_at: 2026-11-27\n";
const HELD = "checkout held by: task T-1; another task does not start here";

/** T-1 with `state` more in its state file and a record of work a moment ago; T-2 filed. */
async function project(t: TestCtx, state: string): Promise<string> {
  const dir = await base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `${T1}${state}`);
  writeFile(dir, ".ai/workspace/tasks/T-2/state", "task_id: T-2\nclass: T1\nstatus: active\ncreated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/T-2/task.md", "# T-2\n\n## Goal\n\nDo it.\n");
  writeFile(dir, ".ai/runtime/working/T-1", "command: verify\n");
  return dir;
}

const CASES: ReadonlyArray<readonly [name: string, state: string, held: boolean, also?: (dir: string) => void]> = [
  ["a task being worked on", "status: active\n", true],
  ["a task that is ready and not on staging", "status: ready\nbase_branch: epic/x\n", true],
  ["a task taken back from parking", "status: ready\npark_resumed_at: 2026-11-27T10:00:00Z\n", true],
  ["a parked task", "status: ready\n", false],
  ["a paused task", "status: active\npaused: true\n", false],
  ["a closed task", "status: consolidated\n", false],
  ["a checkout on another branch", "status: active\n", false, (dir) => void git(dir, "switch", "-q", "main")],
  [
    "a project that works on one branch",
    "status: active\n",
    false,
    (dir) => {
      configSet(dir, "git.branch_per_task", "false");
      git(dir, "commit", "-q", "-am", "one branch");
    },
  ],
];

for (const [name, state, held, also] of CASES) {
  test(`status says the checkout is held exactly when a start of another task refuses for it: ${name}`, async (t) => {
    const dir = await project(t, state);
    also?.(dir);
    const said = await checkoutLines(coreCtx(dir));
    assert.equal(said.includes(HELD), held, said.join("\n"));
    if (held) has((await refusal(taskStart(coreCtx(dir), ["T-2"], () => undefined))).message, "this checkout is in use: task T-1");
    else await taskStart(coreCtx(dir), ["T-2"], () => undefined);
  });
}
