// Task kept-worktree-reason: when housekeeping keeps a worktree, `jig status --json` says why and names the step that helps, and
// doing the step lets the next housekeeping remove the worktree. Each reason housekeeping can give is produced by a real run on a
// real git repository (the helpers of hk-tree-worktrees.test.ts), read back through `jig status --json`, and then settled the way
// the item's `todo` says. What housekeeping keeps and deletes is hk-tree-*.test.ts's; this file only reads what it says.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, hkPlainProject, housekeeping, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { foreignWorktreeTask, hasBranch, ignoring, nestedRepo, physical, treeProject, worktreeTask } from "./hk-tree-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import type { JigOpts } from "./task-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import type { ExecFn } from "../src/core/exec.ts";

const at = (dir: string, rel: string): string => path.join(dir, rel);
const log = (dir: string): string => fs.readFileSync(runtimePath(dir, "housekeeping.log"), "utf8");

interface Kept {
  kind: string;
  subject: { type: string; id: string | null };
  tasks: string[];
  title: string;
  detail: string | null;
  todo: string;
  kept: { reason: string | null; cause: string | null; worktrees: Array<{ task: string; path: string | null; ignored: string | null; holds: string | null; said: string | null }> };
}

/** The items of `jig status --json` about kept worktrees. */
async function keptItems(dir: string): Promise<Kept[]> {
  const r = await jig(dir, ["status", "--json"]);
  assert.equal(r.code, 0, r.err);
  const items = (JSON.parse(r.out) as { data: { attention: Kept[] } }).data.attention;
  return items.filter((i) => i.kind === "worktree-kept" || i.kind === "worktrees-kept");
}

/** The worktree's path as `jig status` words it: relative to the project, with forward slashes. */
const rel = (dir: string, wt: string): string => path.relative(physical(dir), wt).split(path.sep).join("/");

/** A housekeeping run, and the one item it left about a kept worktree. */
async function keptOnce(dir: string, o: JigOpts = {}): Promise<Kept> {
  const r = await housekeeping(dir, ["--verbose"], o);
  assert.ok(r.code === 0 || r.code === 3, outOf(r));
  const items = await keptItems(dir);
  assert.equal(items.length, 1, `${JSON.stringify(items)}\n${outOf(r)}`);
  const item = items[0] as Kept;
  assert.equal(item.kind, "worktree-kept");
  assert.deepEqual(item.tasks, ["T-1"]);
  assert.deepEqual(item.subject, { type: "task", id: "T-1" });
  assert.ok(!/undefined/.test(item.title + (item.detail ?? "") + item.todo), JSON.stringify(item));
  return item;
}

/** After the step: housekeeping again, and nothing is kept and the worktree is gone. */
async function settles(dir: string, wt: string): Promise<void> {
  const r = await housekeeping(dir, ["--verbose"]);
  assert.ok(r.code === 0 || r.code === 3, outOf(r));
  assert.ok(!fs.existsSync(wt), `the worktree is still there after the step: ${outOf(r)}`);
  assert.deepEqual(await keptItems(dir), []);
}

const NOTHING = "if you need nothing from it.";
const AFTER_OURS = " The next housekeeping then removes the worktree, or names what else keeps it.";

test("a worktree holding task notes of its own says so, and moving them out lets it go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  const tasks = at(wt, ".ai/workspace/tasks");
  if (fs.lstatSync(tasks).isSymbolicLink()) {
    fs.unlinkSync(tasks);
    fs.mkdirSync(tasks, { recursive: true });
    fs.symlinkSync(physical(taskPath(dir, "T-1")), at(tasks, "T-1"), "dir");
  }
  fs.mkdirSync(at(tasks, "filed-there"), { recursive: true });
  fs.writeFileSync(at(tasks, "filed-there/state"), "task_id: filed-there\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it holds task notes of its own");
  assert.equal(item.todo, `Move the task folders you still need from .ai/workspace/tasks/ there into .ai/workspace/tasks/ of this checkout, and delete the rest.${AFTER_OURS}`);
  assert.deepEqual(item.kept, { reason: "own-workspace", cause: null, worktrees: [{ task: "T-1", path: wt, ignored: null, holds: ".ai/workspace/tasks/filed-there", said: null }] });
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: .ai/workspace/tasks/filed-there; housekeeping at `), item.detail ?? "");

  fs.renameSync(at(tasks, "filed-there"), taskPath(dir, "filed-there"));
  await settles(dir, wt);
});

test("a worktree with uncommitted changes names the first changed file, and discarding it lets the worktree go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  fs.writeFileSync(at(wt, "draft.txt"), "not reviewed yet\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has uncommitted changes");
  assert.equal(
    item.todo,
    `Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere.${AFTER_OURS}`,
  );
  assert.equal(item.kept.reason, "uncommitted-changes");
  assert.equal(item.kept.worktrees[0]?.holds, "draft.txt");
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: draft.txt; `), item.detail ?? "");

  fs.rmSync(at(wt, "draft.txt"));
  await settles(dir, wt);
});

test("a rename's source is not taken for the first changed file", noSymlinks, async (t) => {
  // `status --porcelain -z` writes a rename as `R  new\0old\0`: the second field is a path, not a record.
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  git(wt, "mv", "T-1.txt", "moved.txt");

  const item = await keptOnce(dir);
  assert.equal(item.kept.reason, "uncommitted-changes");
  assert.equal(item.kept.worktrees[0]?.holds, "moved.txt");
});

test("a locked worktree says what its lock says, and unlocking lets it go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  git(dir, "worktree", "lock", "--reason", "a session is running here", wt);

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it is locked");
  assert.equal(item.todo, `When no session works in it any more, run git worktree unlock ${wt}.${AFTER_OURS}`);
  assert.equal(item.kept.reason, "locked");
  assert.equal(item.kept.worktrees[0]?.said, "a session is running here");
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: a session is running here; `), item.detail ?? "");

  git(dir, "worktree", "unlock", wt);
  await settles(dir, wt);
});

test("a lock with no reason says no reason", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  git(dir, "worktree", "lock", wt);

  const item = await keptOnce(dir);
  assert.equal(item.kept.reason, "locked");
  assert.equal(item.kept.worktrees[0]?.said, null);
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}; `), item.detail ?? "");
});

test("an ignored folder holding a repository git cannot read is said to be unreadable, and deleting the folder lets the worktree go", noSymlinks, async (t) => {
  // The case of the owner's 61 cards: recorded `.git` files pointing nowhere, in an ignored folder. There is nothing to commit or push.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local/recorded"), { recursive: true });
  fs.writeFileSync(at(wt, "local/recorded/.git"), "gitdir: /nowhere/x\n");
  // A folder holding nothing but the link would not be listed as ignored at all: git passes `.git` by.
  fs.writeFileSync(at(wt, "local/recorded/README"), "a recorded project\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has a repository git cannot read in an ignored folder");
  assert.equal(item.todo, `Take out what you need from local/, then delete that folder.${AFTER_OURS}`);
  assert.equal(item.kept.reason, "nested-repository");
  assert.equal(item.kept.cause, "unreadable");
  assert.deepEqual(item.kept.worktrees, [{ task: "T-1", path: wt, ignored: "local", holds: "local/recorded", said: null }]);
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: local/recorded in the ignored local/; `), item.detail ?? "");
  const out = outOf(await housekeeping(dir, ["--dry-run"]));
  assert.ok(out.includes(`worktree kept, an ignored folder in it holds a git repository that git cannot read (${wt}/local/recorded)`), out);
  assert.ok(!out.includes("work that is nowhere else"), out);

  fs.rmSync(at(wt, "local"), { recursive: true, force: true });
  await settles(dir, wt);
});

test("a repository with uncommitted work in an ignored folder is named, and committing and pushing it lets the worktree go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  const repo = at(wt, "local/notebook");
  nestedRepo(repo);
  fs.writeFileSync(at(repo, "draft.txt"), "draft\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has work that is nowhere else in an ignored folder");
  assert.equal(item.todo, `Commit and push it from local/notebook, or delete local/ ${NOTHING}${AFTER_OURS}`);
  assert.equal(item.kept.reason, "nested-repository");
  assert.equal(item.kept.cause, "uncommitted");
  assert.deepEqual(item.kept.worktrees[0], { task: "T-1", path: wt, ignored: "local", holds: "local/notebook", said: null });
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: local/notebook in the ignored local/; `), item.detail ?? "");

  const bare = at(path.dirname(dir), "nested-origin.git");
  git(dir, "init", "-q", "--bare", bare);
  git(repo, "add", "draft.txt");
  git(repo, "commit", "-q", "-m", "draft");
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", "HEAD");
  await settles(dir, wt);
});

test("a repository with no remote is named, and giving it one and pushing lets the worktree go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  const repo = at(wt, "local/notebook");
  nestedRepo(repo);

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has work that is nowhere else in an ignored folder");
  assert.equal(item.todo, `Give local/notebook a remote and push every branch to it, or delete local/ ${NOTHING}${AFTER_OURS}`);
  assert.equal(item.kept.cause, "no-remote");
  const said = outOf(await housekeeping(dir, ["--dry-run"]));
  assert.ok(said.includes(`worktree kept, an ignored folder in it holds a git repository with work that is nowhere else (${wt}/local/notebook): T-1`), said);

  const bare = at(path.dirname(dir), "nested-origin.git");
  git(dir, "init", "-q", "--bare", bare);
  git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "origin", "HEAD");
  await settles(dir, wt);
});

test("a repository with commits no remote has is named, and pushing them lets the worktree go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "vendor/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "vendor"), { recursive: true });
  const repo = at(wt, "vendor/dep");
  git(dir, "clone", "-q", dir, repo);
  fs.writeFileSync(at(repo, "patch.txt"), "patched\n");
  git(repo, "add", "patch.txt");
  git(repo, "commit", "-q", "-m", "fix applied in the carried clone");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has work that is nowhere else in an ignored folder");
  assert.equal(item.todo, `Push every branch of vendor/dep and drop the stashes you do not need, or delete vendor/ ${NOTHING}${AFTER_OURS}`);
  assert.equal(item.kept.cause, "unpushed");
  assert.equal(item.kept.worktrees[0]?.holds, "vendor/dep");

  git(repo, "push", "-q", "origin", "HEAD:refs/heads/dep-fix");
  await settles(dir, wt);
});

test("a worktree whose ignored files git will not list says what git said, and mending it lets the worktree go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  const link = fs.readFileSync(at(wt, ".git"), "utf8");
  fs.writeFileSync(at(wt, ".git"), "gitdir: /nowhere/at/all\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has ignored files git would not list");
  assert.equal(item.todo, `Run git -C ${wt} status --ignored and settle the error it prints.${AFTER_OURS}`);
  assert.equal(item.kept.reason, "ignored-unknown");
  const said = item.kept.worktrees[0]?.said ?? "";
  // Git's own words, which change with its version.
  assert.match(said, /^fatal: /);
  assert.ok(item.detail?.includes(`${rel(dir, wt)}: git said: ${said}; `), item.detail ?? "");
  assert.ok(outOf(await housekeeping(dir, ["--dry-run"])).includes("worktree kept, git would not say which of its files are ignored"));

  // The error is the broken link to the repository: what `git status --ignored` prints is what the step settles.
  fs.writeFileSync(at(wt, ".git"), link);
  await settles(dir, wt);
});

/** A git that refuses to remove a worktree and keeps it registered. */
const refusing: JigOpts = {
  wrapExec: (inner: ExecFn): ExecFn => (cmd, args, opts) =>
    cmd === "git" && args.includes("worktree") && args.includes("remove")
      ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("warning: an aside\nerror: failed to delete 'x': Directory not empty\nfatal: more\n") })
      : inner(cmd, args, opts),
};

test("a worktree git refuses to remove says what git said, and removing it by hand lets the task go", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");

  const item = await keptOnce(dir, refusing);
  assert.equal(item.title, "A worktree was kept: it could not be removed by git");
  assert.equal(
    item.todo,
    `Settle what git names. When you need nothing from it: git worktree remove --force ${wt}.${AFTER_OURS}`,
  );
  assert.equal(item.kept.reason, "git-refused");
  assert.equal(item.kept.worktrees[0]?.said, "error: failed to delete 'x': Directory not empty");
  assert.ok(item.detail?.includes(`${rel(dir, wt)}: git said: error: failed to delete 'x': Directory not empty; `), item.detail ?? "");

  git(dir, "worktree", "remove", "--force", wt);
  await settles(dir, wt);
});

test("a worktree holding a submodule is refused by git itself, and the forced removal the step names works", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  // Where git keeps the repositories of a worktree's initialised submodules; one there is what it refuses for.
  fs.mkdirSync(path.resolve(wt, git(wt, "rev-parse", "--git-path", "modules/sub").trim()), { recursive: true });

  const item = await keptOnce(dir);
  assert.equal(item.kept.reason, "git-refused");
  assert.ok((item.kept.worktrees[0]?.said ?? "").includes("submodules"), JSON.stringify(item.kept));

  git(dir, "worktree", "remove", "--force", wt);
  await settles(dir, wt);
});

test("a removal that fails at a file git cannot delete has let the worktree go, so the step is the folder and not a git command", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  // Git unregisters the worktree although the deletion failed: `git worktree remove --force` would say it is no working tree.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  const held = at(wt, "local/held");
  fs.mkdirSync(held, { recursive: true });
  fs.writeFileSync(at(held, "f"), "x\n");
  fs.chmodSync(held, 0o555);
  t.after(() => {
    if (fs.existsSync(held)) fs.chmodSync(held, 0o755);
  });

  const item = await keptOnce(dir);
  assert.ok(!git(dir, "worktree", "list").includes(wt), "git still lists the worktree");
  assert.equal(item.kept.reason, "leftover");
  // Git stops at the file it cannot delete and leaves the rest too: what it said names the file, `holds` the first one left.
  assert.notEqual(item.kept.worktrees[0]?.holds, null);
  assert.match(item.kept.worktrees[0]?.said ?? "", /^error: .*(held|T-1)/);
  assert.ok(!item.todo.includes("git worktree"), item.todo);

  fs.chmodSync(held, 0o755);
  fs.rmSync(wt, { recursive: true, force: true });
  await settles(dir, wt);
});

test("a .git folder that is no repository is unreadable, not work to push to a remote of the project", noSymlinks, async (t) => {
  // Git walks up from it and answers for the worktree around it.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local/rec/.git"), { recursive: true });
  fs.writeFileSync(at(wt, "local/rec/README"), "x\n");

  const item = await keptOnce(dir);
  assert.equal(item.kept.cause, "unreadable");
  assert.ok(!item.todo.includes("remote"), item.todo);

  fs.rmSync(at(wt, "local"), { recursive: true, force: true });
  await settles(dir, wt);
});

test("a folder git forgot but files remain in is named by its first file, and deleting the folder ends it", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  // What a removal leaves on Windows when a file was in use: git forgot the worktree, and a file is left in its folder.
  const leaving: JigOpts = {
    wrapExec: (inner: ExecFn): ExecFn => async (cmd, args, opts) => {
      const r = await inner(cmd, args, opts);
      if (cmd === "git" && args.includes("worktree") && args.includes("remove") && r.code === 0) {
        fs.mkdirSync(at(wt, "sub"), { recursive: true });
        fs.writeFileSync(at(wt, "sub/b.txt"), "b\n");
        fs.writeFileSync(at(wt, "sub/a.txt"), "a\n");
      }
      return r;
    },
  };

  const item = await keptOnce(dir, leaving);
  assert.equal(item.title, "A worktree is gone from git, but files remain in its folder");
  assert.equal(item.todo, `Take out what you need, then delete the folder ${wt} yourself: housekeeping does not come back to it.`);
  assert.equal(item.kept.reason, "leftover");
  assert.equal(item.kept.worktrees[0]?.holds, "sub/a.txt");
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: sub/a.txt; `), item.detail ?? "");

  fs.rmSync(wt, { recursive: true, force: true });
  await settles(dir, wt);
});

test("this checkout kept with uncommitted changes on a finished task's branch says so", async (t) => {
  const dir = hkPlainProject(t);
  const branch = "task/here";
  const fork = git(dir, "rev-parse", "HEAD").trim();
  const c = new Clock();
  c.tick();
  c.git(dir, "checkout", "-q", "-b", branch);
  fs.writeFileSync(path.join(dir, "own.txt"), "own\n");
  c.git(dir, "add", "own.txt");
  c.tick();
  c.git(dir, "commit", "-q", "-m", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", `merge ${branch}`, branch);
  c.tick();
  c.git(dir, "checkout", "-q", branch);
  fixtureTask(dir, "T-1", branch, "consolidated", `base_commit:${fork}`);
  fs.writeFileSync(path.join(dir, "uncommitted.txt"), "not reviewed yet\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "This checkout was kept as it is: it has uncommitted changes on a finished task's branch");
  assert.equal(
    item.todo,
    "Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere. The next housekeeping then settles the task.",
  );
  assert.equal(item.kept.reason, "uncommitted-changes");
  assert.equal(item.kept.worktrees[0]?.holds, "uncommitted.txt");
  assert.ok(!/worktree/.test(item.title + item.todo), "a checkout is not called a worktree");
  assert.ok(log(dir).includes("action=keep reason=uncommitted-changes holds=uncommitted.txt"), log(dir));

  fs.rmSync(path.join(dir, "uncommitted.txt"));
  const again = await housekeeping(dir, ["--verbose"]);
  assert.equal(again.code, 0, outOf(again));
  assert.deepEqual(await keptItems(dir), []);
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")), "the task was not settled");
});

test("a worktree jig did not make is kept with words that do not promise to remove it", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await foreignWorktreeTask(dir, new Clock(), "T-1");
  fs.writeFileSync(at(wt, "draft.txt"), "not reviewed yet\n");

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it has uncommitted changes");
  assert.equal(
    item.todo,
    "Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere. The next housekeeping then settles the task; a worktree Jig did not make is never removed.",
  );
  assert.ok(item.detail?.startsWith(`${rel(dir, wt)}: draft.txt; `), item.detail ?? "");

  fs.rmSync(at(wt, "draft.txt"));
  const again = await housekeeping(dir, ["--verbose"]);
  assert.equal(again.code, 0, outOf(again));
  assert.ok(fs.existsSync(wt), "a worktree jig did not make was removed");
  assert.deepEqual(await keptItems(dir), []);
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")), "the task was not settled");
});

test("a locked worktree jig did not make says what its lock says", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await foreignWorktreeTask(dir, new Clock(), "T-1");
  git(dir, "worktree", "lock", "--reason", "claude agent agent-1 (pid 42)", wt);

  const item = await keptOnce(dir);
  assert.equal(item.title, "A worktree was kept: it is locked");
  assert.ok(item.todo.endsWith("a worktree Jig did not make is never removed."), item.todo);
  assert.equal(item.kept.worktrees[0]?.said, "claude agent agent-1 (pid 42)");
  // A lock that gives no reason is a lock.
  git(dir, "worktree", "unlock", wt);
  git(dir, "worktree", "lock", wt);
  const out = outOf(await housekeeping(dir, ["--dry-run", "--verbose"]));
  assert.ok(out.includes(`worktree kept, it is locked, a session may still be using it (${wt}): T-1`), out);
  assert.ok(out.includes(`worktree ${wt} kept (locked)`), out);
});

test("the worktree of an abandoned task is looked at once, so the step ends with removing it by hand", noSymlinks, async (t) => {
  // Archiving settles the task: the next run neither retries the worktree nor names it, so the words promise no such thing.
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  const state = taskPath(dir, "T-1", "state");
  fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace(/^status: .*$/m, "status: abandoned").replace(/^updated_at: .*$/m, "updated_at: 2020-01-01"));
  fs.writeFileSync(at(wt, "draft.txt"), "not reviewed yet\n");

  const item = await keptOnce(dir);
  assert.ok(fs.readFileSync(state, "utf8").includes("status: archived"), "the task was not archived");
  assert.ok(item.todo.endsWith(` Housekeeping does not come back to it: remove the worktree yourself then, git worktree remove ${wt}.`), item.todo);

  fs.rmSync(at(wt, "draft.txt"));
  await housekeeping(dir, ["--verbose"]);
  assert.ok(fs.existsSync(wt), "housekeeping came back to it");
  git(dir, "worktree", "remove", wt);
  await settles(dir, wt);
});

// --- many tasks, one reason --------------------------------------------------------------------------------------------------

test("tasks kept for one reason are one item, different reasons are two, and a worktree deleted by hand leaves the group", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  const wts = [await worktreeTask(dir, c, "T-1"), await worktreeTask(dir, c, "T-2"), await worktreeTask(dir, c, "T-3")];
  fs.writeFileSync(at(wts[0] as string, "draft.txt"), "x\n");
  fs.writeFileSync(at(wts[1] as string, "draft.txt"), "x\n");
  git(dir, "worktree", "lock", "--reason", "busy", wts[2] as string);

  const r = await housekeeping(dir, ["--verbose"]);
  assert.ok(r.code === 0 || r.code === 3, outOf(r));
  const items = await keptItems(dir);
  assert.deepEqual(items.map((i) => i.kind), ["worktrees-kept", "worktree-kept"]);
  const group = items[0] as Kept;
  assert.deepEqual(group.tasks, ["T-1", "T-2"]);
  assert.deepEqual(group.subject, { type: "project", id: null });
  assert.equal(group.title, "2 worktrees were kept: each has uncommitted changes");
  assert.equal(
    group.todo,
    `In each: Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere.${AFTER_OURS.replace("the worktree", "the worktrees")}`,
  );
  assert.ok(group.detail?.startsWith(`T-1 (${rel(dir, wts[0] as string)}: draft.txt), T-2 (${rel(dir, wts[1] as string)}: draft.txt); housekeeping at `), group.detail ?? "");
  assert.deepEqual(group.kept.worktrees.map((w) => [w.task, w.path, w.holds]), [["T-1", wts[0], "draft.txt"], ["T-2", wts[1], "draft.txt"]]);
  assert.equal(group.kept.reason, "uncommitted-changes");
  assert.equal((items[1] as Kept).title, "A worktree was kept: it is locked");
  assert.deepEqual((items[1] as Kept).tasks, ["T-3"]);

  // One of the two is deleted by hand: the other is a single worktree again, in the same shape a lone one has.
  fs.rmSync(wts[1] as string, { recursive: true, force: true });
  const left = await keptItems(dir);
  assert.deepEqual(left.map((i) => [i.kind, i.tasks]), [["worktree-kept", ["T-1"]], ["worktree-kept", ["T-3"]]]);
  assert.equal((left[0] as Kept).title, "A worktree was kept: it has uncommitted changes");
  assert.deepEqual((left[0] as Kept).subject, { type: "task", id: "T-1" });

  // The step, in each: discard the changes; the next run removes the worktrees, and the locked one stays.
  fs.rmSync(at(wts[0] as string, "draft.txt"));
  await housekeeping(dir);
  assert.ok(!fs.existsSync(wts[0] as string));
  assert.deepEqual((await keptItems(dir)).map((i) => i.tasks), [["T-3"]]);
  assert.ok(hasBranch(dir, "task/T-3"));
});
