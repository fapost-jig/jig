// `jig task artifacts <id>`, the text report: which documents of the workspace are there, which inputs each stage of the
// task's route has, what a conversation claim (`--provided`) does and does not prove, and why a claim or a class is
// refused. Presence is reported, never approval: the state is untouched.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on ADR-0030 (every route ends in
// consolidation) and the SDD task contract (presence and claims do not prove approval, quality or completion). The JSON
// form and `task artifact` are tested with the artifact commands.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jigTask, ok, state, taskDir } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { both, nestedProject } from "./task-worktree-helpers.ts";

/** `sdd_task_setup`: a clean project with the T3 task `scoped` filed. */
async function setup(t: { after(fn: () => void): void }): Promise<string> {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "scoped", "--class", "T3"]);
  return dir;
}

const artifacts = (dir: string, ...args: string[]): Promise<Result> => jigTask(dir, ["artifacts", "scoped", ...args]);

test("a T3 design on disk makes its stage's inputs available but never approves it or changes the state", async (t) => {
  const dir = await setup(t);
  const before = state(dir, "scoped");
  fs.writeFileSync(path.join(taskDir(dir, "scoped"), "design.md"), "design\n");

  const r = await artifacts(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("implement: inputs-available; inputs: task design"), r.out);
  assert.ok(r.out.includes("unassessed: human design approval"), r.out);
  assert.ok(r.out.includes("consolidate: needs-input"), r.out);
  assert.equal(state(dir, "scoped"), before);
  assert.ok(!r.out.includes("status: ready"), r.out);
});

test("a conversation claim stands in for a document at every class, without writing one; T4's design still needs its inputs", async (t) => {
  const dir = await setup(t);
  // Start from the bottom, so every set below raises the class.
  await ok(dir, ["task", "set", "scoped", "class", "T0", "--reason", "fixture"]);
  for (const cls of ["T0", "T1", "T2", "T3", "T4"]) {
    await ok(dir, ["task", "set", "scoped", "class", cls]);
    const r = await artifacts(dir, "--provided", "discovery,spec,alternatives,design,plan,verification");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(`class: ${cls}`), r.out);
    assert.ok(!r.out.includes("needs-input"), r.out);
    assert.ok(r.out.includes("provided-claim"), r.out);
    assert.ok(!fs.existsSync(path.join(taskDir(dir, "scoped"), "design.md")));
    // ADR-0030: every class's route ends in consolidate; T0/T1/T2 take their knowledge-decision input from task (and plan
    // for T2), both satisfied here (task.md always exists; plan is a provided claim).
    if (cls === "T0" || cls === "T1") assert.ok(r.out.includes("consolidate: inputs-available; inputs: task"), r.out);
    if (cls === "T2") assert.ok(r.out.includes("consolidate: inputs-available; inputs: task plan"), r.out);
  }
  await ok(dir, ["task", "set", "scoped", "class", "T4"]);
  let r = await artifacts(dir);
  assert.ok(r.out.includes("design: needs-input; inputs: task spec alternatives"), r.out);
  assert.ok(r.out.includes("unassessed: implementation and independent reviewer"), r.out);
  await ok(dir, ["task", "set", "scoped", "class", "T0", "--reason", "fixture"]);
  r = await artifacts(dir);
  assert.ok(!r.out.includes("needs-input"), r.out);
});

test(
  "an empty document and a link out of the workspace are unavailable; a link inside it is present",
  { skip: process.platform === "win32" ? "makes symbolic links, which the Windows run is not held to" : false },
  async (t) => {
    const dir = await setup(t);
    const root = taskDir(dir, "scoped");
    fs.writeFileSync(path.join(root, "design.md"), "");
    let r = await artifacts(dir);
    assert.ok(r.out.includes("design         unavailable (empty)"), r.out);

    fs.rmSync(path.join(root, "design.md"));
    fs.writeFileSync(path.join(dir, "external.md"), "external\n");
    fs.symlinkSync(path.join(dir, "external.md"), path.join(root, "design.md"));
    r = await artifacts(dir);
    assert.ok(r.out.includes("design         unavailable (outside workspace)"), r.out);

    fs.rmSync(path.join(root, "design.md"));
    fs.writeFileSync(path.join(root, "notes.md"), "internal\n");
    fs.symlinkSync("notes.md", path.join(root, "design.md"));
    r = await artifacts(dir);
    assert.ok(r.out.includes("design         present"), r.out);
  },
);

test("a malformed, unknown or repeated claim, a task with no class and an unknown task are refused", async (t) => {
  const dir = await setup(t);
  // `task` is writable by `jig task artifact` but deliberately not a valid claim here: they are separate predicates.
  for (const provided of ["", ",design", "design,", "design,,spec", "approval", "implementation", "design,design", "task"]) {
    const r = await artifacts(dir, "--provided", provided);
    assert.equal(r.code, 1, provided);
    assert.ok(both(r).includes("task artifacts:"), both(r));
  }
  let r = await artifacts(dir, "--provided", "task");
  assert.ok(both(r).includes("unknown provided kind: task"), both(r));
  r = await artifacts(dir, "--provided");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("requires a value"), both(r));
  r = await artifacts(dir, "--provided", "design", "--provided", "spec");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("duplicate --provided"), both(r));

  await ok(dir, ["task", "new", "no-class"]);
  r = await jigTask(dir, ["artifacts", "no-class"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("invalid or missing class"), both(r));
  r = await jigTask(dir, ["artifacts", "unknown"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("unknown task"), both(r));
});
