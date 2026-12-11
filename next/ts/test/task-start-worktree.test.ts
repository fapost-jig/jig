// `jig task start --worktree` (core/task/start.ts; adr-0029): a task cut in a worktree of its own that borrows this checkout's
// task workspaces by link, a started task moved out of this checkout, the refusals, the shape of the link by what git
// ignores, and what the commands that read the workspace do through the link. Moved from tests/task.t.sh (task
// bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig, jigTask, ok, started, taskProject, taskDir, writeFile } from "./task-helpers.ts";
import { cleanEnv, packageRoot, portPath, proc } from "./helpers.ts";
import { both, commitAll, dirt, linkScene, nestedProject, startFiled, startWorktree } from "./task-worktree-helpers.ts";

const isLink = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** The path `<parent>/repo.worktrees/<id>` as the port prints it. */
const wtPath = (dir: string, id: string): string => portPath(path.join(fs.realpathSync(path.dirname(dir)), "repo.worktrees", id));

const branchOf = (tree: string): string => git(tree, "symbolic-ref", "--short", "HEAD").trim();

test("a worktree start leaves the work in progress in this checkout alone", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");
  await ok(dir, ["task", "new", "T-2"]);

  const { r, wt } = await startFiled(dir, "T-2");
  assert.equal(r.code, 0, r.err);
  assert.equal(wt, wtPath(dir, "T-2"));
  assert.ok(r.err.includes(`open a new agent session in ${wt}`), r.err);
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(git(dir, "status", "--porcelain").includes("README.md"));
  assert.equal(branchOf(wt), "task/T-2");
});

// --- a started task moved out of this checkout ----------------------------------------------------------------------------

test("a started task is moved out of this checkout: the commits ride with the branch, the record is untouched", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  commitAll(dir, "work on T-1");
  const before = git(dir, "rev-parse", "HEAD");
  const stateBefore = fs.readFileSync(path.join(taskDir(dir, "T-1"), "state"), "utf8");

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 0, r.err);
  const wt = r.out.replace(/\n$/, "");
  assert.equal(wt, wtPath(dir, "T-1"));
  assert.ok(r.err.includes("moved to its own worktree; this checkout is on main now"), r.err);
  assert.equal(branchOf(wt), "task/T-1");
  assert.equal(git(wt, "rev-parse", "HEAD"), before);
  assert.equal(branchOf(dir), "main");
  assert.equal(fs.readFileSync(path.join(taskDir(dir, "T-1"), "state"), "utf8"), stateBefore);
  assert.ok(fs.existsSync(path.join(wt, ".ai", "workspace", "tasks", "T-1", "state")), "workspace not linked");
});

test("moving a started task is refused from a dirty tree, and nothing is changed", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("uncommitted changes"), both(r));
  assert.ok(both(r).includes("jig task pause T-1 --stash"), both(r));
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), "repo.worktrees", "T-1")), "a worktree was left behind");
});

test("moving a started task is refused when its base branch is checked out elsewhere", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  git(dir, "worktree", "add", "-q", path.join(path.dirname(dir), "elsewhere"), "main");

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("cannot leave task/T-1 here"), both(r));
  assert.equal(branchOf(dir), "task/T-1");
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), "repo.worktrees", "T-1")), "a worktree was left behind");
});

test("a started task that is not checked out here needs no switch to be moved", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  git(dir, "switch", "-q", "main");

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.err.includes("this checkout is on"), r.err);
  assert.equal(branchOf(r.out.replace(/\n$/, "")), "task/T-1");
  assert.equal(branchOf(dir), "main");
});

test("a task already in a worktree says where it is", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);

  const again = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(again.code, 1);
  assert.ok(both(again).includes(`already on task/T-1 in its own worktree: ${wt}`), both(again));
});

test(
  "when the worktree cannot be made, this checkout is put back on the task's branch",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs a directory that cannot be written, which this user can always write" : false },
  async (t) => {
    const dir = nestedProject(t);
    await started(dir, "T-1");
    const root = path.join(path.dirname(dir), "repo.worktrees");
    fs.mkdirSync(root);
    fs.chmodSync(root, 0o555);

    let r;
    try {
      r = await jigTask(dir, ["start", "T-1", "--worktree"]);
    } finally {
      fs.chmodSync(root, 0o755);
    }
    assert.equal(r.code, 1);
    assert.equal(branchOf(dir), "task/T-1");
    git(dir, "rev-parse", "--verify", "--quiet", "refs/heads/task/T-1");
  },
);

// --- the borrowed workspace --------------------------------------------------------------------------------------------------

test("the worktree borrows the whole task directory by link, and the task is current there with a clean tree", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  const owner = fs.realpathSync(taskDir(dir, "T-1"));
  const tasks = fs.realpathSync(path.join(dir, ".ai", "workspace", "tasks"));

  // The whole directory, not the one task: a task filed from inside the worktree must land beside every other one.
  assert.ok(isLink(path.join(wt, ".ai", "workspace", "tasks")), "the worktree has no link to the task directory");
  assert.equal(fs.realpathSync(path.join(wt, ".ai", "workspace", "tasks")), tasks);
  assert.equal(fs.realpathSync(path.join(wt, ".ai", "workspace", "tasks", "T-1")), owner);
  const state = fs.readFileSync(path.join(owner, "state"), "utf8");
  assert.match(state, /^branch: task\/T-1$/m);
  assert.match(state, /^base_commit: [0-9a-f]{40}$/m);
  assert.equal((await ok(wt, ["task", "current"])).trim(), "T-1");
  assert.equal(dirt(wt), "");
});

test("a task filed from inside a worktree is filed where every other task is, and outlives the worktree", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");

  const filed = await jigTask(wt, ["new", "T-2"]);
  assert.equal(filed.code, 0, filed.err);
  assert.ok((await ok(dir, ["task", "show", "T-2"])).includes("task_id: T-2"));
  assert.ok(fs.statSync(taskDir(dir, "T-2")).isDirectory(), "T-2 was not filed in the owning checkout");
  assert.ok(!isLink(taskDir(dir, "T-2")), "T-2 should be a workspace, not a link");

  git(dir, "worktree", "remove", wt);
  assert.equal(git(dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "git still lists a worktree after the only one was removed");
  assert.ok((await ok(dir, ["task", "show", "T-2"])).includes("task_id: T-2"));
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-1"), "state")));
  assert.ok(fs.existsSync(path.join(taskDir(dir, "T-2"), "state")));
});

test("a worktree shows the tasks filed outside it", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  const { wt } = await startWorktree(dir, "T-1");

  assert.ok((await ok(wt, ["task", "show", "T-2"])).includes("task_id: T-2"));
  assert.ok((await ok(wt, ["status"])).includes("task T-2"));
});

test("the link's shape follows what git ignores: one task where the rule names a directory, the whole directory otherwise", linkScene, async (t) => {
  const dir = nestedProject(t);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/tasks/\n.ai/runtime\n.ai/config.local.yaml\n");
  commitAll(dir, "ignore the task directory as a directory");

  // A rule ending in `/` matches a directory and not a link, so a directory link would read as untracked here.
  const first = await startWorktree(dir, "T-1");
  assert.ok(!isLink(path.join(first.wt, ".ai", "workspace", "tasks")), "the task directory must not be linked here");
  assert.ok(isLink(path.join(first.wt, ".ai", "workspace", "tasks", "T-1")), "the one-task link is missing");
  assert.equal(dirt(first.wt), "");

  // One character less in the rule: `.ai/workspace` matches the parent and covers the link either way.
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace\n.ai/runtime\n.ai/config.local.yaml\n");
  commitAll(dir, "ignore the workspace as a path, link or directory");
  const second = await startWorktree(dir, "T-2");
  assert.ok(isLink(path.join(second.wt, ".ai", "workspace", "tasks")), "the task directory was not borrowed whole");
  assert.equal(dirt(second.wt), "");
});

test("a task is not filed from a worktree that keeps its own task directory: it would be invisible to the owner", linkScene, async (t) => {
  const dir = nestedProject(t);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/tasks/\n.ai/runtime\n.ai/config.local.yaml\n");
  commitAll(dir, "ignore the task directory as a directory");
  const { wt } = await startWorktree(dir, "T-1");

  const r = await jigTask(wt, ["new", "T-2"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes(`would be invisible to ${portPath(fs.realpathSync(dir))}`), both(r));
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "workspace", "tasks", "T-2")), "a stranded workspace was created anyway");
  assert.ok(!fs.existsSync(taskDir(dir, "T-2")), "the refusal should file nothing");
});

test("jig task artifacts reads the borrowed workspace from inside the worktree", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  const { wt } = await startFiled(dir, "T-1");
  writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", "design\n");

  const r = await jigTask(wt, ["artifacts", "T-1"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("task: T-1; class: T2"), both(r));
  assert.ok(both(r).includes("plan           present"), both(r));
});

test("jig task list shows the worktree and what waits for review", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  fs.writeFileSync(path.join(wt, "new.txt"), "new\n");

  const r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`T-1 class=- status=active branch=task/T-1 worktree=${wt} uncommitted=1`), r.out);
});

// --- where the worktree is cut from and put --------------------------------------------------------------------------------

test("the worktree branches from the base, not from the branch checked out here", linkScene, async (t) => {
  const dir = nestedProject(t);
  git(dir, "checkout", "-q", "-b", "unrelated");
  fs.writeFileSync(path.join(dir, "unrelated.txt"), "unrelated\n");
  commitAll(dir, "unrelated work");

  const { wt } = await startWorktree(dir, "T-1");
  const main = git(dir, "rev-parse", "main");
  assert.equal(git(wt, "rev-parse", "HEAD"), main);
  const base = fs.readFileSync(path.join(taskDir(dir, "T-1"), "state"), "utf8").match(/^base_commit: (.*)$/m)?.[1];
  assert.equal(`${base}\n`, main);
});

test("an epic commit that was never pushed is carried into every branch a wave cuts", linkScene, async (t) => {
  const dir = nestedProject(t);
  git(dir, "clone", "-q", "--bare", ".", `${dir}.origin.git`);
  git(dir, "remote", "add", "origin", `${dir}.origin.git`);
  git(dir, "fetch", "-q", "origin");
  writeFile(dir, ".ai/specs/alpha/roadmap.md", "# alpha\nEpic: epic/alpha\n");
  commitAll(dir, "declare the epic");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "-b", "epic/alpha");
  git(dir, "push", "-q", "origin", "epic/alpha");
  git(dir, "fetch", "-q", "origin");

  // The coordinator files the wave: both tags in one commit, left unpushed.
  fs.appendFileSync(path.join(dir, ".ai", "specs", "alpha", "roadmap.md"), "\n## Phase 1 — First\n\n- [ ] `T-a` — Alpha — goal\n- [ ] `T-b` — Bravo — goal\n");
  for (const id of ["T-a", "T-b"]) {
    await ok(dir, ["task", "new", id]);
    fs.appendFileSync(path.join(taskDir(dir, id), "task.md"), "Spec: .ai/specs/alpha/ — Phase 1\n");
  }
  git(dir, "add", ".ai/specs/alpha/roadmap.md");
  git(dir, "commit", "-q", "-m", "file wave 1");
  const tags = git(dir, "rev-parse", "HEAD");
  assert.equal(proc("git", ["merge-base", "--is-ancestor", tags.trim(), "origin/epic/alpha"], { cwd: dir }).code, 1, "the wave commit was expected to be local only");

  const a = await startFiled(dir, "T-a");
  const b = await startFiled(dir, "T-b");
  assert.equal(a.r.code, 0, a.r.err);
  assert.equal(b.r.code, 0, b.r.err);
  assert.equal(git(a.wt, "rev-parse", "HEAD"), tags);
  assert.equal(git(b.wt, "rev-parse", "HEAD"), tags);
  for (const id of ["T-a", "T-b"]) assert.match(fs.readFileSync(path.join(taskDir(dir, id), "state"), "utf8"), new RegExp(`^base_commit: ${tags.trim()}$`, "m"));
  assert.ok(fs.readFileSync(path.join(a.wt, ".ai", "specs", "alpha", "roadmap.md"), "utf8").includes("`T-b`"), "T-a's worktree is missing the wave's tags");
  assert.ok(fs.readFileSync(path.join(b.wt, ".ai", "specs", "alpha", "roadmap.md"), "utf8").includes("`T-a`"), "T-b's worktree is missing the wave's tags");
});

test("the worktree goes under git.worktree_root when one is configured", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "git.worktree_root: ../elsewhere\n" });

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(wt, portPath(path.join(fs.realpathSync(path.dirname(dir)), "elsewhere", "T-1")));
});

// --- refusals ---------------------------------------------------------------------------------------------------------------------

test("a worktree path that already exists is refused and no branch is recorded", async (t) => {
  const dir = nestedProject(t);
  fs.mkdirSync(path.join(path.dirname(dir), "repo.worktrees", "T-1"), { recursive: true });
  await ok(dir, ["task", "new", "T-1"]);

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("worktree path already exists"), both(r));
  assert.doesNotMatch(fs.readFileSync(path.join(taskDir(dir, "T-1"), "state"), "utf8"), /^branch:/m);
});

test("--worktree is refused on a project that keeps one branch, where git cannot check it out twice", async (t) => {
  const dir = nestedProject(t, { config: "git.branch_per_task: false\n" });
  await ok(dir, ["task", "new", "T-1"]);

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("--worktree needs git.branch_per_task: true"), both(r));
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), "repo.worktrees", "T-1")));
});

test(
  "--worktree is refused where no directory link can be made, leaving no branch, no worktree and no record",
  { skip: process.platform === "win32" ? "the link probe lives in TMPDIR on POSIX only" : false },
  async (t) => {
    const dir = nestedProject(t);
    await ok(dir, ["task", "new", "T-1"]);

    // The probe is made once per process, under TMPDIR: a fresh process with a TMPDIR that cannot be written finds no link.
    const r = proc(process.execPath, [path.join(packageRoot, "src", "cli", "main.ts"), "task", "start", "T-1", "--worktree"], {
      cwd: dir,
      env: cleanEnv({ HOME: dir, TMPDIR: path.join(dir, "no-such-tmpdir") }),
    });
    assert.equal(r.code, 1, r.stderr);
    assert.ok(r.stderr.includes("--worktree needs a directory link"), r.stderr);
    assert.ok(!fs.existsSync(path.join(path.dirname(dir), "repo.worktrees", "T-1")));
    assert.notEqual(proc("git", ["rev-parse", "--verify", "--quiet", "refs/heads/task/T-1"], { cwd: dir }).code, 0, "the branch of a refused start was left behind");
    assert.doesNotMatch(fs.readFileSync(path.join(taskDir(dir, "T-1"), "state"), "utf8"), /^branch:/m);
  },
);

test("a start refused for a dirty tree offers the worktree, unless the project keeps one branch", async (t) => {
  const dir = nestedProject(t);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");
  await ok(dir, ["task", "new", "T-1"]);
  const r = await jigTask(dir, ["start", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("jig task start T-1 --worktree"), both(r));

  const shared = nestedProject(t, { config: "git.branch_per_task: false\n" });
  fs.appendFileSync(path.join(shared, "README.md"), "dirty\n");
  await ok(shared, ["task", "new", "T-1"]);
  const s = await jigTask(shared, ["start", "T-1"]);
  assert.equal(s.code, 1);
  assert.ok(!both(s).includes("--worktree"), both(s));
});

// --- a linked task workspace that is not the task's own in another worktree -----------------------------------------------------

/** A project whose task T-1 is a link to a directory elsewhere: the one link the workspace commands refuse. */
function linkedElsewhere(t: Parameters<typeof taskProject>[0]): string {
  const dir = taskProject(t);
  writeFile(dir, "elsewhere/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\n");
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(path.join(dir, "elsewhere", "T-1"), path.join(dir, ".ai", "workspace", "tasks", "T-1"));
  return dir;
}

test("jig task artifacts refuses a linked workspace that leads anywhere else", linkScene, async (t) => {
  const dir = linkedElsewhere(t);

  const r = await jigTask(dir, ["artifacts", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("linked task workspace is unsupported"), both(r));
});

test("jig task artifact write and append refuse a linked workspace that leads anywhere else, before touching it", linkScene, async (t) => {
  const dir = linkedElsewhere(t);

  for (const verb of ["write", "append"]) {
    const r = await jig(dir, ["task", "artifact", verb, "T-1", "plan"], { stdin: "nope\n" });
    assert.equal(r.code, 1, verb);
    assert.ok(both(r).includes("linked task workspace is unsupported"), both(r));
    assert.ok(!fs.existsSync(path.join(dir, "elsewhere", "T-1", "plan.md")), `${verb} wrote through the link`);
  }
});

