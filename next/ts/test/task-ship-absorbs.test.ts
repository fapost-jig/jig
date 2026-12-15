// The issues of the tasks a task absorbed (`jig task merge`) are named once at the end of the ship's commit and of the pull
// request's body, never in the task's own message file; a partly absorbed task counts, a task with no issue and a message that
// names them already add nothing. Also the merge's usage and that a merge writes no queue file where there is none. Moved from
// tests/task.t.sh and from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261010-a-task-carries-its-tracker-issue and adr-20261027-an-absorbed-task-is-archived-with-its-receiver; the forge is
// the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./park-helpers.ts";
import { git, jig, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import { Ship, programsDir, routeDone } from "./task-prdo-helpers.ts";
import { tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

/**
 * `issue_ship_setup '[A-Z]+-[0-9]+' SRD-1-main`: a project whose tracker issue pattern is committed, the task SRD-1-main
 * started with its route done and a change staged, shipping at `level`; a bare origin only where a pull request is opened.
 */
async function absorbShip(t: T, level: string): Promise<Ship> {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\ntask.issue_pattern: [A-Z]+-[0-9]+\n");
  let origin = "";
  if (level === "pr") {
    const originDir = tmpDir(t, "jig-origin-");
    origin = path.join(originDir, "origin.git");
    git(originDir, "clone", "-q", "--bare", dir, origin);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "fetch", "-q", "origin");
  }
  const s = new Ship(dir, origin, programsDir(t));
  await s.ok("task", "new", "SRD-1-main");
  await s.ok("task", "start", "SRD-1-main");
  writeFile(dir, "msg.txt", "Fix the login form\n\nBody line one.\n");
  localConfig(dir, `agent.git: ${level}`);
  await routeDone(s, "SRD-1-main");
  s.stageChange();
  return s;
}

/** `_tm_ship_absorbed <issue>`: the receiver, with a task carrying `issue` absorbed into it. */
async function absorbed(t: T, level: string, issue: string): Promise<Ship> {
  const s = await absorbShip(t, level);
  fixtureTask(s.dir, "SRD-7-other", "", "active", { issue });
  await s.ok("task", "merge", "SRD-7-other", "--into", "SRD-1-main");
  return s;
}

/** The last non-empty line of the commit's body. */
const lastBodyLine = (s: Ship): string => s.git("log", "-1", "--format=%b").split("\n").filter((l) => l !== "").at(-1) ?? "";
const SHIP = ["task", "ship", "SRD-1-main", "--message-file", "msg.txt"];

test("the ship names the issues of the tasks it absorbed once at the end of the commit, and leaves the task's own message file as written", async (t) => {
  let s = await absorbed(t, "commit", "SRD-7");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("absorbed issues named: SRD-7"), r.out);
  assert.equal(lastBodyLine(s), "Absorbs: SRD-7");
  assert.ok(!fs.readFileSync(path.join(s.dir, "msg.txt"), "utf8").includes("Absorbs:"));

  // A number is named with a hash.
  s = await absorbed(t, "commit", "45");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(lastBodyLine(s), "Absorbs: #45");

  // A message that has the line already is not given a second one.
  s = await absorbed(t, "commit", "SRD-7");
  fs.writeFileSync(path.join(s.dir, "msg.txt"), "Fix the login form\n\nBody.\n\nAbsorbs: SRD-7\n");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("absorbed issues named"), r.out);
  assert.equal(s.git("log", "-1", "--format=%b").split("\n").filter((l) => l.startsWith("Absorbs: ")).length, 1);
});

test("a partly absorbed task is named too, a task with no issue is skipped, and no absorbed issue adds no line", async (t) => {
  let s = await absorbShip(t, "commit");
  fixtureTask(s.dir, "SRD-7-other", "", "active", { issue: "SRD-7" });
  fixtureTask(s.dir, "plain-1", "", "active");
  await s.ok("task", "merge", "SRD-7-other", "--into", "SRD-1-main", "--partial");
  await s.ok("task", "merge", "plain-1", "--into", "SRD-1-main");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(lastBodyLine(s), "Absorbs: SRD-7");

  s = await absorbShip(t, "commit");
  fixtureTask(s.dir, "plain-1", "", "active");
  await s.ok("task", "merge", "plain-1", "--into", "SRD-1-main");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!s.git("log", "-1", "--format=%B").includes("Absorbs:"));
});

test("the ship names the absorbed issues at the end of the pull request's body, and leaves the body file as written", async (t) => {
  const s = await absorbed(t, "pr", "SRD-7");
  fs.writeFileSync(path.join(s.dir, "body.txt"), "PR body.\n");
  const r = await s.run(...SHIP, "--body-file", "body.txt");
  assert.equal(r.code, 0, r.all);
  const lines = (s.stub.createBody ?? "").split("\n").filter((l) => l !== "");
  assert.equal(lines.at(-1), "Absorbs: SRD-7");
  assert.equal(lines[0], "PR body.");
  assert.equal(fs.readFileSync(path.join(s.dir, "body.txt"), "utf8"), "PR body.\n");
});

test("a merge writes no queue file where there is none", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "from-1", "--class", "T1"]);
  await ok(dir, ["task", "new", "to-1", "--class", "T1"]);
  await ok(dir, ["task", "merge", "from-1", "--into", "to-1"]);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "runtime", "queue")), false);
});

test("jig task names merge among its subcommands, and `task merge --help` prints the merge's usage", async (t) => {
  const dir = taskProject(t);
  const usage = await jig(dir, ["task"]);
  assert.ok((usage.out + usage.err).includes("unarchive|merge|pause"), usage.out + usage.err);
  const help = await jig(dir, ["task", "merge", "--help"]);
  assert.ok(help.out.includes("usage: jig task merge <from> --into <to> [--partial]"), help.out);
});
