// A write made between a command's first look at a task and its own write stays (core/storage/taskchange.ts): a finding, a key
// of the state, a document.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { taskArtifact } from "../src/core/task/artifact.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { taskSet } from "../src/core/task/set.ts";
import { DIR, FINDINGS, STATE, addLine, atClock, busy, hold, impatient, ledgerLine, project, quiet, text } from "./task-write-kit.ts";

test("finding add keeps a finding written while it was preparing its own, and numbers after it", async (t) => {
  const dir = project(t);
  const ctx = atClock(dir, () => addLine(dir, FINDINGS, ledgerLine("F1", "P0", "open", "the other one")));
  let out = "";
  await taskFinding(ctx, ["add", "T-1", "--severity", "P2", "--where", "-", "--summary", "mine"], (s) => (out += s), quiet);
  assert.equal(out, "F2\n");
  assert.deepEqual(text(dir, FINDINGS).split("\n").map((l) => l.split("\t")[4]), ["the other one", "mine", undefined]);
});

test("task set keeps a key another write set while it ran", async (t) => {
  const dir = project(t);
  await taskSet(atClock(dir, () => addLine(dir, STATE, "domains: other\n")), ["T-1", "route_depth", "lean"], quiet);
  assert.match(text(dir, STATE), /^route_depth: lean$/m);
  assert.match(text(dir, STATE), /^domains: other$/m);
});

const artifact = (ctx: ReturnType<typeof impatient>, dir: string, mode: string, body: string): Promise<void> =>
  taskArtifact({ project: async () => ctx, cwd: dir, stdin: async () => Buffer.from(body), out: quiet, err: quiet }, [mode, "T-1", "plan"]);

test("artifact append does not roll back a key set while it ran", async (t) => {
  const dir = project(t);
  const ctx = atClock(dir, () => addLine(dir, STATE, "domains: other\n"));
  await taskArtifact({ project: async () => ctx, cwd: dir, stdin: async () => Buffer.from("more\n"), out: quiet, err: quiet }, ["append", "T-1", "plan"]);
  assert.match(text(dir, STATE), /^domains: other$/m);
  assert.equal(text(dir, `${DIR}/plan.md`), "more\n");
});

test("artifact write and append take the task's lock: while another holds it they refuse and the document stays", async (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, DIR, "plan.md"), "first\n");
  const release = hold(t, dir);
  for (const mode of ["write", "append"]) {
    await assert.rejects(artifact(impatient(dir), dir, mode, "second\n"), (e) => e instanceof JigError && e.code === "write-busy" && e.message === busy(dir, `task artifact ${mode}`));
  }
  assert.equal(text(dir, `${DIR}/plan.md`), "first\n");
  release();
  await artifact(impatient(dir), dir, "append", "second\n");
  assert.equal(text(dir, `${DIR}/plan.md`), "first\nsecond\n");
});
