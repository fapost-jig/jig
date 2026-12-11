// Carrying into a task worktree the state git does not track, sharing a directory by mirroring it, and the project's own
// `worktree.setup` (core/task/bootstrap.ts, core/checkout/share.ts; adr-20260924-a-worktree-carries-what-git-does-not,
// adr-20261002-a-worktree-shares-a-directory-by-mirroring-it, adr-20261026-a-worktree-is-finished-by-the-projects-command),
// driven through `jig task start --worktree` and `jig task bootstrap`. Moved from tests/bootstrap.t.sh (task
// bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, localConfig, ok, state, writeFile } from "./task-helpers.ts";
import { cleanEnv, packageRoot, portPath, proc } from "./helpers.ts";
import {
  addConfig,
  both,
  commitAll,
  dirt,
  fakeRepo,
  linkScene,
  nestedProject,
  shareRepo,
  show,
  shown,
  startFiled,
  startWorktree,
} from "./task-worktree-helpers.ts";

const BRANCH_RECORDED = /^base_commit: [0-9a-f]{40}$/m;

const read = (p: string): string => fs.readFileSync(p, "utf8");
const gone = (p: string): boolean => !fs.existsSync(p) && !isLink(p);
const isLink = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// --- carry: profile- and project-declared paths ---------------------------------------------------------------------

test("a path the profile declares is carried into the worktree, and said so", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "vendor/pkg/autoload.php", "autoload\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(read(path.join(wt, "vendor", "pkg", "autoload.php")), "autoload\n");
  assert.match(r.err, /carried vendor/);
});

test("a path the project declares in worktree.carry is carried", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [data]\n" });
  writeFile(dir, "data/seed.txt", "seed\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(read(path.join(wt, "data", "seed.txt")), "seed\n");
  assert.match(r.err, /carried data/);
});

test("a carried worktree is clean, and git worktree remove deletes it without touching the owner's copy", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true, config: "worktree.carry: [packages]\n" });
  writeFile(dir, "vendor/pkg/autoload.php", "autoload\n");
  writeFile(dir, "packages/left/index.js", "left pkg\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(read(path.join(wt, "packages", "left", "index.js")), "left pkg\n");
  assert.equal(dirt(wt), "");

  git(dir, "worktree", "remove", wt);
  assert.ok(gone(wt), "the worktree directory is left behind");
  assert.equal(read(path.join(dir, "packages", "left", "index.js")), "left pkg\n");
});

test("a path git already tracks is left exactly alone, at the start and by a later bootstrap", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [README.md]\n" });

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  const original = read(path.join(wt, "README.md"));
  assert.doesNotMatch(r.err, /carried README\.md/);

  fs.appendFileSync(path.join(dir, "README.md"), "owner edited this after the worktree was cut\n");
  const again = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(again.code, 0, again.err);
  assert.equal(read(path.join(wt, "README.md")), original, "a git-tracked path was overwritten by the carry");
});

// --- refusals: never fatal to the task being started ----------------------------------------------------------------

test("unsafe declared paths are refused by name and the task is still started", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [.ai/workspace, /etc/passwd, ../outside]\n" });

  const { r } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  const all = both(r);
  assert.ok(all.includes("refusing to carry .ai/workspace: it is inside .ai/"), all);
  assert.ok(all.includes("refusing to carry /etc/passwd: it is absolute"), all);
  assert.ok(all.includes("refusing to carry ../outside: it is not a plain repository-relative path"), all);
  const text = state(dir, "T-1");
  assert.match(text, /^branch: /m);
  assert.match(text, BRANCH_RECORDED);
});

test("a declared path that is a link in the owner is refused, and the task is still started", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [linked-thing]\n" });
  fs.symlinkSync(fs.realpathSync(dir), path.join(dir, "linked-thing"));

  const { r } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("refusing to carry linked-thing: it is a link in this checkout"), both(r));
  const text = state(dir, "T-1");
  assert.match(text, /^branch: /m);
  assert.match(text, BRANCH_RECORDED);
});

test("a declared path absent in the owner too is reported, naming the install command that is only printed", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true, config: "worktree.carry: [data]\n" });

  const { r } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("vendor is absent in this checkout too, so nothing was carried; run `composer install` in the worktree"), r.err);
  assert.ok(r.err.includes("data is absent in this checkout too, so nothing was carried"), r.err);
  assert.ok(!r.err.includes("data is absent in this checkout too, so nothing was carried;"), "a project path names no install command");
});

// --- --no-bootstrap ---------------------------------------------------------------------------------------------------

test("--no-bootstrap carries nothing and says nothing of what is absent", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "vendor/pkg/autoload.php", "autoload\n");

  const { r, wt } = await startWorktree(dir, "T-1", ["--no-bootstrap"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(gone(path.join(wt, "vendor")));
  assert.doesNotMatch(r.err, /carried/);
  assert.doesNotMatch(r.err, /is absent in this checkout too/);
});

test("--no-bootstrap without --worktree is refused and the task is not started", async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);

  const r = await jigTask(dir, ["start", "T-1", "--no-bootstrap"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("--no-bootstrap says what not to carry into a worktree; it needs --worktree"), both(r));
  assert.doesNotMatch(state(dir, "T-1"), /branch:/);
});

// --- `jig task bootstrap` -----------------------------------------------------------------------------------------------

test("jig task bootstrap fills a worktree that was started with --no-bootstrap", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "vendor/pkg/autoload.php", "autoload\n");

  const { wt } = await startWorktree(dir, "T-1", ["--no-bootstrap"]);
  assert.ok(gone(path.join(wt, "vendor")));

  const r = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.match(both(r), /carried vendor/);
  assert.ok(fs.existsSync(path.join(wt, "vendor", "pkg", "autoload.php")));
});

test("jig task bootstrap is idempotent: it fills only what the worktree lacks", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "vendor/pkg/autoload.php", "autoload\n");

  const { wt } = await startWorktree(dir, "T-1");
  assert.ok(fs.existsSync(path.join(wt, "vendor", "pkg", "autoload.php")));

  const r = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(both(r), /carried/);
  assert.ok(fs.existsSync(path.join(wt, "vendor", "pkg", "autoload.php")));
});

test("jig task bootstrap refuses an unknown task, a task never started and a task with no worktree of its own", async (t) => {
  const dir = nestedProject(t);

  let r = await jigTask(dir, ["bootstrap", "T-nope"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("unknown task: T-nope"), both(r));

  await ok(dir, ["task", "new", "T-1"]);
  r = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("T-1 has not been started yet"), both(r));

  await ok(dir, ["task", "start", "T-1"]);
  r = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("T-1 has no worktree of its own"), both(r));
});

// --- a stale lock file warns but never fails ---------------------------------------------------------------------------

test("a lock file that moved on in the owner is warned about, never refused or overwritten", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "composer.lock", "lock-v1\n");
  commitAll(dir, "add lock");

  const { wt } = await startWorktree(dir, "T-1");
  assert.equal(read(path.join(wt, "composer.lock")), "lock-v1\n");

  fs.writeFileSync(path.join(dir, "composer.lock"), "lock-v2\n");
  const r = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(both(r).includes("composer.lock differs from this checkout's; what was carried may be stale"), both(r));
  assert.equal(read(path.join(wt, "composer.lock")), "lock-v1\n");
});

// --- regressions from the architecture review (2026-09-24) -------------------------------------------------------------

test("the .ai directory is refused in any letter case and at any depth, and the task is still started", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [.AI/runtime, sub/.ai/state]\n" });
  writeFile(dir, ".ai/runtime/marker.txt", "marker\n");
  writeFile(dir, "sub/.ai/state/f", "x\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("refusing to carry .AI/runtime"), r.err);
  assert.ok(r.err.includes("refusing to carry sub/.ai/state"), r.err);
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "runtime", "marker.txt")));
  assert.ok(!fs.existsSync(path.join(wt, "sub", ".ai", "state", "f")));
  assert.match(state(dir, "T-1"), /branch: task\/T-1/);
});

test("a trailing slash in a declaration is normalised, not refused", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [packages/]\n" });
  writeFile(dir, "packages/left/index.js", "pkg\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /not a plain repository-relative path/);
  assert.equal(read(path.join(wt, "packages", "left", "index.js")), "pkg\n");
});

test("what an interrupted carry leaves in staging cannot strand the worktree", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  writeFile(dir, "vendor/pkg/f", "v\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(dirt(wt), "", "the carry itself must leave a clean tree");

  writeFile(wt, ".ai/runtime/bootstrap/vendor/f", "half\n");
  assert.equal(dirt(wt), "", "staging remains must be invisible to git, or they strand the worktree");
  git(dir, "worktree", "remove", wt);
  assert.ok(gone(wt));
});

test("a carry git would see is refused, naming .gitignore, and leaves the worktree clean", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [libs]\n" });
  writeFile(dir, "libs/one/index.js", "one\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("git does not ignore"), r.err);
  assert.ok(r.err.includes(".gitignore"), r.err);
  assert.ok(gone(path.join(wt, "libs")), "a carry git can see was left in the worktree, which strands it");
  assert.equal(dirt(wt), "");
});

test("a tree holding an entry of its own name is carried whole, not mistaken for a nested rename", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [data]\n" });
  writeFile(dir, "data/data/inner/f", "inner\n");
  writeFile(dir, "data/other/f", "other\n");

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.err.includes("without nesting it"), r.err);
  assert.equal(read(path.join(wt, "data", "data", "inner", "f")), "inner\n");
  assert.equal(read(path.join(wt, "data", "other", "f")), "other\n");
  assert.ok(!fs.existsSync(path.join(wt, "data", "data", "data")), "the rename nested the carried tree");
  assert.equal(dirt(wt), "");
});

// --- share: a directory mirrored, one link per entry --------------------------------------------------------------------

/** The link at `p` holds a relative target and resolves to a directory holding `inside`. */
function assertRelativeLink(p: string, inside: string): void {
  assert.ok(isLink(p), `${p} is not a link`);
  assert.ok(!path.isAbsolute(fs.readlinkSync(p)), `the link ${p} holds an absolute target: ${fs.readlinkSync(p)}`);
  assert.ok(fs.existsSync(path.join(p, inside)), `${p} does not resolve to a directory holding ${inside}`);
}

test("a shared directory is mirrored: a real directory, one link per entry, invisible to git, edits are the owner's", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  fakeRepo(path.join(dir, "packages", "alpha"));
  fakeRepo(path.join(dir, "packages", "beta"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("shared packages: linked 2 entries"), r.err);
  assert.ok(fs.lstatSync(path.join(wt, "packages")).isDirectory(), "the shared directory is not a real directory in the worktree");
  assert.ok(isLink(path.join(wt, "packages", "alpha")));
  assert.ok(isLink(path.join(wt, "packages", "beta")));
  assert.equal(dirt(wt), "", "the mirror is visible to git, so the worktree could never be removed");

  fs.writeFileSync(path.join(wt, "packages", "alpha", "new.php"), "edited in the worktree\n");
  assert.ok(fs.existsSync(path.join(dir, "packages", "alpha", "new.php")));
});

test("a shared entry is linked by a relative target that survives moving the common parent, and is topped up the same way", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  fakeRepo(path.join(dir, "packages", "alpha"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assertRelativeLink(path.join(wt, "packages", "alpha"), "index.php");

  fakeRepo(path.join(dir, "packages", "gamma"));
  const top = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(top.code, 0, top.err);
  assertRelativeLink(path.join(wt, "packages", "gamma"), "index.php");

  const parent = path.dirname(dir);
  const mounted = path.join(parent, "mounted");
  fs.mkdirSync(mounted);
  const trees = path.join(parent, path.basename(dir) + ".worktrees");
  fs.renameSync(dir, path.join(mounted, path.basename(dir)));
  fs.renameSync(trees, path.join(mounted, path.basename(trees)));
  const moved = path.join(mounted, path.basename(trees), "T-1", "packages");
  assert.ok(fs.existsSync(path.join(moved, "alpha", "index.php")), "the mirror lost the owner's packages when their common parent moved");
  assert.ok(fs.existsSync(path.join(moved, "gamma", "index.php")));
});

test("the relative target is counted through a worktree root that is itself reached by a link", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  const parent = path.dirname(dir);
  fs.mkdirSync(path.join(parent, "deep", "er", "trees"), { recursive: true });
  fs.symlinkSync("deep/er/trees", path.join(parent, "trees"));
  localConfig(dir, "git.worktree_root: ../trees");
  fakeRepo(path.join(dir, "packages", "alpha"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, `task start failed: ${r.err}`);
  assertRelativeLink(path.join(wt, "packages", "alpha"), "index.php");
});

test("the relative target is counted from where the mirror really is when the shared path passes through a tracked link", linkScene, async (t) => {
  const dir = nestedProject(t);
  writeFile(dir, "src/deep/lib/.keep", "keep\n");
  fs.symlinkSync("src/deep/lib", path.join(dir, "lib"));
  fs.appendFileSync(path.join(dir, ".gitignore"), "lib/packages/\n");
  addConfig(dir, "worktree.share: [lib/packages]\n");
  commitAll(dir, "a tracked link");
  fakeRepo(path.join(dir, "lib", "packages", "alpha"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, `task start failed: ${r.err}`);
  assert.ok(r.err.includes("shared lib/packages: linked 1 entries"), r.err);
  assertRelativeLink(path.join(wt, "lib", "packages", "alpha"), "index.php");
});

test("a directory of repositories nobody declared is named, with the road for a task that edits it", linkScene, async (t) => {
  const dir = nestedProject(t);
  fakeRepo(path.join(dir, "packages", "alpha"));

  const { r } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("packages/ is not shared with this worktree; if this task edits it: `jig task bootstrap T-1 --share packages`"), r.err);
});

test("work made in a shared package survives git worktree remove: it is a link, and the work is the owner's", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  shareRepo(path.join(dir, "packages", "sso"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  const pkg = path.join(wt, "packages", "sso");
  fs.writeFileSync(path.join(pkg, "fix.php"), "fix\n");
  git(pkg, "add", "fix.php");
  git(pkg, "commit", "-q", "-m", "fix made in the worktree");
  const sha = git(pkg, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(pkg, "draft.php"), "not committed\n");
  assert.equal(dirt(wt), "", "the blind spot itself: git in the worktree sees nothing to protect");

  git(dir, "worktree", "remove", wt);
  git(path.join(dir, "packages", "sso"), "cat-file", "-t", sha);
  assert.ok(fs.existsSync(path.join(dir, "packages", "sso", "draft.php")), "the uncommitted file went with the worktree");
  assert.ok(fs.existsSync(path.join(dir, "packages", "sso", "index.php")));
});

test("a shared directory git would see is refused and taken back, keeping the owner's packages", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [libs]\n" });
  fakeRepo(path.join(dir, "libs", "one"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("not sharing libs: git does not ignore it"), r.err);
  assert.ok(r.err.includes(".gitignore"), r.err);
  assert.ok(gone(path.join(wt, "libs")), "a mirror git can see was left in the worktree, which strands it");
  assert.equal(dirt(wt), "");
  assert.ok(fs.existsSync(path.join(dir, "libs", "one", "index.php")), "taking the mirror back deleted the owner's package");
});

test("a mirror is topped up with what the owner gained, once, and a repeat says nothing", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  fakeRepo(path.join(dir, "packages", "alpha"));
  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);

  fakeRepo(path.join(dir, "packages", "gamma"));
  let b = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(b.code, 0, b.err);
  assert.ok(both(b).includes("shared packages: linked gamma"), both(b));
  assert.ok(isLink(path.join(wt, "packages", "gamma")));
  assert.equal(dirt(wt), "");

  b = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(b.code, 0, b.err);
  assert.doesNotMatch(both(b), /shared packages/);
});

test("a directory git brought is the worktree's own, whatever it is declared as", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [modules]\n" });
  writeFile(dir, "modules/tracked/file", "tracked\n");
  fs.appendFileSync(path.join(dir, ".gitignore"), "modules/extra/\n");
  commitAll(dir, "a tracked modules directory");
  fs.mkdirSync(path.join(dir, "modules", "extra"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /shared modules/);
  assert.ok(gone(path.join(wt, "modules", "extra")), "a directory git brought was mirrored into");
});

test("a shared directory that is a repository itself is refused", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  fakeRepo(path.join(dir, "packages"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("refusing to share packages: it is a git repository itself"), r.err);
  assert.ok(gone(path.join(wt, "packages")));
});

test("a directory declared both shared and carried is shared: the copy is the mistake that loses work", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\nworktree.carry: [packages]\n" });
  fakeRepo(path.join(dir, "packages", "alpha"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("not carrying packages: it overlaps packages, which is shared"), r.err);
  assert.ok(isLink(path.join(wt, "packages", "alpha")));
  assert.doesNotMatch(r.err, /carried packages/);
});

test("a shared entry whose name holds a newline is named and skipped, the rest are linked", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.share: [packages]\n" });
  const odd = "a\nb";
  try {
    fs.mkdirSync(path.join(dir, "packages", odd), { recursive: true });
  } catch {
    t.skip("this file system has no newline in a file name");
    return;
  }
  fakeRepo(path.join(dir, "packages", "ok"));

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("could not link (a name holding a newline)"), r.err);
  assert.ok(isLink(path.join(wt, "packages", "ok")));
  assert.ok(!fs.existsSync(path.join(wt, "packages", odd)), "an entry with a newline in its name was linked");
  assert.equal(dirt(wt), "");
});

// --- sharing for one task ------------------------------------------------------------------------------------------------

test("--share mirrors a directory for one task and records it; another task does not get it", linkScene, async (t) => {
  const dir = nestedProject(t);
  fakeRepo(path.join(dir, "packages", "alpha"));
  await ok(dir, ["task", "new", "T-2"]);

  const first = await startWorktree(dir, "T-1", ["--share", "packages/"]);
  assert.equal(first.r.code, 0, first.r.err);
  assert.ok(isLink(path.join(first.wt, "packages", "alpha")));
  assert.doesNotMatch(first.r.err, /is not shared with this worktree/);
  assert.equal(await shown(dir, "T-1", "share"), "packages");

  const second = await startFiled(dir, "T-2");
  assert.equal(second.r.code, 0, second.r.err);
  assert.ok(gone(path.join(second.wt, "packages")), "a task that did not ask got the shared directory");
});

test("jig task bootstrap --share adds a directory to a running task, once however often it is asked", linkScene, async (t) => {
  const dir = nestedProject(t);
  fakeRepo(path.join(dir, "packages", "alpha"));
  const { wt } = await startWorktree(dir, "T-1");
  assert.ok(gone(path.join(wt, "packages")), "shared before it was asked for");

  let b = await jigTask(dir, ["bootstrap", "T-1", "--share", "packages"]);
  assert.equal(b.code, 0, b.err);
  assert.ok(isLink(path.join(wt, "packages", "alpha")));

  addConfig(dir, "worktree.share: [packages]\n");
  b = await jigTask(dir, ["bootstrap", "T-1", "--share", "packages"]);
  assert.equal(b.code, 0, b.err);
  assert.equal(await shown(dir, "T-1", "share"), "packages");
  assert.doesNotMatch(b.err, /declared more than once/);
});

test("--share is refused where it cannot be a directory of this checkout, and `share` is not a writable key", async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);

  let r = await jigTask(dir, ["start", "T-1", "--share", "packages"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("it needs --worktree"), both(r));
  r = await jigTask(dir, ["start", "T-1", "--worktree", "--no-bootstrap", "--share", "packages"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("--share is done by the bootstrap that --no-bootstrap skips"), both(r));
  r = await jigTask(dir, ["start", "T-1", "--worktree", "--share", "../elsewhere"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("--share takes a directory of this checkout"), both(r));
  r = await jigTask(dir, ["start", "T-1", "--worktree", "--share", "a,b"]);
  assert.equal(r.code, 1);
  r = await jigTask(dir, ["set", "T-1", "share", "packages"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("key is not writable: share"), both(r));
});

// --- worktree.setup ---------------------------------------------------------------------------------------------------------

/** A project's script at `rel`, committed, and `worktree.setup` declared to run it with node (portable: no shell syntax). */
function setupScript(dir: string, rel: string, js: string, extra = ""): void {
  writeFile(dir, rel, js);
  addConfig(dir, `worktree.setup: node ./${rel}\n${extra}`);
  commitAll(dir, "setup script");
}

/** What worktree.setup is told, written where the test reads it: `.ai/runtime/setup.out`. */
const ENV_SCRIPT = `const fs = require("fs");
const e = process.env;
fs.mkdirSync(".ai/runtime", { recursive: true });
fs.writeFileSync(".ai/runtime/setup.out", [
  "id=" + e.JIG_TASK_ID,
  "owner=" + e.JIG_OWNER_CHECKOUT,
  "shared=" + e.JIG_SHARED,
  "pwd=" + fs.realpathSync(process.cwd()),
  "env=" + (fs.existsSync(".env") ? fs.readFileSync(".env", "utf8").trim() : ""),
  "dangling<<",
  e.JIG_DANGLING,
  ">>",
].join("\\n") + "\\n");
`;

test("worktree.setup runs in the worktree after the carry and the share, with its environment", linkScene, async (t) => {
  const dir = nestedProject(t, { config: "worktree.carry: [.env]\n" });
  fakeRepo(path.join(dir, "packages", "alpha"));
  fs.writeFileSync(path.join(dir, ".env"), "personal\n");
  setupScript(dir, "setup.cjs", ENV_SCRIPT);

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n").length, 2, "stdout carries the worktree's path and nothing else");
  let got = read(path.join(wt, ".ai", "runtime", "setup.out"));
  assert.ok(got.includes("id=T-1"), got);
  assert.ok(got.includes(`owner=${portPath(dir)}`) || got.includes(`owner=${dir}`), got);
  assert.ok(got.includes("shared=\n"), got);
  assert.ok(got.includes(`pwd=${wt}`) || got.includes(`pwd=${portPath(wt)}`), got);
  assert.ok(got.includes("env=personal"), got);
  assert.equal(await shown(dir, "T-1", "setup"), "ok");

  const b = await jigTask(dir, ["bootstrap", "T-1", "--share", "packages"]);
  assert.equal(b.code, 0, b.err);
  got = read(path.join(wt, ".ai", "runtime", "setup.out"));
  assert.ok(got.includes("shared=packages"), got);
});

test(
  "what worktree.setup prints goes to stderr: Jig's stdout carries the worktree's path alone",
  linkScene,
  async (t) => {
    // About file descriptors: the in-process runner has none of its own, so this one runs Jig as a process.
    const dir = nestedProject(t);
    setupScript(dir, "speak.cjs", `process.stdout.write("on stdout\\n");\nprocess.stderr.write("on stderr\\n");\n`);
    await ok(dir, ["task", "new", "T-1"]);
    const r = proc(process.execPath, [path.join(packageRoot, "src", "cli", "main.ts"), "task", "start", "T-1", "--worktree"], {
      cwd: dir,
      env: cleanEnv({ HOME: dir }),
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim().split("\n").length, 1, `stdout: ${r.stdout}`);
    assert.ok(!r.stdout.includes("on stdout"), r.stdout);
    assert.ok(r.stderr.includes("on stdout"), r.stderr);
    assert.ok(r.stderr.includes("on stderr"), r.stderr);
  },
);

test("worktree.setup is told the carried links that dangle, and only those", linkScene, async (t) => {
  const dir = nestedProject(t, { php: true });
  fakeRepo(path.join(dir, "packages", "alpha"));
  fs.mkdirSync(path.join(dir, "vendor", "acme"), { recursive: true });
  fs.symlinkSync("../../packages/alpha", path.join(dir, "vendor", "acme", "alpha"));
  fs.symlinkSync("../../packages/gone", path.join(dir, "vendor", "acme", "gone"));
  setupScript(dir, "setup.cjs", ENV_SCRIPT);

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  let got = read(path.join(wt, ".ai", "runtime", "setup.out"));
  assert.ok(got.includes("vendor/acme/alpha"), `without packages shared both links dangle: ${got}`);
  assert.ok(got.includes("vendor/acme/gone"), got);

  const b = await jigTask(dir, ["bootstrap", "T-1", "--share", "packages"]);
  assert.equal(b.code, 0, b.err);
  got = read(path.join(wt, ".ai", "runtime", "setup.out"));
  assert.ok(got.includes("vendor/acme/gone"), got);
  assert.ok(!got.includes("vendor/acme/alpha"), `shared, alpha resolves: ${got}`);
});

test("a failing worktree.setup is not fatal and stays visible until a bootstrap succeeds or the command is dropped", linkScene, async (t) => {
  const dir = nestedProject(t);
  setupScript(dir, "fixed.cjs", `process.exit(require("fs").existsSync(".ai/runtime/fixed") ? 0 : 3);\n`);

  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes("worktree.setup exited 3; fix it and run `jig task bootstrap T-1`"), r.err);
  assert.ok((await ok(dir, ["task", "route", "T-1"])).includes("setup: failed (exit 3)"));
  assert.ok((await ok(dir, ["status"])).includes("setup=failed (exit 3)"));

  fs.writeFileSync(path.join(wt, ".ai", "runtime", "fixed"), "");
  const fixed = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(fixed.code, 0, fixed.err);
  assert.ok(!(await ok(dir, ["task", "route", "T-1"])).includes("setup:"));
  assert.ok(!(await ok(dir, ["status"])).includes("setup="));

  // A failure left by a command the project has since dropped goes with it.
  fs.rmSync(path.join(wt, ".ai", "runtime", "fixed"));
  await jigTask(dir, ["bootstrap", "T-1"]);
  assert.ok((await show(dir, "T-1")).includes("setup: failed (exit 3)"));
  const config = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(config, read(config).split("\n").filter((l) => !l.startsWith("worktree.setup:")).join("\n"));
  const dropped = await jigTask(dir, ["bootstrap", "T-1"]);
  assert.equal(dropped.code, 0, dropped.err);
  assert.ok(!(await show(dir, "T-1")).includes("setup:"));
});

test("worktree.setup is told only the shares the worktree has", linkScene, async (t) => {
  const dir = nestedProject(t);
  fakeRepo(path.join(dir, "packages", "alpha"));
  setupScript(dir, "setup.cjs", `require("fs").writeFileSync(".ai/runtime/setup.out", "shared=[" + process.env.JIG_SHARED + "]");\n`);

  // `libs` is asked for and does not exist here: not shared, not told.
  const { r, wt } = await startWorktree(dir, "T-1", ["--share", "packages", "--share", "libs"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(read(path.join(wt, ".ai", "runtime", "setup.out")), "shared=[packages]");
});

test("worktree.setup is stopped at its timeout with everything it started", { skip: process.platform === "win32" ? "the tree stop is taskkill's there, which this process-group check does not exercise" : false }, async (t) => {
  const dir = nestedProject(t);
  setupScript(
    dir,
    "hang.cjs",
    `const { spawn } = require("child_process");
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
require("fs").mkdirSync(".ai/runtime", { recursive: true });
require("fs").writeFileSync(".ai/runtime/child", String(c.pid));
setTimeout(() => {}, 30000);
`,
    "worktree.setup_timeout: 1s\n",
  );

  const started = Date.now();
  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(Date.now() - started < 20000, "task start waited for the command past its limit");
  assert.ok(r.err.includes("worktree.setup did not finish in 1s and was stopped"), r.err);
  assert.equal(await shown(dir, "T-1", "setup"), "timed out (1s)");
  const child = Number(read(path.join(wt, ".ai", "runtime", "child")));
  const alive = (): boolean => {
    try {
      process.kill(child, 0);
      return true;
    } catch (e) {
      return (e as { code?: string }).code === "EPERM";
    }
  };
  for (let i = 0; i < 40 && alive(); i++) await new Promise((res) => setTimeout(res, 50));
  const outlived = alive();
  if (outlived) process.kill(child, "SIGKILL");
  assert.ok(!outlived, "the command's own child outlived the timeout");
});

test("worktree.setup names what it left for git, never takes it back, and --no-bootstrap skips it", linkScene, async (t) => {
  const dir = nestedProject(t);
  setupScript(dir, "leave.cjs", `require("fs").writeFileSync("left-behind.txt", "x\\n");\n`);
  await ok(dir, ["task", "new", "T-2"]);

  const first = await startWorktree(dir, "T-1");
  assert.equal(first.r.code, 0, first.r.err);
  assert.ok(first.r.err.includes("worktree.setup left files git can see"), first.r.err);
  assert.ok(first.r.err.includes("left-behind.txt"), first.r.err);
  assert.ok(fs.existsSync(path.join(first.wt, "left-behind.txt")), "named, never taken back: the file is the project's");

  const second = await startFiled(dir, "T-2", ["--no-bootstrap"]);
  assert.equal(second.r.code, 0, second.r.err);
  assert.ok(!fs.existsSync(path.join(second.wt, "left-behind.txt")), "--no-bootstrap still ran worktree.setup");
  assert.equal(await shown(dir, "T-2", "setup"), "");
});
