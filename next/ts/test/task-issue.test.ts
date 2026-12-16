// The tracker issue a task carries: read from the start of its id by `task.issue_pattern` when the task is filed, never
// written by hand, named by `task list` and `task show`, and put into the commit's first line and the pull request's title
// by `task ship` (once, and as a whole word).
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261010-a-task-carries-its-tracker-issue;
// the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeSpec } from "./spec-epic-helpers.ts";
import { git, jig, localConfig, stateValue, taskProject, writeFile } from "./task-helpers.ts";
import { Ship, programsDir, routeDone } from "./task-prdo-helpers.ts";
import { tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

/** A project whose `task.issue_pattern` is written exactly as given (quotes included); none when `pattern` is undefined. */
const project = (t: T, pattern?: string): string =>
  taskProject(t, `git.base_branch: main\nforge: github\n${pattern === undefined ? "" : `task.issue_pattern: ${pattern}\n`}`);

/** The issue each id of `ids` was filed with ("" when none). */
async function issuesOf(dir: string, ids: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    const r = await jig(dir, ["task", "new", id]);
    assert.equal(r.code, 0, r.err);
    out.push(stateValue(dir, id, "issue") ?? "");
  }
  return out;
}

test("task new reads no issue without a pattern, an alphanumeric one from the start of the id, a numeric one, and files the task when the pattern is unreadable", async (t) => {
  assert.deepEqual(await issuesOf(project(t), ["PROJ-12-fix-login", "release-0-25-1"]), ["", ""]);

  // The issue is the start of the id: not the middle, not a longer word.
  assert.deepEqual(
    await issuesOf(project(t, "'[A-Z][A-Z0-9]*-[0-9]+'"), ["SRD-2455-fix-login", "SRD-77", "SRD-2455x-fix", "release-0-25-1", "fix-SRD-1"]),
    ["SRD-2455", "SRD-77", "", "", ""],
  );
  assert.deepEqual(await issuesOf(project(t, "[0-9]+"), ["123-fix-login", "45_cache", "release-0-25-1", "123abc-fix"]), ["123", "45", "", ""]);

  // A pattern that cannot be read is said, and the task is filed all the same, without an issue.
  const dir = project(t, "[0-9");
  const r = await jig(dir, ["task", "new", "123-fix"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok((r.out + r.err).includes("task.issue_pattern is not a pattern awk can read"), r.out + r.err);
  assert.ok(fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "123-fix", "state")));
  assert.equal(stateValue(dir, "123-fix", "issue") ?? "", "");
});

test("the issue is not a key a person writes, and task list and task show name it", async (t) => {
  const dir = project(t, "'[A-Z]+-[0-9]+'");
  let r = await jig(dir, ["task", "new", "T-1"]);
  assert.equal(r.code, 0, r.err);
  r = await jig(dir, ["task", "set", "T-1", "issue", "PROJ-1"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok((r.out + r.err).includes("key is not writable: issue"), r.out + r.err);

  await jig(dir, ["task", "new", "SRD-9-fix", "--class", "T1"]);
  await jig(dir, ["task", "new", "other", "--class", "T1"]);
  r = await jig(dir, ["task", "list"]);
  assert.ok(r.out.includes("SRD-9-fix class=T1 status=active issue=SRD-9 not-started"), r.out);
  assert.ok(r.out.includes("other class=T1 status=active not-started"), r.out);
  r = await jig(dir, ["task", "show", "SRD-9-fix"]);
  assert.ok(r.out.includes("issue: SRD-9"), r.out);
});

/**
 * `issue_ship_setup <pattern> <id>`: a project with a tracker issue pattern, the task `id` started with its route done and a
 * change staged, shipping at `level`; a bare origin only where a pull request is opened.
 */
async function issueShip(t: T, pattern: string, id: string, level: string): Promise<Ship> {
  const dir = project(t, pattern);
  let origin = "";
  if (level === "pr") {
    const originDir = tmpDir(t, "jig-origin-");
    origin = path.join(originDir, "origin.git");
    git(originDir, "clone", "-q", "--bare", dir, origin);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "fetch", "-q", "origin");
  }
  const s = new Ship(dir, origin, programsDir(t));
  await s.ok("task", "new", id);
  await s.ok("task", "start", id);
  writeFile(dir, "msg.txt", "Fix the login form\n\nBody line one.\n");
  localConfig(dir, `agent.git: ${level}`);
  await routeDone(s, id);
  s.stageChange();
  return s;
}

const subject = (s: Ship): string => s.git("log", "-1", "--format=%s").trim();

test("a ship puts the issue before the commit's subject, or after it for a number, once and as a whole word", async (t) => {
  // Before the subject; the task's own message file is left as its author wrote it.
  let s = await issueShip(t, "[A-Z]+-[0-9]+", "SRD-2455-fix-login", "commit");
  let r = await s.run("task", "ship", "SRD-2455-fix-login", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: issue SRD-2455 added to the message's first line"), r.out);
  assert.equal(subject(s), "SRD-2455 Fix the login form");
  assert.equal(
    s.git("log", "-1", "--format=%b").split("\n").filter((l) => l !== "").join("\n"),
    "Body line one.",
  );
  assert.equal(fs.readFileSync(path.join(s.dir, "msg.txt"), "utf8").split("\n")[0], "Fix the login form");

  // A number comes after it, as (#123).
  s = await issueShip(t, "[0-9]+", "123-fix-login", "commit");
  r = await s.run("task", "ship", "123-fix-login", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(subject(s), "Fix the login form (#123)");

  // A subject that names it already is left as it is.
  s = await issueShip(t, "[A-Z]+-[0-9]+", "SRD-2455-fix-login", "commit");
  fs.writeFileSync(path.join(s.dir, "msg.txt"), "Fix the login form for SRD-2455\n\nBody.\n");
  r = await s.run("task", "ship", "SRD-2455-fix-login", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("added to the message"), r.out);
  assert.equal(subject(s), "Fix the login form for SRD-2455");

  // Another issue that merely starts with its words is no mention of it.
  s = await issueShip(t, "[A-Z]+-[0-9]+", "SRD-245-fix", "commit");
  fs.writeFileSync(path.join(s.dir, "msg.txt"), "Follow up on SRD-2450\n");
  r = await s.run("task", "ship", "SRD-245-fix", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(subject(s), "SRD-245 Follow up on SRD-2450");

  // A task whose id names no issue keeps its subject.
  s = await issueShip(t, "[A-Z]+-[0-9]+", "fix-login", "commit");
  r = await s.run("task", "ship", "fix-login", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(subject(s), "Fix the login form");
});

test("a ship names the issue in the pull request's title, and in a title it is given, once", async (t) => {
  let s = await issueShip(t, "[A-Z]+-[0-9]+", "SRD-2455-fix-login", "pr");
  let r = await s.run("task", "ship", "SRD-2455-fix-login", "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.createArgv ?? "").includes("--title\nSRD-2455 Fix the login form"), s.stub.createArgv);

  s = await issueShip(t, "[0-9]+", "77-fix", "pr");
  r = await s.run("task", "ship", "77-fix", "--message-file", "msg.txt", "--title", "Fix it");
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.createArgv ?? "").includes("--title\nFix it (#77)"), s.stub.createArgv);
});

const SHARED = "# Roadmap\n\nDestination: x\nIssue: PROJ-12\n\n## Phase 1 — One\n\n- [ ] fog: later\n";
const BRIEF = "# a task\n\nSpec: .ai/specs/rel/ — Phase 1\n\n## Goal\n\nDo it.\n";

test("task new --from refuses an id that does not carry the issue the linked spec's items share, and names the id to use", async (t) => {
  const dir = project(t, "'[A-Z]+-[0-9]+'");
  writeSpec(dir, "rel", SHARED, "# Rel\n");
  const file = path.join(dir, "brief.md");
  fs.writeFileSync(file, BRIEF);
  let r = await jig(dir, ["task", "new", "sandbox-switch", "--from", file]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok((r.out + r.err).includes("the items of rel share PROJ-12, and sandbox-switch carries none; file it as PROJ-12-sandbox-switch"), r.out + r.err);
  r = await jig(dir, ["task", "new", "PROJ-99-x", "--from", file]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("PROJ-99-x carries PROJ-99"), r.out + r.err);
  // Nothing was filed: not even the workspace.
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "sandbox-switch")));
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "PROJ-99-x")));

  r = await jig(dir, ["task", "new", "PROJ-12-sandbox-switch", "--from", file]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(stateValue(dir, "PROJ-12-sandbox-switch", "issue"), "PROJ-12");
});

test("task new --from - checks the brief on standard input the same way, and files it unchanged", async (t) => {
  const dir = project(t, "'[A-Z]+-[0-9]+'");
  writeSpec(dir, "rel", SHARED, "# Rel\n");
  let r = await jig(dir, ["task", "new", "plain", "--from", "-"], { stdin: BRIEF });
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok((r.out + r.err).includes("file it as PROJ-12-plain"), r.out + r.err);
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "plain")));
  r = await jig(dir, ["task", "new", "PROJ-12-plain", "--from", "-"], { stdin: BRIEF });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", "PROJ-12-plain", "task.md"), "utf8"), BRIEF);
});

test("task new asks nothing of a brief whose spec is not here, declares no issue, or is not linked", async (t) => {
  const dir = project(t, "'[A-Z]+-[0-9]+'");
  writeSpec(dir, "plain", "# Roadmap\n\n## Phase 1 — One\n\n- [ ] fog: later\n", "# Plain\n");
  const brief = (spec: string): string => `# a task\n\nSpec: .ai/specs/${spec}/\n`;
  for (const [id, spec] of [["a-1", "elsewhere"], ["a-2", "plain"]] as const) {
    const r = await jig(dir, ["task", "new", id, "--from", "-"], { stdin: brief(spec) });
    assert.equal(r.code, 0, r.out + r.err);
  }
  const r = await jig(dir, ["task", "new", "a-3", "--from", "-"], { stdin: "# a task\n" });
  assert.equal(r.code, 0, r.out + r.err);
  // Nor of one with no --from at all, on a project where a spec declares an issue.
  writeSpec(dir, "rel", SHARED, "# Rel\n");
  assert.equal((await jig(dir, ["task", "new", "a-4"])).code, 0);
});

test("task new --from refuses a spec whose Issue: line is no whole issue here, or disagrees with itself", async (t) => {
  const dir = project(t);
  writeSpec(dir, "rel", SHARED, "# Rel\n");
  let r = await jig(dir, ["task", "new", "PROJ-12-a", "--from", "-"], { stdin: BRIEF });
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("not a whole issue by task.issue_pattern"), r.out + r.err);
  const dir2 = project(t, "'[A-Z]+-[0-9]+'");
  writeSpec(dir2, "rel", `${SHARED}Issue: PROJ-13\n`, "# Rel\n");
  r = await jig(dir2, ["task", "new", "PROJ-12-a", "--from", "-"], { stdin: BRIEF });
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("Issue: lines that disagree"), r.out + r.err);
});

test("task new --from files the task, with a warning, when the pattern cannot be read: an Issue: line never refuses the work then", async (t) => {
  const dir = project(t, "'[A-Z'");
  writeSpec(dir, "rel", SHARED, "# Rel\n");
  const r = await jig(dir, ["task", "new", "plain", "--from", "-"], { stdin: BRIEF });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok((r.out + r.err).includes("the Issue: line of .ai/specs/rel/roadmap.md is not checked"), r.out + r.err);
  assert.ok(fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "plain", "state")));
});
