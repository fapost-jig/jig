// `jig task start <id>` in this checkout: what it refuses (a dirty tree, a task already started, a base git rejects, a
// spec's epic that is not there, a task the queue outranks), which branch it cuts and from which commit, what it records
// (`branch`, `base_commit`, `base_branch`, the out-of-order keys), and how it takes the freshest base. Filing a task never
// judges the tree: the start does.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on ADR-0008 (a task lives on one branch),
// ADR-0026 (filing and starting are separate), ADR-0039 (the base branch is recorded at start), ADR-0040 (a spec's epic is
// the base of its tasks) and adr-20261022 (start follows the queue).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./park-helpers.ts";
import { git, jig, jigTask, ok, readFile, state, stateValue, taskDir, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { both, commitAll, linkScene, nestedProject } from "./task-worktree-helpers.ts";

type T = { after(fn: () => void): void };

const branchOf = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
const head = (dir: string, ref = "HEAD"): string => git(dir, "rev-parse", ref).trim();
const hasKey = (dir: string, id: string, key: string): boolean => new RegExp(`^${key}:`, "m").test(state(dir, id));

/** A committed project with a README, on main; `config` lines follow `git.base_branch: main`. */
const project = (t: T, config = ""): string => nestedProject(t, { config });

/** Rewrite one key of the tracked `.ai/config.yaml` (and commit it, so the tree stays clean). */
function setConfig(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.yaml");
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`));
  fs.writeFileSync(file, `${[...lines, `${key}: ${value}`].join("\n")}\n`);
  commitAll(dir, `config ${key}`);
}

/** `task_open_epic`: spec `id` merged into main with its epic declared and the epic branch cut. */
async function openEpic(dir: string, id: string): Promise<void> {
  await ok(dir, ["spec", "new", id]);
  git(dir, "checkout", "-q", "main");
  commitAll(dir, `add spec ${id}`);
  await ok(dir, ["spec", "epic", id]);
  commitAll(dir, "declare epic");
  await ok(dir, ["spec", "epic", id]);
}

/** `task_link_spec`: the `Spec:` line of the task's brief. */
function linkSpec(dir: string, id: string, spec: string): void {
  fs.appendFileSync(path.join(taskDir(dir, id), "task.md"), `Spec: .ai/specs/${spec}/\n`);
}

/** A bare origin of `dir`, added as `origin` and fetched. */
function addOrigin(dir: string, name = `${dir}.origin.git`): string {
  git(dir, "clone", "-q", "--bare", ".", name);
  git(dir, "remote", "add", "origin", name);
  git(dir, "fetch", "-q", "origin");
  return name;
}

/** `_ooo_queue`: T-2 queued behind T-1, both with a goal. */
async function oooQueue(dir: string): Promise<void> {
  await ok(dir, ["task", "new", "T-1", "--goal", "first"]);
  await ok(dir, ["task", "new", "T-2", "--goal", "second"]);
  await ok(dir, ["queue", "set", "T-2", "--priority", "4"]);
  await ok(dir, ["queue", "set", "T-1", "--priority", "2"]);
}

const start = (dir: string, ...args: string[]): Promise<Result> => jigTask(dir, ["start", ...args]);

// --- filing never judges the tree ---------------------------------------------------------------------------------------------

test("filing a task on a dirty tree, or one with untracked files, is never refused: the start is where the tree is judged", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");

  const r = await jigTask(dir, ["new", "T-2"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-2"), "state")));
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(git(dir, "status", "--porcelain").includes("README.md"));

  fs.writeFileSync(path.join(dir, "build-output.tmp"), "build output\n");
  const u = await jigTask(dir, ["new", "T-3"]);
  assert.equal(u.code, 0, u.err);
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-3"), "state")));
});

// --- a dirty tree refuses the start --------------------------------------------------------------------------------------------

test("a dirty tree refuses the start, names the task that likely owns the work, and offers no override", async (t) => {
  const dir = project(t);
  // Only a started task owns a branch, so only a started one can be named as the likely owner.
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");
  await ok(dir, ["task", "new", "T-2"]);

  const r = await start(dir, "T-2");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("uncommitted changes in the working tree, likely from task T-1; run `jig task pause T-1 --stash` first"), both(r));
  assert.ok(both(r).includes("or start it in its own worktree: `jig task start T-2 --worktree`"), both(r));
  assert.ok(!both(r).includes("--force"), both(r));
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(!hasKey(dir, "T-2", "branch"), "a refused start recorded a branch");
});

test("a dirty tree whose owner is unknown refuses the start naming the way out, and records nothing", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("uncommitted changes in the working tree; commit them, or pause the task that owns them with --stash"), both(r));
  assert.equal(branchOf(dir), "main");
  assert.ok(!hasKey(dir, "T-1", "branch") && !hasKey(dir, "T-1", "base_commit"));
});

test("a dirty tree refuses the start on a shared branch too: base_commit would name a point the work sits on", async (t) => {
  const dir = project(t, "git.branch_per_task: false\n");
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("uncommitted changes"), both(r));
  assert.ok(!both(r).includes("--worktree"), "one branch cannot be checked out twice: no worktree offered");
  assert.ok(!hasKey(dir, "T-1", "base_commit"), "a refused start recorded base_commit");
});

test("a dirty tree that is only one spec names `jig spec ship`; mixed with other work or across two specs it does not", async (t) => {
  const dir = project(t);
  writeFile(dir, ".ai/specs/idea-x/spec.md", "# x\n");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "# x\n");
  writeFile(dir, ".ai/specs/idea-y/spec.md", "# y\n");
  commitAll(dir, "add specs");
  await ok(dir, ["task", "new", "T-1"]);

  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "spec.md"), "more work\n");
  let r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("uncommitted changes under .ai/specs/idea-x/; ship it first: `jig spec ship idea-x`"), both(r));
  assert.ok(both(r).includes("or start it in its own worktree: `jig task start T-1 --worktree`"), both(r));

  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");
  r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(!both(r).includes("spec ship"), both(r));
  assert.ok(both(r).includes("uncommitted changes in the working tree; commit them"), both(r));

  git(dir, "checkout", "--", "README.md");
  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-y", "spec.md"), "more\n");
  r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(!both(r).includes("spec ship"), both(r));
  assert.ok(both(r).includes("uncommitted changes in the working tree; commit them"), both(r));
  assert.ok(!hasKey(dir, "T-1", "branch"));
});

test("a repository with no commits is refused naming the cause, with and without --worktree", async (t) => {
  const dir = project(t);
  git(dir, "update-ref", "-d", "refs/heads/main");
  await ok(dir, ["task", "new", "T-1"]);

  for (const args of [["T-1"], ["T-1", "--worktree"]]) {
    const r = await start(dir, ...args);
    assert.equal(r.code, 1);
    assert.ok(both(r).includes("task start: the repository has no commits yet; commit something first (even a README), then start the task"), both(r));
    assert.ok(!hasKey(dir, "T-1", "base_commit"), "a refused start recorded base_commit");
  }
});

// --- the guards on the task itself ---------------------------------------------------------------------------------------------

test("an unknown task is refused, and one already started names its branch and the worktree way", async (t) => {
  const dir = project(t);
  const unknown = await start(dir, "nope");
  assert.equal(unknown.code, 1);
  assert.ok(both(unknown).includes("unknown task"), both(unknown));

  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  const again = await start(dir, "T-1");
  assert.equal(again.code, 1);
  assert.ok(both(again).includes("already started on task/T-1"), both(again));
  assert.ok(both(again).includes("jig task start T-1 --worktree"), both(again));
});

test("a branch recorded at filing is no start: starting repairs the record, and a paused task stays paused with the way to resume", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  const file = path.join(taskDir(dir, "T-1"), "state");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("created_at:", "branch: main\ncreated_at:"));

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("recorded main when it was filed"), both(r));
  assert.equal(stateValue(dir, "T-1", "branch"), "task/T-1");
  assert.match(stateValue(dir, "T-1", "base_commit") ?? "", /^[0-9a-f]{40}$/);

  git(dir, "switch", "-q", "main");
  await ok(dir, ["task", "new", "T-2"]);
  await ok(dir, ["task", "pause", "T-2"]);
  const p = await start(dir, "T-2");
  assert.equal(p.code, 0, p.err);
  assert.ok(both(p).includes("jig task resume T-2"), both(p));
  assert.equal(stateValue(dir, "T-2", "paused"), "true");
});

// --- the branch, and what is recorded -------------------------------------------------------------------------------------------

test("a start cuts the task's branch, checks it out, and records the branch, the commit it forked from and the base branch", async (t) => {
  const dir = project(t);
  const before = head(dir);
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "task/T-1\n");
  assert.equal(branchOf(dir), "task/T-1");
  assert.equal(stateValue(dir, "T-1", "branch"), "task/T-1");
  // Without the fork point ancestry cannot tell "this branch did nothing" from "this branch was fast-forwarded in".
  assert.equal(stateValue(dir, "T-1", "base_commit"), before);
  assert.equal(stateValue(dir, "T-1", "base_branch"), "main");
});

test("a project that keeps one branch still gets a start: the task records where it began and the base it follows", async (t) => {
  const dir = project(t, "git.branch_per_task: false\n");
  const before = head(dir);
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "main");
  assert.equal(stateValue(dir, "T-1", "branch"), "main");
  assert.equal(stateValue(dir, "T-1", "base_commit"), before);
  assert.equal(stateValue(dir, "T-1", "base_branch"), "main");
});

test("a start in a worktree records the base branch, and the epic a spec names is its base in this checkout and there alike", linkScene, async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  const r = await start(dir, "T-1", "--worktree");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "base_branch"), "main");

  await openEpic(dir, "idea-x");
  await ok(dir, ["task", "new", "T-2"]);
  linkSpec(dir, "T-2", "idea-x");
  const w = await start(dir, "T-2", "--worktree");
  assert.equal(w.code, 0, w.err);
  assert.equal(stateValue(dir, "T-2", "base_branch"), "epic/idea-x");
  assert.ok(w.err.includes("task start: T-2 is cut from epic/idea-x; open its pull request into epic/idea-x"), w.err);
});

test("a configured base other than main is what the task is cut from and what is recorded", async (t) => {
  const dir = project(t);
  git(dir, "branch", "develop");
  setConfig(dir, "git.base_branch", "develop");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "base_branch"), "develop");
  assert.equal(stateValue(dir, "T-1", "base_commit"), head(dir, "develop"));
});

test("a base branch git would reject is refused before anything is created", async (t) => {
  const dir = project(t);
  setConfig(dir, "git.base_branch", "bad..name");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("git rejects the base branch name: bad..name"), both(r));
  assert.equal(branchOf(dir), "main");
  assert.ok(!/^(branch|base_commit|base_branch):/m.test(state(dir, "T-1")), "a refused start recorded branch, base_commit or base_branch");
});

test("when no base branch resolves, the branch is cut from HEAD, the only thing there is", async (t) => {
  const dir = project(t);
  git(dir, "branch", "-m", "main", "trunk");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "task/T-1");
  assert.equal(stateValue(dir, "T-1", "base_commit"), head(dir, "trunk"));
});

test("the branch template names the branch; one without {id}, one git rejects and one already taken are refused with the workspace kept", async (t) => {
  let dir = project(t);
  setConfig(dir, "git.branch_template", "wip/{id}-x");
  await ok(dir, ["task", "new", "T-1"]);
  assert.equal((await start(dir, "T-1")).code, 0);
  assert.equal(branchOf(dir), "wip/T-1-x");

  dir = project(t);
  setConfig(dir, "git.branch_template", "wip/fixed");
  await ok(dir, ["task", "new", "T-1"]);
  let r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("must contain {id}"), both(r));
  // The workspace survives: filing succeeded, only starting failed.
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-1"), "state")));
  assert.ok(!hasKey(dir, "T-1", "branch"));

  dir = project(t);
  setConfig(dir, "git.branch_template", "bad..{id}");
  await ok(dir, ["task", "new", "T-1"]);
  r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("git rejects the branch name"), both(r));
  assert.ok(!hasKey(dir, "T-1", "branch"));

  dir = project(t);
  git(dir, "branch", "task/T-1");
  await ok(dir, ["task", "new", "T-1"]);
  r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("branch already exists"), both(r));
  assert.equal(branchOf(dir), "main");
  assert.ok(!hasKey(dir, "T-1", "branch"));
});

// --- the freshest base ----------------------------------------------------------------------------------------------------------

test("a start prefers origin when the local base is behind, and does not take it as the branch's upstream", async (t) => {
  const dir = project(t);
  addOrigin(dir);
  // Move origin/main forward, leaving the local main where it is.
  git(dir, "checkout", "-q", "-b", "ahead");
  fs.writeFileSync(path.join(dir, "ahead.txt"), "ahead\n");
  commitAll(dir, "ahead");
  git(dir, "push", "-q", "origin", "ahead:main");
  git(dir, "checkout", "-q", "main");
  git(dir, "fetch", "-q", "origin");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("behind origin"), both(r));
  assert.equal(stateValue(dir, "T-1", "base_commit"), head(dir, "origin/main"));
  // The task branch is never pushed to origin/main, and `git status` would call it "ahead of origin/main".
  assert.ok(!fs.readFileSync(path.join(dir, ".git", "config"), "utf8").includes('[branch "task/T-1"]'), "the task branch tracks a remote branch");
});

test("a start refuses a local base and origin's that have diverged, and records nothing", async (t) => {
  const dir = project(t);
  addOrigin(dir);
  git(dir, "checkout", "-q", "-b", "theirs");
  fs.writeFileSync(path.join(dir, "theirs.txt"), "theirs\n");
  commitAll(dir, "theirs");
  git(dir, "push", "-q", "origin", "theirs:main");
  git(dir, "checkout", "-q", "main");
  fs.writeFileSync(path.join(dir, "ours.txt"), "ours\n");
  commitAll(dir, "ours");
  git(dir, "fetch", "-q", "origin");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("diverged"), both(r));
  assert.ok(!hasKey(dir, "T-1", "branch"));
});

test("an origin that cannot be reached warns and the start goes on with the refs this checkout has", async (t) => {
  const dir = project(t);
  git(dir, "remote", "add", "origin", path.join(dir, "no-such-remote"));
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("task start: could not fetch main from origin; using the refs this checkout has"), both(r));
  assert.equal(branchOf(dir), "task/T-1");
});

// --- a spec's epic is the base of its tasks ---------------------------------------------------------------------------------------

test("a task of a spec with an epic is cut from the epic, and says where its pull request goes", async (t) => {
  const dir = project(t);
  await openEpic(dir, "idea-x");
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "idea-x");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "task/T-1");
  assert.equal(stateValue(dir, "T-1", "base_branch"), "epic/idea-x");
  assert.equal(stateValue(dir, "T-1", "base_commit"), head(dir, "epic/idea-x"));
  assert.ok(r.err.includes("task start: T-1 is cut from epic/idea-x; open its pull request into epic/idea-x"), r.err);
  assert.ok(!r.err.includes("has no epic"), r.err);
});

test("a task of no spec says nothing about an epic", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.err.includes("is cut from"), r.err);
  assert.ok(!r.err.includes("has no epic"), r.err);
});

test("a spec with no epic notes it only while nothing of it has merged: a done item or a closed task of the spec silences the note", async (t) => {
  const dir = project(t);
  await ok(dir, ["spec", "new", "idea-x"]);
  git(dir, "checkout", "-q", "main");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "## Phase 1 — x\n\n- [ ] `T-1` — one\n- [ ] two — later\n");
  commitAll(dir, "add spec idea-x");
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "idea-x");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(r.err.includes("task start: spec idea-x has no epic; its tasks will merge into main"), r.err);
  assert.ok(!r.out.includes("has no epic"), r.out);

  // A done item in the roadmap: something of the spec has merged already.
  git(dir, "switch", "-q", "main");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "## Phase 1 — x\n\n- [x] `T-0` — done\n- [ ] `T-2` — two\n");
  commitAll(dir, "T-0 merged");
  await ok(dir, ["task", "new", "T-2"]);
  linkSpec(dir, "T-2", "idea-x");
  let n = await start(dir, "T-2");
  assert.equal(n.code, 0, n.err);
  assert.ok(!n.err.includes("has no epic"), n.err);

  // A closed task of the spec, the roadmap not yet ticked.
  git(dir, "switch", "-q", "main");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "## Phase 1 — x\n\n- [ ] `T-0` — done\n- [ ] `T-3` — three\n");
  commitAll(dir, "T-0 open in the roadmap");
  await ok(dir, ["task", "new", "T-0"]);
  linkSpec(dir, "T-0", "idea-x");
  await ok(dir, ["task", "set", "T-0", "class", "T0"]);
  await ok(dir, ["task", "set", "T-0", "status", "ready"]);
  await ok(dir, ["task", "set", "T-0", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", "T-0", "status", "consolidated"]);
  await ok(dir, ["task", "new", "T-3"]);
  linkSpec(dir, "T-3", "idea-x");
  n = await start(dir, "T-3");
  assert.equal(n.code, 0, n.err);
  assert.equal(stateValue(dir, "T-0", "status"), "consolidated");
  assert.ok(!n.err.includes("has no epic"), n.err);
});

test("the spec a task links to has to be readable and unambiguous: a missing roadmap, two Spec lines, two Epic lines, a finished epic", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "ghost");
  let r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: T-1 links to spec ghost, which this checkout does not have; switch to a branch that has it"), both(r));
  assert.ok(!hasKey(dir, "T-1", "branch"));

  await ok(dir, ["task", "new", "T-2"]);
  fs.appendFileSync(path.join(taskDir(dir, "T-2"), "task.md"), "Spec: .ai/specs/alpha/\nSpec: .ai/specs/beta/\n");
  r = await start(dir, "T-2");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: T-2 links to more than one spec; keep one Spec: line"), both(r));

  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "Epic: epic/a\nEpic: epic/b\n");
  await ok(dir, ["task", "new", "T-3"]);
  linkSpec(dir, "T-3", "idea-x");
  r = await start(dir, "T-3");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: spec idea-x declares more than one epic; keep one Epic: line"), both(r));

  writeFile(dir, ".ai/specs/idea-y/roadmap.md", "Epic: epic/idea-y — finished\n");
  await ok(dir, ["task", "new", "T-4"]);
  linkSpec(dir, "T-4", "idea-y");
  r = await start(dir, "T-4");
  assert.equal(r.code, 1);
  assert.ok(
    both(r).includes('task start: spec idea-y marks epic epic/idea-y finished; drop "— finished" from its Epic: line to cut tasks from it, or link the task to another spec'),
    both(r),
  );
  assert.ok(!hasKey(dir, "T-4", "branch"));
});

test("an open epic that is neither here nor on origin is refused naming how to create it", async (t) => {
  const dir = project(t);
  await ok(dir, ["spec", "new", "idea-x"]);
  commitAll(dir, "add spec idea-x");
  await ok(dir, ["spec", "epic", "idea-x"]);
  commitAll(dir, "declare epic");
  // Deliberately never run `jig spec epic idea-x` again: the branch is never cut.
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "idea-x");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task start: epic epic/idea-x of spec idea-x exists neither here nor on origin; push it, or create it with `jig spec epic idea-x`"), both(r));
  assert.ok(!hasKey(dir, "T-1", "branch"));
});

test("a start fetches on its own: an epic that only origin has is picked up without a manual fetch", async (t) => {
  const dir = project(t);
  addOrigin(dir, `${dir}.origin.git`);
  git(dir, "push", "-q", "origin", "main");
  await ok(dir, ["spec", "new", "idea-x"]);
  git(dir, "checkout", "-q", "main");
  commitAll(dir, "add spec idea-x");
  await ok(dir, ["spec", "epic", "idea-x"]);
  commitAll(dir, "declare epic");
  git(dir, "push", "-q", "origin", "main");
  await ok(dir, ["spec", "epic", "idea-x"]);
  // A second clone pushed the epic to origin; here it exists only as a branch this checkout never fetched.
  git(dir, "push", "-q", "origin", "epic/idea-x");
  git(dir, "branch", "-D", "epic/idea-x");
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "idea-x");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "base_branch"), "epic/idea-x");
});

test("an origin that cannot be reached warns for the base and the epic alike, and the epic is still the base", async (t) => {
  const dir = project(t);
  await openEpic(dir, "idea-x");
  git(dir, "remote", "add", "origin", path.join(dir, "no-such-remote"));
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir, "T-1", "idea-x");

  const r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("task start: could not fetch main from origin; using the refs this checkout has"), both(r));
  assert.ok(both(r).includes("task start: could not fetch epic/idea-x from origin; using the refs this checkout has"), both(r));
  assert.equal(stateValue(dir, "T-1", "base_branch"), "epic/idea-x");
});

// --- start follows the queue ----------------------------------------------------------------------------------------------------

test("a task another one outranks is refused naming the first, and the first starts; a first with no priority is named as such", async (t) => {
  const dir = project(t);
  await oooQueue(dir);

  let r = await start(dir, "T-2");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes('task start: first in the queue is task:T-1 (P2); to start T-2 instead: jig task start T-2 --out-of-order --reason "<why>"'), r.err);
  assert.equal(branchOf(dir), "main");
  assert.ok(!state(dir, "T-2").includes("base_commit:"));
  r = await start(dir, "T-1");
  assert.equal(r.code, 0, r.err);

  const other = project(t);
  await ok(other, ["task", "new", "T-1", "--goal", "first"]);
  await ok(other, ["task", "new", "T-2", "--goal", "second"]);
  await ok(other, ["queue", "set", "T-1", "--priority", "none"]);
  await ok(other, ["queue", "set", "T-2", "--priority", "none"]);
  r = await start(other, "T-2");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("first in the queue is task:T-1 (no priority); to start T-2 instead"), r.err);
});

test("--out-of-order with a reason starts the task, records the task it went ahead of and the reason, and leaves the other alone", async (t) => {
  const dir = project(t);
  await oooQueue(dir);

  const r = await start(dir, "T-2", "--out-of-order", "--reason", "T-1 waits for a review\tanswer");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "task/T-2");
  assert.ok(r.err.includes("T-2 was started ahead of task:T-1"), r.err);
  assert.equal(stateValue(dir, "T-2", "out_of_order_over"), "task:T-1");
  assert.equal(stateValue(dir, "T-2", "out_of_order_reason"), "T-1 waits for a review answer");
  assert.ok(!state(dir, "T-1").includes("out_of_order"));
});

test("--out-of-order of a task that needs no leave records nothing: first in the queue, or not queued at all", async (t) => {
  const dir = project(t);
  await oooQueue(dir);
  let r = await start(dir, "T-1", "--out-of-order", "--reason", "just in case");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("T-1 is first in the queue; --out-of-order was not needed and nothing was recorded"), r.err);
  assert.ok(!state(dir, "T-1").includes("out_of_order"));

  const other = project(t);
  await ok(other, ["task", "new", "T-1"]);
  await ok(other, ["task", "new", "T-2"]);
  await ok(other, ["queue", "set", "T-1", "--priority", "0"]);
  r = await start(other, "T-2", "--out-of-order", "--reason", "just in case");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("T-2 is not in the queue; --out-of-order was not needed and nothing was recorded"), r.err);
  assert.ok(!state(other, "T-2").includes("out_of_order"));
});

test("a task that is not queued is not asked about the order", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);
  await ok(dir, ["queue", "set", "T-1", "--priority", "0"]);

  const r = await start(dir, "T-2");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(dir), "task/T-2");
  assert.ok(!state(dir, "T-2").includes("out_of_order"));
});

test("--reason and --out-of-order come together, and the reason has a text; a refusal starts nothing", async (t) => {
  const dir = project(t);
  await oooQueue(dir);

  let r = await start(dir, "T-2", "--reason", "why");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("--reason gives the cause of --out-of-order; it needs --out-of-order"), r.err);
  r = await start(dir, "T-2", "--out-of-order");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes('task start: --out-of-order needs the reason: jig task start T-2 --out-of-order --reason "<why>"'), r.err);
  r = await start(dir, "T-2", "--out-of-order", "--reason", "   ");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("--out-of-order needs the reason"), r.err);
  r = await start(dir, "T-1", "--out-of-order", "--reason");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("--reason needs a text"), r.err);
  assert.equal(branchOf(dir), "main");
  assert.ok(!state(dir, "T-2").includes("base_commit:"));
});

test("the keys a start records are not writable by task set: base_branch, base_commit and the out-of-order pair", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  const before = state(dir, "T-1");
  for (const [key, value] of [
    ["base_branch", "epic/x"],
    ["base_commit", "deadbeef"],
    ["out_of_order_over", "task:T-2"],
    ["out_of_order_reason", "x"],
  ] as const) {
    const r = await jigTask(dir, ["set", "T-1", key, value]);
    assert.equal(r.code, 1);
    assert.ok(both(r).includes(`key is not writable: ${key}`), both(r));
  }
  assert.equal(state(dir, "T-1"), before);
});

test("a task listed with a base shows it only when it differs from the configured one", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  git(dir, "switch", "-q", "main");
  await ok(dir, ["task", "new", "T-2"]);
  await ok(dir, ["task", "start", "T-2"]);
  // `task set` refuses base_branch: the state file is edited directly.
  const file = path.join(taskDir(dir, "T-1"), "state");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^base_branch:.*$/m, "base_branch: epic/foo"));

  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("T-1 class=- status=active branch=task/T-1 base=epic/foo"), r.out);
  assert.ok(!r.out.includes("T-2 class=- status=active branch=task/T-2 base="), r.out);
});

test("the actions table offers a start out of order when the queue puts another first, and the command it offers is accepted", async (t) => {
  const dir = project(t);
  await oooQueue(dir);

  const r = await jig(dir, ["task", "list", "--json", "--all"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('{"id":"start","command":"jig task start T-2 --out-of-order --reason <text>","offered":true,"reason":null}'), r.out);
  assert.ok(r.out.includes('{"id":"start","command":"jig task start T-1","offered":true,"reason":null}'), r.out);
  const s = await start(dir, "T-2", "--out-of-order", "--reason", "go");
  assert.equal(s.code, 0, `start is offered but its command refused: ${s.err}`);
});

test("a task already in progress does not hold the queue, and a started task given a worktree is not refused by it", linkScene, async (t) => {
  const dir = project(t);
  await oooQueue(dir);
  await ok(dir, ["task", "new", "T-3"]);
  await ok(dir, ["queue", "set", "T-3", "--priority", "5"]);
  // T-1 is started: the queue now answers T-2, and T-3 is behind it.
  assert.equal((await start(dir, "T-1", "--worktree")).code, 0);
  let r = await start(dir, "T-3");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("first in the queue is task:T-2 (P4)"), r.err);
  // T-2 is the one the queue names, and starts without a reason.
  r = await start(dir, "T-2");
  assert.equal(r.code, 0, r.err);

  // A task started by hand while an unstarted one outranks it may still be given a worktree.
  const other = project(t);
  for (const id of ["T-1", "T-2", "T-3"]) await ok(other, ["task", "new", id]);
  await ok(other, ["queue", "set", "T-1", "--priority", "0"]);
  await ok(other, ["queue", "set", "T-2", "--priority", "3"]);
  await ok(other, ["queue", "set", "T-3", "--priority", "1"]);
  await ok(other, ["task", "start", "T-1"]);
  git(other, "checkout", "-q", "-b", "task/T-2", "main");
  fs.appendFileSync(path.join(taskDir(other, "T-2"), "state"), `branch: task/T-2\nbase_commit: ${head(other)}\n`);
  git(other, "checkout", "-q", "task/T-1");
  r = await start(other, "T-2", "--worktree");
  assert.equal(r.code, 0, r.err);
});

test("--out-of-order in a worktree is refused without it, and with it records both keys", linkScene, async (t) => {
  const dir = project(t);
  await oooQueue(dir);

  let r = await start(dir, "T-2", "--worktree");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("first in the queue is task:T-1 (P2)"), r.err);
  assert.equal(git(dir, "branch", "--list", "task/T-2"), "");

  r = await start(dir, "T-2", "--worktree", "--out-of-order", "--reason", "urgent for a customer");
  assert.equal(r.code, 0, r.err);
  assert.equal(branchOf(r.out.replace(/\n$/, "")), "task/T-2");
  assert.equal(stateValue(dir, "T-2", "out_of_order_over"), "task:T-1");
  assert.equal(stateValue(dir, "T-2", "out_of_order_reason"), "urgent for a customer");
});

test("--out-of-order of a task whose higher-ranked task is already started says so, not that it is first, and records nothing", linkScene, async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1", "--goal", "first"]);
  await ok(dir, ["task", "new", "T-2", "--goal", "second"]);
  await ok(dir, ["queue", "set", "T-1", "--priority", "1"]);
  await ok(dir, ["queue", "set", "T-2", "--priority", "1"]);

  let r = await start(dir, "T-2");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("first in the queue is task:T-1 (P1)"), r.err);
  r = await start(dir, "T-1", "--worktree");
  assert.equal(r.code, 0, r.err);

  r = await start(dir, "T-2", "--worktree", "--out-of-order", "--reason", "T-1 is long running");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.err.includes("T-2 is first in the queue"), r.err);
  assert.ok(r.err.includes("nothing the queue advises outranks T-2: task:T-1, above it, is in progress; --out-of-order was not needed and nothing was recorded"), r.err);
  assert.ok(!state(dir, "T-2").includes("out_of_order"));
});

// --- resume judges overlap against the task's own base -----------------------------------------------------------------------------

test("a resume judges overlap against the base the task was cut from, and against the configured base when none was recorded", async (t) => {
  const dir = project(t);
  const commitFile = (text: string, msg: string, file = "shared.txt"): void => {
    fs.writeFileSync(path.join(dir, file), text);
    commitAll(dir, msg);
  };
  // A task cut from an epic branch, not from main. A file the epic keeps changing after the fork overlaps; a change on
  // main, which the task never forked from, must not be mistaken for overlap.
  git(dir, "checkout", "-q", "-b", "epic/x");
  commitFile("v1\n", "epic: add shared.txt");
  git(dir, "checkout", "-q", "-b", "task/ov", "epic/x");
  commitFile("v1\nv2\n", "task: touch shared.txt");
  git(dir, "checkout", "-q", "epic/x");
  commitFile("v1\nv3\n", "epic: touch shared.txt again");
  git(dir, "checkout", "-q", "main");
  commitFile("unrelated\n", "main: unrelated change", "main-only.txt");
  git(dir, "checkout", "-q", "task/ov");

  const paused = { paused: "true", paused_at: "2026-11-20" };
  fixtureTask(dir, "ov", "task/ov", "active", { base_branch: "epic/x", ...paused });
  let r = await jigTask(dir, ["resume", "ov"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("overlap: 1 files you changed also changed on epic/x"), r.out);
  assert.ok(r.out.includes("shared.txt"), r.out);

  // The same task with no base recorded (a workspace from before the field existed): judged against main, the epic's own
  // change to shared.txt is not overlap.
  fixtureTask(dir, "ov", "task/ov", "active", paused);
  r = await jigTask(dir, ["resume", "ov"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("overlap:"), r.out);
  assert.equal(readFile(dir, "shared.txt"), "v1\nv2\n");
});
