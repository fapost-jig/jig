// `jig task <verb> <id>` through the whole CLI (convention-test-layers, layer 3): a refused command leaves its `refusal` event in the
// metrics store, and says and exits what it said and exited anyway. The two ways a refusal reaches the command line are both here:
// thrown (`set`) and printed with a non-zero status (`land --json`). Which refusals are counted is test/metrics-marks.test.ts.
// And `--help` after an action prints its usage and runs nothing; whose usage it is is test/task-nested-help.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedClock } from "../../src/core/clock.ts";
import { readEvents } from "../../src/core/metrics/store.ts";
import { tmpDir } from "../helpers.ts";
import { commitAll, git, readFile, repoOnce, writeFile } from "../kit.ts";
import { has } from "../promote-kit.ts";
import { jig } from "../task-helpers.ts";

const project = repoOnce("scenario-task", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: in-progress\nbranch: main\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  return dir;
});

test("a refused jig task command is an event of the store, by the command's verb and code", async (t) => {
  const dir = project(t);
  const set = await jig(dir, ["task", "set", "T-1", "class", "T9"]);
  assert.equal(set.code, 1);
  assert.equal(set.out, "");
  assert.equal(set.err.split("\n").filter((l) => l !== "").length, 1, set.err);
  has(set.err, "jig: error: ");
  const land = await jig(dir, ["task", "land", "T-1", "--json"]);
  assert.equal(land.code, 1, land.err);
  has(land.out, '"error":{"code":');
  const events = readEvents({ root: dir, clock: fixedClock(0) }, "refusal");
  assert.deepEqual(events.map((e) => [e.task, e.data["verb"]]), [["T-1", "set"], ["T-1", "land"]]);
  assert.ok(events.every((e) => typeof e.data["code"] === "string" && e.data["code"] !== "" && typeof e.at === "string"));
});

test("--help after an action prints its usage with status 0 and leaves the task as it was", async (t) => {
  const dir = project(t);
  const before = readFile(dir, ".ai/workspace/tasks/T-1/state");
  for (const args of [["finding", "add"], ["finding", "set"], ["artifact", "write"], ["artifact", "append"], ["artifact", "read"], ["autopilot", "T-1", "start"], ["gate", "T-1", "approved"]]) {
    const r = await jig(dir, ["task", ...args, "--help"]);
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.err}`);
    assert.equal(r.err, "", args.join(" "));
    has(r.out, `usage: jig task ${args.join(" ").replace("T-1", "<id>")} `);
  }
  assert.equal(readFile(dir, ".ai/workspace/tasks/T-1/state"), before);
});
