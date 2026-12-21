// `status ready`'s context check (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) in the sign-off: its
// refusal comes before the project's ready hook, and the key it reads, `context_guard`, is written only when a task is filed.
// Through the core (convention-test-layers, layer 2); the check itself is context-ready-gate.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { addTest, project, ready, setTask, stateValue } from "./context-ready-kit.ts";

const t1 = project({ cls: "T1" });

test("the context refusal comes before the project's ready hook, which does not run", async (t) => {
  const dir = await t1(t);
  const marker = path.join(dir, "hook-ran");
  writeFile(dir, ".ai/hooks/check.sh", `#!/usr/bin/env bash\ntouch "${marker}"\nexit 0\n`);
  fs.chmodSync(path.join(dir, ".ai/hooks/check.sh"), 0o755);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "hooks.ready: [.ai/hooks/check.sh]\n");
  addTest(dir);
  assert.match((await ready(dir)).refused, /^task set: context:/);
  assert.equal(fs.existsSync(marker), false);
});

test("task set cannot write context_guard", async (t) => {
  const dir = await t1(t);
  assert.match((await setTask(dir, "context_guard", "x")).refused, /not writable: context_guard/);
  assert.equal(stateValue(dir, "context_guard"), "required");
});
