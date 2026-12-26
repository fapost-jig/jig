// The issues of the tasks a task absorbed (`jig task merge`) are named at the end of the ship's commit, never in the task's own
// message or body file; a partly absorbed task counts, a task with no issue adds nothing (the pull request's body and a message that
// names them already are ship-decide.test.ts). Also the merge's usage and that a merge writes no queue file where there is none. Moved from
// tests/task.t.sh and from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261010-a-task-carries-its-tracker-issue and adr-20261027-an-absorbed-task-is-archived-with-its-receiver; the ship
// is that of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./park-helpers.ts";
import { jig, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import { Ship, programsDir, routeDone } from "./task-prdo-helpers.ts";

type T = { after(fn: () => void): void };

/**
 * `issue_ship_setup '[A-Z]+-[0-9]+' SRD-1-main`: a project whose tracker issue pattern is committed, the task SRD-1-main
 * started with its route done and a change staged, shipping at `commit`.
 */
async function absorbShip(t: T): Promise<Ship> {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\ntask.issue_pattern: [A-Z]+-[0-9]+\n");
  const s = new Ship(dir, "", programsDir(t));
  await s.ok("task", "new", "SRD-1-main");
  await s.ok("task", "start", "SRD-1-main");
  writeFile(dir, "msg.txt", "Fix the login form\n\nBody line one.\n");
  localConfig(dir, "agent.git: commit");
  await routeDone(s, "SRD-1-main");
  s.stageChange();
  return s;
}

/** The last non-empty line of the commit's body. */
const lastBodyLine = (s: Ship): string => s.git("log", "-1", "--format=%b").split("\n").filter((l) => l !== "").at(-1) ?? "";
const SHIP = ["task", "ship", "SRD-1-main", "--message-file", "msg.txt"];

test("a partly absorbed task is named too, a task with no issue is skipped, and no absorbed issue adds no line", async (t) => {
  let s = await absorbShip(t);
  fixtureTask(s.dir, "SRD-7-other", "", "active", { issue: "SRD-7" });
  fixtureTask(s.dir, "whole-1", "", "active", { issue: "45" });
  fixtureTask(s.dir, "plain-1", "", "active");
  await s.ok("task", "merge", "SRD-7-other", "--into", "SRD-1-main", "--partial");
  for (const id of ["whole-1", "plain-1"]) await s.ok("task", "merge", id, "--into", "SRD-1-main");
  fs.writeFileSync(path.join(s.dir, "body.txt"), "PR body.\n");
  let r = await s.run(...SHIP, "--body-file", "body.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("absorbed issues named: #45, SRD-7"), r.out);
  assert.equal(lastBodyLine(s), "Absorbs: #45, SRD-7");
  assert.ok(!fs.readFileSync(path.join(s.dir, "msg.txt"), "utf8").includes("Absorbs:"), "the task's own message file was written");
  assert.equal(fs.readFileSync(path.join(s.dir, "body.txt"), "utf8"), "PR body.\n", "the body file was written");

  s = await absorbShip(t);
  fixtureTask(s.dir, "plain-1", "", "active");
  await s.ok("task", "merge", "plain-1", "--into", "SRD-1-main");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!s.git("log", "-1", "--format=%B").includes("Absorbs:"));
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
