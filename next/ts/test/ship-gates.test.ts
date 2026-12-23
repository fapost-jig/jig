// What `jig task ship` refuses, or ends with exit 3, before it commits anything (convention-test-layers, layer 2): the level of
// `agent.git` (none, an invalid one), the task and its knowledge decision, the branch, the index's workspace paths, the order
// those refusals come in, what the ship reads of the clone's own settings only, the line it says about a project no profile
// verifies, and the shipping record `task list --json` reads. Moved from task-ship-git.test.ts and task-release-ship.test.ts.
// The behaviour rests on adr-20260925-a-ship-refuses-before-it-sends, adr-20260921-agent-git-rights-are-a-local-setting and
// adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskJsonOne } from "../src/core/task/json.ts";
import { taskSet } from "../src/core/task/set.ts";
import { unverifiedNotice } from "../src/core/task/shipsteps.ts";
import { coreCtx, deadPid, git, writeFile } from "./kit.ts";
import { configSet, landBase, localSet, refusal, rev, rewriteState, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, originHas, shipRun } from "./ship-kit.ts";

const base = landBase("direct");

test("at none the ship exits 3 with its refusal and changes nothing; an invalid level and an unknown task are refused", async (t) => {
  const dir = await base(t);
  const before = headOf(dir);
  localSet(dir, "agent.git", "none");
  let r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 3, r.all);
  has(r.err, "task ship: agent.git is none in this clone; the human commits");
  assert.equal(headOf(dir), before);
  has(git(dir, "status", "--porcelain", "--", "ship.txt"), "A  ship.txt");

  localSet(dir, "agent.git", "yolo");
  r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: invalid agent.git: yolo (expected none|commit|push|pr|merge)");

  r = await shipRun(t, dir).shipArgv(["NOPE", "--message-file", "msg.txt"]);
  assert.equal(r.rc, 1, r.all);
  has(r.all, "unknown task: NOPE");
  assert.equal(headOf(dir), before);
});

test("a ship refuses before it commits: no knowledge decision, the wrong branch, a task on its own base, a staged workspace path", async (t) => {
  const dir = await base(t);
  const before = headOf(dir);
  const state = stateOf(dir);
  const same = (): void => assert.equal(headOf(dir), before);

  rewriteState(dir, (x) => x.replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  let r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "requires knowledge_consolidated true");
  has(r.all, "jig task set T-1 knowledge_consolidated true");
  rewriteState(dir, () => state);

  git(dir, "checkout", "-q", "main");
  r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "current branch is main, but T-1 is on task/T-1");
  git(dir, "checkout", "-q", "task/T-1");

  // One shared branch (git.branch_per_task false): the task's branch is the base itself.
  rewriteState(dir, (x) => x.replace("branch: task/T-1", "branch: main"));
  r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "is its own base");
  rewriteState(dir, () => state);

  // .ai/workspace is ignored; -f is the one way such a path could still end up staged.
  writeFile(dir, ".ai/workspace/tasks/T-1/scratch.md", "oops\n");
  git(dir, "add", "-f", ".ai/workspace/tasks/T-1/scratch.md");
  r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "staged changes under .ai/workspace/ or .ai/runtime/ are not shippable");
  has(r.all, ".ai/workspace/tasks/T-1/scratch.md");
  same();
  assert.ok(!originHas(dir, "task/T-1"));
});

test("the refusals come in order: the knowledge decision, then the branch, then the index", async (t) => {
  const dir = await base(t);
  git(dir, "checkout", "-q", "main");
  writeFile(dir, ".ai/workspace/tasks/T-1/scratch.md", "oops\n");
  git(dir, "add", "-f", ".ai/workspace/tasks/T-1/scratch.md");

  // The wrong branch and a staged workspace path: the branch comes first.
  let r = await shipRun(t, dir).ship();
  has(r.all, "current branch is main, but T-1 is on task/T-1");
  lacks(r.all, "not shippable");

  // No knowledge decision as well: it comes before the branch.
  rewriteState(dir, (x) => x.replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  r = await shipRun(t, dir).ship();
  has(r.all, "requires knowledge_consolidated true");
  lacks(r.all, "current branch is main");
});

test("agent.git and agent.ci_timeout are read from the clone's own settings only", async (t) => {
  // agent.git: merge in the project's config is nobody's right to merge: the clone's own none stands.
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  configSet(dir, "agent.git", "merge");
  git(dir, "add", ".ai/config.yaml");
  let run = shipRun(t, dir);
  let r = await run.ship();
  assert.equal(r.rc, 3, r.all);
  assert.equal(run.stub.mergeArgv, undefined);

  // An unreadable timeout of the clone is refused before anything is merged.
  localSet(dir, "agent.git", "merge");
  localSet(dir, "agent.ci_timeout", "soon");
  run = shipRun(t, dir);
  r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: invalid agent.ci_timeout: soon (expected whole minutes)");
  assert.equal(run.stub.mergeArgv, undefined);
  // The same words in the project's config are not read at all: ship-merge.test.ts merges with them there.
});

test("a ship says so when no profile covers the project, and is silent once a profile, or a listed layer's base, does", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "commit");
  // The fixture project names no profiles, so it runs `generic` alone, which declares `detect: always` and so covers no stack. Said, never enforced.
  const r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "committed ");
  has(r.out, "no profile covers this project, so nothing verifies it; this ships unverified");

  const notice = (): string => {
    let out = "";
    unverifiedNotice(coreCtx(dir), (s) => (out += s));
    return out;
  };
  const configFile = path.join(dir, ".ai", "config.yaml");
  const profiles = (files: Record<string, string>, list: string): void => {
    for (const [n, text] of Object.entries(files)) writeFile(dir, `.ai/profiles/${n}/profile.yaml`, text);
    fs.writeFileSync(configFile, `${fs.readFileSync(configFile, "utf8").replace(/^profiles:.*\n/gm, "")}profiles: ${list}\n`);
  };
  has(notice(), "ships unverified");

  // A profile that claims a stack rather than covering everything.
  profiles({ stack: "name: stack\ndescription: fixture profile that covers a stack.\ndetect: [stack.toml]\n" }, "[generic, stack]");
  assert.equal(notice(), "");

  // A layer that verifies nothing itself, listed instead of the profile it extends.
  profiles({ layer: "name: layer\nextends: stack\nverifies: nothing\n" }, "[generic, layer]");
  assert.equal(notice(), "");
});

test("task list --json reports a ship that lives as its start, and null for a dead pid, a past, missing or malformed deadline, deleting nothing", async (t) => {
  const dir = await base(t);
  const list = (): Promise<string> => taskJsonOne(coreCtx(dir), "T-1");
  const record = path.join(dir, ".ai", "runtime", "shipping", "T-1");
  const write = (lines: string): void => writeFile(dir, ".ai/runtime/shipping/T-1", lines);
  const since = "since: 2026-11-13T10:00:00Z\n";
  const future = Math.floor(Date.now() / 1000) + 3600;
  const live = `pid: ${process.pid}\n`;

  has(await list(), '"shipping":null');

  write(`${live}${since}deadline: ${future}\n`);
  has(await list(), '"pull_request":null,"shipping":{"since":"2026-11-13T10:00:00Z"},"housekeeping_flags"');

  // The ship is gone: its pid is of a process that ran and ended.
  write(`pid: ${deadPid()}\n${since}deadline: ${future}\n`);
  has(await list(), '"shipping":null');
  assert.ok(fs.existsSync(record), "a read deletes nothing");

  // A live pid with a deadline in the past is a recycled pid of a killed ship; no deadline, or one that is no number, reads the same.
  for (const lines of [`${live}${since}deadline: 1000\n`, `${live}${since}`, `${live}${since}deadline: abc\n`]) {
    write(lines);
    has(await list(), '"shipping":null');
    assert.ok(fs.existsSync(record), "a read deletes nothing");
  }
});

test("notes_through stores the full sha of a commit and refuses a value that is not one, writing nothing", async (t) => {
  const dir = await base(t);
  const c = coreCtx(dir);
  const quiet = (): void => undefined;
  await taskSet(c, ["T-1", "notes_through", git(dir, "rev-parse", "--short", "origin/main").trim()], quiet);
  has(stateOf(dir), `notes_through: ${rev(dir, "origin/main")}`);

  const before = stateOf(dir);
  const said = await refusal(taskSet(coreCtx(dir), ["T-1", "notes_through", "not-a-commit"], quiet));
  has(said.message, "notes_through is not a commit here: not-a-commit");
  assert.equal(stateOf(dir), before);
});
