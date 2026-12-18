// `status ready` waits for the knowledge the task's change binds (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds):
// what `jig context guard --task <id> --stage implement` tracks for the task's own change, in the checkout that holds its
// branch, must be acknowledged at some stage, or a task filed with `context_guard: required` (T1-T4) is refused. A T0 task,
// and one filed before the check, are warned; a branch checked out nowhere skips the check with a warning; a project with
// nothing to read says nothing. The mechanism, `diffAcknowledgements` (core/context/diff.ts), keeps each acknowledgement's
// stage for a policy that needs it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diffAcknowledgements } from "../src/core/context/diff.ts";
import { jigCtx } from "./config-helpers.ts";
import { context, jigRepo, put, rawDoc } from "./context-project-helpers.ts";
import { git, jig, jigTask, ok, state, stateValue, taskProject, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

const TESTS_DOC = ".ai/knowledge/conventions/tests.md";

/** A project whose knowledge has the three globals and a convention bound to `tests/**`, committed; T-1 filed at `cls`. */
async function project(t: TestCtx, cls: string, start: "here" | "worktree" | "no" = "here"): Promise<{ dir: string; wt: string }> {
  const dir = jigRepo(t);
  rawDoc(dir, "conventions/tests.md", "id: convention-tests", "type: convention", "status: active", "paths:", '  - "tests/**"');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a convention for tests");
  await ok(dir, ["task", "new", "T-1", "--class", cls]);
  if (start === "no") return { dir, wt: dir };
  if (start === "here") {
    await ok(dir, ["task", "start", "T-1"]);
    return { dir, wt: dir };
  }
  const started = await jig(dir, ["task", "start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.trim().split("\n").pop() as string;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  return { dir, wt };
}

const ready = (dir: string): Promise<Result> => jigTask(dir, ["set", "T-1", "status", "ready"]);

/** `jig context pending --task T-1 --stage implement | jig context acknowledge --task T-1 --stage <stage> --files -`, in `dir`. */
async function ackAll(dir: string, stage = "implement"): Promise<void> {
  const pending = await context(dir, ["pending", "--task", "T-1", "--stage", "implement"]);
  assert.equal(pending.code, 0, pending.err);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--stage", stage, "--files", "-"], { stdin: pending.out });
  assert.equal(ack.code, 0, ack.err);
}

test("a task filed under the check is refused while a document binding a file outside its plan is unacknowledged, naming it, why and the command; it passes once acknowledged at any stage", async (t) => {
  const { dir } = await project(t, "T1");
  assert.match(state(dir, "T-1"), /^context_guard: required$/m);
  put(dir, "tests/a.test.txt", "a test nobody planned\n");
  let r = await ready(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged:\n/);
  assert.match(r.err, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*\)$/m);
  assert.match(r.err, /^ {2}\.ai\/knowledge\/RULES\.md {2}\(global\)$/m);
  assert.match(r.err, /read them, then: jig context acknowledge --task T-1 --stage implement --files <list>/);
  assert.match(r.err, /jig context guard --task T-1 --stage implement/);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  // Read at another stage: it was read.
  await ackAll(dir, "design");
  r = await ready(dir);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /context/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("a document changed after it was acknowledged is owed again", async (t) => {
  const { dir } = await project(t, "T1");
  put(dir, "tests/a.test.txt", "a test\n");
  await ackAll(dir);
  fs.appendFileSync(path.join(dir, TESTS_DOC), "A new rule.\n");
  const r = await ready(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /task set: context: 1 of 4 document\(s\)/);
  assert.match(r.err, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*; changed since it was acknowledged\)$/m);
});

test("ready run from the main checkout judges the change in the task's worktree", async (t) => {
  const { dir, wt } = await project(t, "T1", "worktree");
  put(wt, "tests/a.test.txt", "a test in the worktree\n");
  let r = await ready(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*\)$/m);
  assert.ok(r.err.includes(`run in ${wt}`) || r.err.includes(`run in ${fs.realpathSync(wt)}`), r.err);
  await ackAll(wt);
  r = await ready(dir);
  assert.equal(r.code, 0, r.err);
});

test("a task that was never started is judged in the checkout ready runs in", async (t) => {
  const { dir } = await project(t, "T1", "no");
  put(dir, "tests/a.test.txt", "uncommitted here\n");
  const r = await ready(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /conventions\/tests\.md {2}\(paths: tests\/\*\*\)/);
});

test("a task filed before the check, and a T0 task, are warned with the same list and pass", async (t) => {
  const { dir } = await project(t, "T1");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", state(dir, "T-1").split("\n").filter((l) => !l.startsWith("context_guard:")).join("\n"));
  put(dir, "tests/a.test.txt", "a test\n");
  let r = await ready(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged; T-1 was filed before this check, so this passes:\n/);
  assert.match(r.err, /conventions\/tests\.md {2}\(paths: tests\/\*\*\)/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");

  const zero = await project(t, "T0");
  put(zero.dir, "tests/a.test.txt", "a test\n");
  r = await ready(zero.dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged; a T0 task passes:\n/);
});

test("a branch checked out nowhere skips the check with a warning; a project with nothing to read says nothing", async (t) => {
  const { dir } = await project(t, "T1");
  put(dir, "tests/a.test.txt", "a test\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the task's test");
  git(dir, "checkout", "-q", "main");
  let r = await ready(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: context check skipped: task\/T-1 is checked out nowhere/);

  const bare = taskProject(t);
  await ok(bare, ["task", "new", "T-1", "--class", "T1"]);
  await ok(bare, ["task", "start", "T-1"]);
  writeFile(bare, "tests/a.test.txt", "a test\n");
  r = await ready(bare);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /context/);
});

test("the context refusal comes before the project's ready hook, which does not run", async (t) => {
  const { dir } = await project(t, "T1");
  const marker = path.join(dir, "hook-ran");
  writeFile(dir, ".ai/hooks/check.sh", `#!/usr/bin/env bash\ntouch "${marker}"\nexit 0\n`);
  fs.chmodSync(path.join(dir, ".ai/hooks/check.sh"), 0o755);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "hooks.ready: [.ai/hooks/check.sh]\n");
  put(dir, "tests/a.test.txt", "a test\n");
  const r = await ready(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /task set: context:/);
  assert.equal(fs.existsSync(marker), false);
});

test("task set cannot write context_guard", async (t) => {
  const { dir } = await project(t, "T1");
  const r = await jigTask(dir, ["set", "T-1", "context_guard", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not writable: context_guard/);
});

test("diffAcknowledgements gives each tracked document of the change its acknowledgement and the stage it was made at", async (t) => {
  const { dir } = await project(t, "T1");
  put(dir, "tests/a.test.txt", "a test\n");
  let rows = await diffAcknowledgements(jigCtx(dir), "T-1", "implement", { out: () => undefined, err: () => undefined });
  const of = (p: string) => rows.find((r) => r.path === p);
  assert.deepEqual(of(TESTS_DOC), { path: TESTS_DOC, reason: "paths: tests/**", ack: "none", ackStage: "" });
  await ackAll(dir, "design");
  rows = await diffAcknowledgements(jigCtx(dir), "T-1", "implement", { out: () => undefined, err: () => undefined });
  assert.deepEqual(of(TESTS_DOC), { path: TESTS_DOC, reason: "paths: tests/**", ack: "current", ackStage: "design" });
  fs.appendFileSync(path.join(dir, TESTS_DOC), "More.\n");
  rows = await diffAcknowledgements(jigCtx(dir), "T-1", "implement", { out: () => undefined, err: () => undefined });
  assert.equal(of(TESTS_DOC)?.ack, "stale");
  assert.equal(of(TESTS_DOC)?.ackStage, "design");
});
