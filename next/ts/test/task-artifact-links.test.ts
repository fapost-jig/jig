// What `jig task artifact`, `artifacts` and every other writer of a task's workspace do with a link on the way
// (core/task/workspace.ts): a link is judged by where it leads, never by its shape. One that leads outside the repository is
// refused before a byte is written there; one into another checkout of this repository (a worktree's borrowed task directory,
// a coordinator's shared workspace) keeps working; a task that is itself a link is unsupported; and `start --worktree` that
// fails undoes what it made. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-0029 (a worktree
// borrows the task directory by link and never writes through it by path).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig, jigTask, ok, readFile, state, taskDir, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { both, linkScene, nestedProject, startFiled, startWorktree } from "./task-worktree-helpers.ts";
import { proc } from "./helpers.ts";

const NOT_OURS = "which is no checkout of this repository";

/** Where the tests put what a planted link leads to: beside the project, outside the repository. */
const outsideOf = (dir: string): string => path.join(path.dirname(dir), "outside");

/** A link to a directory, as `plant_dir_link` of the bash tests plants one. */
function plant(target: string, link: string): void {
  fs.symlinkSync(fs.realpathSync(target), link, "dir");
}

/** One value standing for every file under `dir`: its names and its bytes. */
function sum(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}\n${fs.readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.join("\u0000");
}

/** The command exits 1 with the refusal, and what is outside the repository is exactly as it was. */
async function refusedOnPlantedLink(label: string, dir: string, argv: readonly string[], o: { stdin?: string } = {}): Promise<void> {
  const before = sum(outsideOf(dir));
  const r = await jig(dir, argv, o);
  assert.equal(r.code, 1, `${label}: ${both(r)}`);
  assert.ok(both(r).includes(NOT_OURS), `${label}: ${both(r)}`);
  assert.equal(sum(outsideOf(dir)), before, `${label} changed a file outside the repository`);
}

/** The tasks directory moved outside the repository and a link to it left where it was. */
function plantTasksLink(dir: string): void {
  const outside = outsideOf(dir);
  fs.mkdirSync(outside);
  fs.cpSync(path.join(dir, ".ai", "workspace", "tasks"), outside, { recursive: true });
  fs.rmSync(path.join(dir, ".ai", "workspace", "tasks"), { recursive: true, force: true });
  plant(outside, path.join(dir, ".ai", "workspace", "tasks"));
}

test("every writer refuses a tasks directory that leads outside the repository, and leaves what is outside as it was", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);
  writeFile(dir, "msg.txt", "msg\n");
  plantTasksLink(dir);
  writeFile(dir, "dirty.txt", "dirty\n");

  const same = (label: string, ...argv: string[]): Promise<void> => refusedOnPlantedLink(label, dir, argv);
  await same("set", "task", "set", "T-1", "class", "T2");
  await same("abandon", "task", "abandon", "T-1");
  await same("pause", "task", "pause", "T-1", "--reason", "why");
  await same("pause-stash", "task", "pause", "T-1", "--stash");
  assert.equal(git(dir, "stash", "list"), "", "pause --stash stashed before the refusal");
  assert.ok(fs.existsSync(path.join(dir, "dirty.txt")));
  await same("resume", "task", "resume", "T-1");
  await same("gate", "task", "gate", "T-1", "approved", "--by", "agent");
  await same("receipt", "task", "receipt", "T-1", "--stage", "review");
  await same("finding-add", "task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "s");
  await same("finding-set", "task", "finding", "set", "T-1", "F1", "fixed");
  await same("autopilot-start", "task", "autopilot", "T-1", "start");
  await same("autopilot-stage", "task", "autopilot", "T-1", "stage", "implement");
  await same("autopilot-repair", "task", "autopilot", "T-1", "repair", "--reason", "r");
  await same("autopilot-stop", "task", "autopilot", "T-1", "stop", "--reason", "r");
  await same("autopilot-decide", "task", "autopilot", "T-1", "decide", "--reason", "r");
  await same("autopilot-resume", "task", "autopilot", "T-1", "resume", "--answer", "a");
  await same("autopilot-end", "task", "autopilot", "T-1", "end");
  await same("start", "task", "start", "T-2");
  await same("start-worktree", "task", "start", "T-2", "--worktree");
  await same("bootstrap", "task", "bootstrap", "T-1");
  await same("ship", "task", "ship", "T-1", "--message-file", "msg.txt");
  await refusedOnPlantedLink("artifact-write", dir, ["task", "artifact", "write", "T-1", "plan", "--from", "msg.txt"]);
  await refusedOnPlantedLink("artifact-append", dir, ["task", "artifact", "append", "T-1", "plan", "--from", "msg.txt"]);
  await same("new", "task", "new", "T-3");
  assert.ok(!fs.existsSync(path.join(outsideOf(dir), "T-3", "state")));
  assert.deepEqual(fs.readdirSync(outsideOf(dir)).sort(), ["T-1", "T-2"], "a task directory appeared outside");
});

test("a tasks directory that is a link leading outside is refused by artifact write, append and artifacts, naming where it leads", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  plantTasksLink(dir);
  const real = fs.realpathSync(outsideOf(dir));

  for (const verb of ["write", "append"]) {
    const r = await jig(dir, ["task", "artifact", verb, "T-1", "plan"], { stdin: "planted\n" });
    assert.equal(r.code, 1, verb);
    assert.ok(both(r).includes(`task artifact: .ai/workspace/tasks leads to ${real}`), both(r));
    assert.ok(both(r).includes(NOT_OURS), both(r));
    assert.ok(!fs.existsSync(path.join(real, "T-1", "plan.md")), `${verb} wrote outside`);
  }
  const a = await jigTask(dir, ["artifacts", "T-1"]);
  assert.equal(a.code, 1);
  assert.ok(both(a).includes("task artifacts: .ai/workspace/tasks leads to"), both(a));
});

test("a link at .ai/workspace leading outside is judged the same way: writers refuse it, task new makes nothing there", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const outside = outsideOf(dir);
  fs.mkdirSync(outside);
  fs.cpSync(path.join(dir, ".ai", "workspace"), outside, { recursive: true });
  fs.rmSync(path.join(dir, ".ai", "workspace"), { recursive: true, force: true });
  plant(outside, path.join(dir, ".ai", "workspace"));

  await refusedOnPlantedLink("artifact-write", dir, ["task", "artifact", "write", "T-1", "plan"], { stdin: "planted\n" });
  assert.ok(!fs.existsSync(path.join(outside, "tasks", "T-1", "plan.md")));
  await refusedOnPlantedLink("set", dir, ["task", "set", "T-1", "class", "T2"]);
  await refusedOnPlantedLink("new", dir, ["task", "new", "T-3"]);
  await refusedOnPlantedLink("pause", dir, ["task", "pause", "T-1"]);
  assert.ok(!fs.existsSync(path.join(outside, "tasks", "T-3", "state")));
});

test("task new makes no tasks directory through a workspace link that leads outside to a directory without tasks", linkScene, async (t) => {
  const dir = nestedProject(t);
  fs.rmSync(path.join(dir, ".ai", "workspace"), { recursive: true, force: true });
  fs.mkdirSync(outsideOf(dir));
  plant(outsideOf(dir), path.join(dir, ".ai", "workspace"));

  const r = await jigTask(dir, ["new", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("task new: .ai/workspace leads to"), both(r));
  assert.ok(both(r).includes(NOT_OURS), both(r));
  assert.ok(!fs.existsSync(path.join(outsideOf(dir), "tasks")), "a tasks directory appeared outside");
});

test("a task directory that is itself a link to somewhere else is refused by its writers", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const outside = outsideOf(dir);
  fs.mkdirSync(outside);
  fs.renameSync(taskDir(dir, "T-1"), path.join(outside, "T-1"));
  plant(path.join(outside, "T-1"), taskDir(dir, "T-1"));

  const r = await jigTask(dir, ["set", "T-1", "class", "T2"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("linked task workspace is unsupported"), both(r));
  assert.ok(!readFile(outside, "T-1/state").includes("class: T2"));
});

test("a write through a workspace link into another worktree of this repository keeps working, and reports an absolute path", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const owner = fs.realpathSync(dir);
  git(dir, "worktree", "add", "-q", "../coord");
  const coord = fs.realpathSync(path.join(path.dirname(dir), "coord"));
  fs.rmSync(path.join(coord, ".ai", "workspace"), { recursive: true, force: true });
  plant(path.join(owner, ".ai", "workspace"), path.join(coord, ".ai", "workspace"));

  const r = await jig(coord, ["task", "artifact", "write", "T-1", "plan"], { stdin: "from the coordinator\n" });
  assert.equal(r.code, 0, both(r));
  assert.equal(readFile(owner, ".ai/workspace/tasks/T-1/plan.md"), "from the coordinator\n");
  assert.equal(r.out, `${path.join(owner, ".ai", "workspace", "tasks", "T-1", "plan.md").split(path.sep).join("/")}\n`);
});

// --- the links `start --worktree` makes ------------------------------------------------------------------------------------------

test("a worktree writes through the task directory it borrowed, and reports the owner's absolute path", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  const owner = fs.realpathSync(path.join(dir, ".ai", "workspace", "tasks", "T-1"));

  const r = await jig(wt, ["task", "artifact", "write", "T-1", "plan", "--from", "-"], { stdin: "plan written from the worktree\n" });
  assert.equal(r.code, 0, both(r));
  // Absolute: the destination is outside the worktree, so a relative path would be read against the wrong root.
  assert.equal(r.out, `${owner.split(path.sep).join("/")}/plan.md\n`);
  assert.equal(fs.readFileSync(path.join(owner, "plan.md"), "utf8"), "plan written from the worktree\n");
  // The worktree sees it too, only because the link resolves there.
  assert.equal(fs.readFileSync(path.join(wt, ".ai", "workspace", "tasks", "T-1", "plan.md"), "utf8"), "plan written from the worktree\n");
});

test("artifacts --json and artifact read find a task's workspace from the worktree as from the owner", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  const { wt } = await startFiled(dir, "T-1");
  writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", "plan in the workspace\n");

  for (const cwd of [dir, wt]) {
    const a = await jigTask(cwd, ["artifacts", "T-1", "--json"]);
    assert.equal(a.code, 0, a.err);
    assert.ok(a.out.includes('{"kind":"plan","state":"present",'), a.out);
    const j = await jigTask(cwd, ["artifact", "read", "T-1", "plan", "--json"]);
    assert.equal(j.code, 0, j.err);
    assert.ok(j.out.includes('"content":"plan in the workspace\\n"}}'), j.out);
  }
});

test("a task that is a link inside the borrowed directory is refused from the worktree, and nothing is written through it", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  assert.ok(fs.lstatSync(path.join(wt, ".ai", "workspace", "tasks")).isSymbolicLink(), "the worktree did not borrow the task directory");
  const outside = outsideOf(dir);
  fs.mkdirSync(outside);
  fs.renameSync(taskDir(dir, "T-1"), path.join(outside, "T-1"));
  plant(path.join(outside, "T-1"), taskDir(dir, "T-1"));

  const r = await jig(wt, ["task", "artifact", "write", "T-1", "plan"], { stdin: "planted\n" });
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("linked task workspace is unsupported"), both(r));
  assert.ok(!fs.existsSync(path.join(outside, "T-1", "plan.md")));
});

test("writers work through the links Jig makes: a worktree's borrowed task directory and a coordinator's shared workspace", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  const owner = fs.realpathSync(dir);
  const ws = path.join(owner, ".ai", "workspace", "tasks", "T-1");
  assert.ok(fs.lstatSync(path.join(wt, ".ai", "workspace", "tasks")).isSymbolicLink());

  let r: Result = await jigTask(wt, ["set", "T-1", "class", "T2"]);
  assert.equal(r.code, 0, both(r));
  assert.match(fs.readFileSync(path.join(ws, "state"), "utf8"), /^class: T2$/m);
  r = await jigTask(wt, ["autopilot", "T-1", "start"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(fs.existsSync(path.join(ws, "autopilot")));

  git(dir, "worktree", "add", "-q", "../coord");
  const coord = fs.realpathSync(path.join(path.dirname(dir), "coord"));
  fs.rmSync(path.join(coord, ".ai", "workspace"), { recursive: true, force: true });
  plant(path.join(owner, ".ai", "workspace"), path.join(coord, ".ai", "workspace"));
  r = await jigTask(coord, ["finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "s"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(fs.readFileSync(path.join(ws, "findings"), "utf8").includes("F1"));
});

// A directory git cannot write into, and a user who is not exempt from it: neither holds on Windows or for root.
const readonlyDirs = { skip: process.platform === "win32" || process.getuid?.() === 0 ? "a read-only directory still takes a write here (Windows, or root)" : false };

test("a worktree start that cannot create the directory leaves nothing behind: no branch, no record, and a retry works", readonlyDirs, async (t) => {
  const dir = nestedProject(t);
  const root = path.join(path.dirname(dir), "repo.worktrees");
  fs.mkdirSync(root);
  fs.chmodSync(root, 0o555);
  await ok(dir, ["task", "new", "T-1"]);

  let r: Result;
  try {
    r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  } finally {
    fs.chmodSync(root, 0o755);
  }
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("could not create worktree"), both(r));
  // `git worktree add -b` makes the branch before the directory: without an undo, every retry died on "branch already exists".
  assert.equal(proc("git", ["rev-parse", "--verify", "--quiet", "refs/heads/task/T-1"], { cwd: dir }).code, 1, "the branch of a failed start was left behind");
  assert.ok(!/^branch:/m.test(state(dir, "T-1")), "a failed start recorded a branch");

  r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 0, both(r));
});

test("a worktree start whose workspace cannot be linked undoes itself: no worktree, no branch, a retry can work", linkScene, async (t) => {
  const dir = nestedProject(t);
  // A tracked *file* named .ai/workspace makes the link impossible in the new checkout without touching this one.
  const blob = proc("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: "not a directory\n" }).stdout.trim();
  git(dir, "update-index", "--add", "--cacheinfo", `100644,${blob},.ai/workspace`);
  git(dir, "commit", "-q", "-m", "a file where the workspace directory belongs");
  await ok(dir, ["task", "new", "T-1"]);

  const r = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("could not link the workspace"), both(r));
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), "repo.worktrees", "T-1")));
  assert.equal(proc("git", ["rev-parse", "--verify", "--quiet", "refs/heads/task/T-1"], { cwd: dir }).code, 1, "the branch of a failed start was left behind");
  assert.ok(!git(dir, "worktree", "list", "--porcelain").includes("repo.worktrees"));
});

test("pause --stash refuses a task checked out in a worktree: the changes here are somebody else's, and the task is not marked paused", linkScene, async (t) => {
  const dir = nestedProject(t);
  await startWorktree(dir, "T-1");
  fs.appendFileSync(path.join(dir, "README.md"), "unrelated\n");

  const r = await jigTask(dir, ["pause", "T-1", "--stash"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("T-1 is on task/T-1"), both(r));
  assert.ok(git(dir, "status", "--porcelain").includes("README.md"));
  assert.equal(git(dir, "stash", "list"), "");
  assert.ok(!/^paused:/m.test(state(dir, "T-1")), "a refused pause marked the task paused");
});
