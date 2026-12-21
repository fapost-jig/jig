// A risk test is seen red before it passes (adr-20261216-a-risk-test-is-seen-red-before-it-passes): the `red-first` record
// `jig verify --files` keeps for a task's own tests named in its "What can break" table, the proof it makes, `jig task red`,
// and the gate at `status ready`. The probe profile fails until `src/impl.txt` says `fixed`, or a named file says `weakened`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathRules } from "../src/core/os/paths.ts";
import { riskPaths } from "../src/core/task/redfirst.ts";
import { ackContext, git, jig, jigTask, ok, readFile, state, stateValue, taskDir, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";
import { commitAll, installedCopy, skipOnWindows, write } from "./verify-gate-helpers.ts";

const T = "\t";
const ENV = { PATH: process.env["PATH"] ?? "" };

const TABLE = (...cells: string[]): string =>
  `# plan\n\n## What can break\n\n| What can break | Test that shows it |\n|---|---|\n${cells.map((c, i) => `| risk ${i} | ${c} |`).join("\n")}\n`;

/** An installed project with a committed `probe` profile and task T-1 started, its plan holding `table` (a plan is not written when ""). */
async function project(t: TestCtx, table: string, ...newArgs: string[]): Promise<string> {
  const dir = await installedCopy(t, "red-first", "generic");
  writeFile(dir, ".ai/profiles/probe/profile.yaml", "name: probe\ndescription: fixture profile.\ndetect: always\nscope: [changed, explain]\n");
  write(
    dir,
    ".ai/profiles/probe/verify.sh",
    `#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then echo "PLAN probe: tests: x"; exit 0; fi
if grep -qs fixed src/impl.txt; then echo "probe: tests: pass"; exit 0; fi
if [ -n "\${JIG_VERIFY_FILES:-}" ] && cat $(cat "$JIG_VERIFY_FILES") 2>/dev/null | grep -qs weakened; then echo "probe: tests: pass"; exit 0; fi
echo "probe: tests: fail (not fixed)"
exit 1
`,
    0o755,
  );
  writeFile(dir, "src/impl.txt", "broken\n");
  writeFile(dir, "test/guard.test.txt", "guard\n");
  commitAll(dir, "probe profile");
  await ok(dir, ["task", "new", "T-1", "--goal", "The goal.", ...newArgs]);
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "test/a.test.txt", "a\n");
  writeFile(dir, "test/b.test.txt", "b\n");
  if (table !== "") writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", table);
  return dir;
}

const verify = (dir: string, files: string): Promise<Result> => {
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  return jig(dir, ["verify", "--files", files, "--profile", "probe"], { env: ENV });
};
const record = (dir: string): string[] => {
  const f = path.join(taskDir(dir, "T-1"), "red-first");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter((l) => l !== "") : [];
};
const rows = (dir: string, kind: string): string[][] => record(dir).map((l) => l.split(T)).filter((f) => f[1] === kind);
const fix = (dir: string): void => writeFile(dir, "src/impl.txt", "fixed\n");
const list = async (dir: string): Promise<string> => ok(dir, ["task", "red", "T-1"]);
/** `status ready`, the documents the context check asks for acknowledged first: this file tests red first, not that check. */
async function setReady(dir: string): Promise<Result> {
  await ackContext(dir, "T-1");
  return jigTask(dir, ["set", "T-1", "status", "ready"]);
}

const ONE = TABLE("`test/a.test.txt` — a red", "`test/b.test.txt::case` — b red");

test("a red run that names two risk tests records none; one named alone records it with the log of the run", skipOnWindows, async (t) => {
  const dir = await project(t, ONE);
  const two = await verify(dir, "test/a.test.txt,test/b.test.txt");
  assert.equal(two.code, 1, two.out + two.err);
  assert.match(two.out, /probe: tests: fail/);
  assert.equal(record(dir).length, 0);

  const one = await verify(dir, "test/a.test.txt");
  assert.equal(one.code, 1);
  const red = rows(dir, "red");
  assert.equal(red.length, 1);
  assert.equal((red[0] as string[])[2], "test/a.test.txt");
  assert.match((red[0] as string[])[5] as string, /probe: tests: fail \(log: \.ai\/workspace\/tasks\/T-1\/red-first\.d\/[0-9TZ]+\.log\)$/);
  const logs = fs.readdirSync(path.join(taskDir(dir, "T-1"), "red-first.d"));
  assert.equal(logs.length, 1);
  assert.match(fs.readFileSync(path.join(taskDir(dir, "T-1"), "red-first.d", logs[0] as string), "utf8"), /probe: tests: fail \(not fixed\)/);
  assert.match(await list(dir), /test\/a\.test\.txt: red, never green after a code change/);
});

test("a green after a test-only edit does not prove; a green after a code change on the same test does", skipOnWindows, async (t) => {
  const dir = await project(t, ONE);
  await verify(dir, "test/a.test.txt");
  // The test is edited until it passes: another blob, so no proof, whatever the task's change did.
  writeFile(dir, "test/a.test.txt", "a weakened\n");
  assert.equal((await verify(dir, "test/a.test.txt")).code, 0);
  assert.equal(rows(dir, "green").length, 1);
  assert.match(await list(dir), /test\/a\.test\.txt: red, never green after a code change/);

  // The test as it was, red again; the code is fixed and the same test is green: proven.
  writeFile(dir, "test/a.test.txt", "a\n");
  assert.equal((await verify(dir, "test/a.test.txt")).code, 1);
  fix(dir);
  assert.equal((await verify(dir, "test/a.test.txt")).code, 0);
  const out = await list(dir);
  assert.match(out, /test\/a\.test\.txt: proven\n/);
  assert.match(out, /red log: \.ai\/workspace\/tasks\/T-1\/red-first\.d\/[0-9TZ-]+\.log/);
  assert.match(out, /test\/b\.test\.txt: never red/);

  // A new case in a proven file after the proof is flagged for the reviewer, and stays proven.
  writeFile(dir, "test/a.test.txt", "a\nanother\n");
  assert.match(await list(dir), /test\/a\.test\.txt: proven \(changed since its proof\)/);
});

test("the table's paths and the named files meet through the code's path helper, suffixes and all", async (t) => {
  assert.deepEqual(riskPaths(TABLE("`./test/a.test.txt:12` — x", "`test/b.test.txt::case one` and `test/c.test.txt#t` and `test/d.test.txt a case`")), [
    "test/a.test.txt",
    "test/b.test.txt",
    "test/c.test.txt",
    "test/d.test.txt",
  ]);
  assert.deepEqual(riskPaths("| Something | Test |\n|---|---|\n| x | `test/a.test.txt` |\n"), []);
  assert.deepEqual(riskPaths(TABLE("`test\\a.test.txt`"), pathRules("win32")), ["test/a.test.txt"]);
  assert.deepEqual(riskPaths(TABLE("`test\\a.test.txt`"), pathRules("posix")), ["test\\a.test.txt"]);

  if (process.platform === "win32") return;
  const dir = await project(t, TABLE("`./test/a.test.txt:3` — a red"));
  const r = await verify(dir, "./test//a.test.txt");
  assert.equal(r.code, 1);
  assert.equal((rows(dir, "red")[0] as string[])[2], "test/a.test.txt");
});

test("verify with no task, no table, a guard, no --files or --files - writes nothing and keeps its exit status", skipOnWindows, async (t) => {
  const noTable = await project(t, "");
  assert.equal((await verify(noTable, "test/a.test.txt")).code, 1);
  assert.equal(record(noTable).length, 0);
  assert.equal(fs.existsSync(path.join(taskDir(noTable, "T-1"), "red-first.d")), false);

  const dir = await project(t, TABLE("`test/a.test.txt` — a red", "`test/guard.test.txt` — a guard that was there"));
  assert.equal((await jig(dir, ["verify", "--profile", "probe"], { env: ENV })).code, 1);
  assert.equal((await jig(dir, ["verify", "--files", "-", "--profile", "probe"], { env: ENV, stdin: "test/a.test.txt\n" })).code, 1);
  // A test that is no part of the task's change is a guard, not a risk test; a file the table does not name is neither.
  assert.equal((await verify(dir, "test/guard.test.txt")).code, 1);
  assert.equal((await verify(dir, "src/impl.txt")).code, 1);
  // verify runs the last --files it is given: a risk test named only in an earlier one is not what ran.
  fs.rmSync(path.join(dir, ".ai", "runtime", "working"), { recursive: true, force: true });
  assert.equal((await jig(dir, ["verify", "--files", "test/a.test.txt", "--files", "src/impl.txt", "--profile", "probe"], { env: ENV })).code, 1);
  assert.equal(record(dir).length, 0);
  assert.match(await list(dir), /test\/a\.test\.txt: never red/);
  assert.doesNotMatch(await list(dir), /guard/);

  // Another branch: no task is checked out here.
  git(dir, "checkout", "-q", "main");
  assert.equal((await verify(dir, "test/a.test.txt")).code, 1);
  assert.equal(record(dir).length, 0);
});

test("status ready: a T2 task filed with red_first is refused until its risk test is proven or skipped, a task without the key is warned", skipOnWindows, async (t) => {
  const dir = await project(t, TABLE("`test/a.test.txt` — a red"), "--class", "T2");
  assert.match(state(dir, "T-1"), /^red_first: required$/m);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  let r = await setReady(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: red first: test\/a\.test\.txt was never seen red \(write it before the code: jig verify --files test\/a\.test\.txt while it fails\); or say why it cannot be: jig task red T-1 --skip test\/a\.test\.txt --reason <text>/);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  // Not a risk test, no reason: refused, and nothing is written.
  r = await jigTask(dir, ["red", "T-1", "--skip", "test/zzz.test.txt", "--reason", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /is not a risk test/);
  r = await jigTask(dir, ["red", "T-1", "--skip", "test/a.test.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /--reason/);
  assert.equal(record(dir).length, 0);

  await ok(dir, ["task", "red", "T-1", "--skip", "test/a.test.txt", "--reason", "a guard of the old behaviour"]);
  assert.match(await list(dir), /test\/a\.test\.txt: skipped: a guard of the old behaviour/);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  r = await setReady(dir);
  assert.equal(r.code, 0, r.err);

  // A task filed before the key: the same words, as a warning.
  const old = await project(t, TABLE("`test/a.test.txt` — a red"), "--class", "T2");
  writeFile(old, ".ai/workspace/tasks/T-1/state", state(old, "T-1").split("\n").filter((l) => !l.startsWith("red_first:")).join("\n"));
  await ok(old, ["task", "receipt", "T-1", "--stage", "review"]);
  r = await setReady(old);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: red first: test\/a\.test\.txt was never seen red/);
  assert.equal(stateValue(old, "T-1", "status"), "ready");
});

test("status ready: a proven risk test passes; a T1 task is only warned; T0 and a task without a table hear nothing", skipOnWindows, async (t) => {
  const dir = await project(t, TABLE("`test/a.test.txt` — a red"), "--class", "T2");
  await verify(dir, "test/a.test.txt");
  fix(dir);
  await verify(dir, "test/a.test.txt");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  let r = await setReady(dir);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /red first/);

  const one = await project(t, TABLE("`test/a.test.txt` — a red"), "--class", "T1");
  r = await setReady(one);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: red first: test\/a\.test\.txt was never seen red/);

  const zero = await project(t, TABLE("`test/a.test.txt` — a red"), "--class", "T0");
  r = await setReady(zero);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /red first/);

  const bare = await project(t, "", "--class", "T1");
  r = await setReady(bare);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /red first/);
});

test("task set cannot write red_first; red lists nothing for a task without a table; the autopilot report names each skip", skipOnWindows, async (t) => {
  const dir = await project(t, TABLE("`test/a.test.txt` — a red", "`test/b.test.txt` — b red"), "--class", "T1");
  let r = await jigTask(dir, ["set", "T-1", "red_first", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not writable: red_first/);

  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  assert.doesNotMatch((await jigTask(dir, ["autopilot", "T-1", "report"])).out, /Tests not seen red first/);
  await ok(dir, ["task", "red", "T-1", "--skip", "test/b.test.txt", "--reason", "pins the old rule"]);
  r = await jigTask(dir, ["autopilot", "T-1", "report"]);
  assert.match(r.out, /\nTests not seen red first:\n- test\/b\.test\.txt: pins the old rule\n/);

  const none = await project(t, "", "--class", "T1");
  assert.match(await list(none), /no risk table/);
  assert.match(readFile(dir, ".ai/workspace/tasks/T-1/red-first"), /\tskip\ttest\/b\.test\.txt\t/);
});

test("status ready: a hotfix is asked for its bug test seen passing, not a red first; an existing file counts, none named is refused", skipOnWindows, async (t) => {
  const NAMED = TABLE("`test/a.test.txt` — the bug");
  const dir = await project(t, NAMED, "--class", "T2", "--hotfix");
  assert.match(state(dir, "T-1"), /^red_first: required$/m);
  assert.equal(record(dir).length, 0);
  // Named but never seen passing under jig verify --files: refused, naming the run to make.
  let r = await setReady(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: hotfix: the bug test was never seen passing as it is now: jig verify --files test\/a\.test\.txt/);
  fix(dir);
  // A passing run that named another file beside it is no proof of the bug test: it must be run alone.
  assert.equal((await verify(dir, "test/a.test.txt,test/b.test.txt")).code, 0);
  r = await setReady(dir);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /never seen passing as it is now/);
  assert.equal((await verify(dir, "test/a.test.txt")).code, 0);
  assert.equal(rows(dir, "red").length, 0);
  r = await setReady(dir);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /red first/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");

  // A file that is not in the task's change but exists in the checkout (a red main's failing test) counts.
  const old = await project(t, TABLE("`test/guard.test.txt` — fails on main"), "--class", "T2", "--hotfix");
  fix(old);
  assert.equal((await verify(old, "test/guard.test.txt")).code, 0);
  assert.equal(rows(old, "green").length, 1);
  r = await setReady(old);
  assert.equal(r.code, 0, r.err);
  const report = await jigTask(old, ["autopilot", "T-1", "report"]);
  assert.equal(report.code, 0);

  // No table, or a table naming nothing that exists: refused with the hotfix words, in every class.
  for (const [table, cls] of [["", "T2"], [TABLE("`test/zzz.test.txt` — not there"), "T2"], ["", "T0"], ["", "T1"]] as const) {
    const bare = await project(t, table, "--class", cls, "--hotfix");
    r = await setReady(bare);
    assert.equal(r.code, 1, `${cls}: ${r.err}`);
    assert.match(
      r.err,
      /task set: hotfix: name the test that reproduces the bug in a "What can break" table \(task\.md, discovery\.md, plan\.md or design\.md\), as a path in backticks of a file in this checkout/,
    );
    assert.equal(stateValue(bare, "T-1", "status"), "active");
  }

  // A full T2 keeps its red first.
  const full = await project(t, NAMED, "--class", "T2");
  await ok(full, ["task", "receipt", "T-1", "--stage", "review"]);
  r = await setReady(full);
  assert.equal(r.code, 1);
  assert.match(r.err, /red first: test\/a\.test\.txt was never seen red/);
});

test("the autopilot report of a hotfix names its bug test, in the change or existing", skipOnWindows, async (t) => {
  const dir = await project(t, TABLE("`test/a.test.txt` — new", "`test/guard.test.txt` — existing"), "--class", "T2", "--hotfix");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  fix(dir);
  assert.equal((await verify(dir, "test/guard.test.txt")).code, 0);
  const r = await jigTask(dir, ["autopilot", "T-1", "report"]);
  assert.match(
    r.out,
    /\nHotfix route:\n- T2 on the hotfix route: no plan, no review, no red first; CI is the full proof\n- bug test: test\/a\.test\.txt \(in the change, never seen passing\)\n- bug test: test\/guard\.test\.txt \(existing, seen passing\)\n/,
  );
});
