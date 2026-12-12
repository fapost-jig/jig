// `jig upgrade` as a unit of work in the checkout (core/install/upgrade.ts: `preflight`, `stopReasons`, `openBranch`,
// `refuseUnmerged`, `finish`, `manualSteps`): it refuses a tree it cannot work in and changes nothing, works on a branch of its
// own cut from the base, commits once as far as `agent.git` allows and goes back, and a repeat on that branch carries an
// interrupted run on. A project with no origin is worked in the checkout (the run built in Jig's own tree needs an origin and a
// level that pushes: upgrade-ship.test.ts, upgrade.test.ts).
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260930-an-upgrade-is-a-unit-of-work (amended 2026-10-05 for
// who occupies a checkout), adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback.
// A "newer source" differs by content and declares the running version, so the running code does the work itself; the
// hand-off to a source that declares a newer one is upgrade-handoff.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { tmpDir } from "./helpers.ts";
import { linkScene, startWorktree } from "./task-worktree-helpers.ts";
import {
  RUNNING,
  both,
  branchOf,
  branches,
  commitConfig,
  copySource,
  declare,
  exists,
  git,
  hasRef,
  jig,
  localConfig,
  ok,
  read,
  sharedSource,
  sourceV2,
  unitProject,
  upgrade,
  writeFile,
} from "./upgrade-project-helpers.ts";

const BRANCH = `jig/upgrade-${RUNNING}`;
const esc = (s: string): string => s.replace(/[.\\/+()]/g, "\\$&");

/** `_unit_project_from <version>`: the manifest on main records `version`, so the upgrade that follows comes from it. */
function backdate(dir: string, version: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
  git(dir, "commit", "-q", "-am", `back-date to ${version}`);
}

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-unit", SIDE_BY_SIDE, () => {
test("an upgrade refuses a tree with uncommitted changes, names the way out, and changes nothing", async (t) => {
  const dir = await unitProject(t);
  fs.appendFileSync(path.join(dir, "README.md"), "\n# local edit\n");
  const head = git(dir, "rev-parse", "HEAD");
  const manifest = read(dir, ".ai/manifest");

  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /uncommitted changes/);
  assert.match(both(r), /git stash/);
  assert.match(both(r), /nothing was changed/);
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(exists(dir, ".claude/skills/jig-newthing"), false);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "the refusal staged something");
  assert.equal(read(dir, ".ai/manifest"), manifest);

  // A dry run is read-only and is what status, verify and doctor run: it never refuses, it says what a real run would do.
  const dry = await upgrade(dir, ["--dry-run", "--from", sharedSource()]);
  assert.equal(dry.code, 0, both(dry));
  assert.match(dry.out, /note: a real upgrade would stop: the working tree has uncommitted changes/);
  assert.equal(branchOf(dir), "main");
  assert.doesNotMatch(both(await jig(dir, ["status"])), /note: a real upgrade/);
});

test("at agent.git commit the upgrade is one commit on a branch cut from the base, whatever branch the person stood on", async (t) => {
  const dir = await unitProject(t);
  localConfig(dir, "agent.git: commit");
  const mainHead = git(dir, "rev-parse", "main").trim();
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  writeFile(dir, "task.txt", "task work\n");
  git(dir, "add", "task.txt");
  git(dir, "commit", "-q", "-m", "task work");

  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, new RegExp(`working on branch ${esc(BRANCH)}, cut from main`));
  assert.match(r.out, /committed /);
  assert.match(r.out, /git checkout task\/elsewhere/);
  // Code as new as its source does the work itself, rather than handing it to the source's own jig.
  assert.doesNotMatch(both(r), /handing the upgrade/);
  // Committed only, nothing pushed: the run stays on its branch, which holds the one copy of the upgrade.
  assert.doesNotMatch(both(r), /back on/);
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(git(dir, "rev-parse", "HEAD~1").trim(), mainHead);
  assert.equal(exists(dir, "task.txt"), false, "the upgrade branch carries the task's work");
  assert.equal(git(dir, "rev-list", "--count", "main..HEAD").trim(), "1");
  const subject = git(dir, "log", "-1", "--format=%s");
  assert.match(subject, /Upgrade Jig /);
  assert.match(subject, new RegExp(` -> ${esc(RUNNING)}`));
  const body = git(dir, "log", "-1", "--format=%B");
  assert.match(body, /Manual steps:/);
  assert.match(body, /https:\/\/jig\.fapost\.in\/upgrading/);
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).join("\n"), "");
});

test("at agent.git none the change is staged for one command, and a repeat on the upgrade's own branch carries it on", async (t) => {
  const dir = await unitProject(t);
  const src = sourceV2();
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /git commit -F \.ai\/runtime\/upgrade\/message/);
  assert.equal(exists(dir, ".ai/runtime/upgrade/message"), true);
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(git(dir, "rev-list", "--count", "main..HEAD").trim(), "0");
  assert.notEqual(git(dir, "diff", "--cached", "--name-only").trim(), "", "nothing was staged");

  // With the change still uncommitted: how an interrupted upgrade is finished.
  const again = await upgrade(dir, ["--from", src]);
  assert.equal(again.code, 0, both(again));
  assert.doesNotMatch(both(again), /uncommitted changes/);
  assert.equal(branchOf(dir), BRANCH);
});

test("an upgrade with nothing to change goes back and drops its branch, and from a task branch names the base to merge", async (t) => {
  const dir = await unitProject(t);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /nothing changed; back on main/);
  assert.equal(branchOf(dir), "main");
  assert.equal(branches(dir, "jig/upgrade-*"), "", "the empty upgrade branch was left behind");

  // The base already current and the person on a task branch that is not: the way forward is the base.
  git(dir, "checkout", "-q", "-b", "task/behind");
  const behind = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(behind.code, 0, both(behind));
  assert.match(behind.out, /nothing changed; back on task\/behind/);
  assert.match(behind.out, /git merge main/);
});

test("with one branch for everything the upgrade is committed on the current branch, and no branch is cut or pushed", async (t) => {
  const dir = await unitProject(t);
  commitConfig(dir, "git.branch_per_task", "false", "one branch");
  localConfig(dir, "agent.git: pr");

  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(r.out, /working on branch/);
  assert.doesNotMatch(r.out, /pushed/);
  assert.equal(branchOf(dir), "main");
  assert.match(git(dir, "log", "-1", "--format=%s"), new RegExp(` -> ${esc(RUNNING)}`));
});

test("a run handed off already that is still older than its source says to self-update, before any branch is cut", async (t) => {
  const dir = await unitProject(t);
  // A source that declares a newer version than the running code: only the refusal is under test, so no launcher is needed.
  const newer = declare(copySource(t), "9.9.9");
  const r = await upgrade(dir, ["--from", newer], { env: { JIG_UPGRADE_HANDED_OFF: "0.0.1" } });
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /jig self-update/);
  assert.equal(branchOf(dir), "main");
  assert.equal(branches(dir, "jig/upgrade-*"), "");
});

test("a person's autocrlf stops a real run unless the framework's files are pinned to LF, whichever lines pin them", async (t) => {
  const dir = await unitProject(t);
  git(dir, "config", "core.autocrlf", "true");
  // With the pin `jig init` wrote: nothing to say about autocrlf.
  const pinned = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(pinned.code, 0, both(pinned));
  assert.doesNotMatch(both(pinned), /core\.autocrlf/);

  git(dir, "rm", "-q", "--cached", ".gitattributes");
  fs.rmSync(path.join(dir, ".gitattributes"));
  git(dir, "commit", "-q", "-m", "no attributes");
  const none = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(none.code, 1);
  assert.match(both(none), /core\.autocrlf is true/);
  assert.match(both(none), /\.ai\/manifest text eol=lf/);

  // A project whose .gitattributes still holds only the two lines an older `jig init` wrote (never `.ai/manifest`): `.ai/scripts/jig`
  // reads `lf` there already, so a check that asked about it would never stop the run.
  writeFile(
    dir,
    ".gitattributes",
    "# jig: line endings of the framework's own files, whatever core.autocrlf says\n.ai/scripts/** text eol=lf\n.ai/profiles/**/*.sh text eol=lf\n",
  );
  git(dir, "add", ".gitattributes");
  git(dir, "commit", "-q", "-m", "old-style attributes");
  const old = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(old.code, 1);
  assert.match(both(old), /core\.autocrlf is true/);
  assert.match(both(old), /\.ai\/manifest text eol=lf/);
});

test("a clone made the way Git for Windows makes one is clean to a dry run, and status shows no drift in the files jig pins to LF", async (t) => {
  const dir = await unitProject(t);
  const clone = tmpDir(t);
  fs.rmSync(clone, { recursive: true, force: true });
  git(dir, "-c", "core.autocrlf=true", "clone", "-q", ".", clone);
  git(clone, "config", "core.autocrlf", "true");

  const r = await upgrade(clone, ["--from", sharedSource(), "--dry-run"]);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /0 conflict\(s\)/);
  assert.doesNotMatch(r.out, /a real upgrade would stop/);
  // The framework's own files read as they were installed. (The reader agent files `.claude/agents/*` and `.codex/agents/*` are
  // not in the template .gitattributes' LF pins, so a CRLF clone of them reads as drift, in bash as well: not what this is about.)
  const status = both(await jig(clone, ["status"]));
  const modified = status.split("\n").filter((l) => l.startsWith("  ") && l.trim() !== "").map((l) => l.trim());
  assert.deepEqual(modified.filter((p) => !p.includes("/agents/")), []);
});

test("a session that only ran status, and a task whose branch is not checked out here, do not stop an upgrade", async (t) => {
  const dir = await unitProject(t);
  writeFile(dir, ".ai/runtime/working/708010ad-0000-4000-8000-000000000000", "command: status\n");
  const status = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(status.code, 0, both(status));
  assert.doesNotMatch(both(status), /nothing was changed/);
  assert.doesNotMatch(both(status), /708010ad/);
  assert.equal(branchOf(dir), "main");

  await ok(dir, ["task", "new", "kabanchik-k2-payments"]);
  await ok(dir, ["task", "start", "kabanchik-k2-payments"]);
  git(dir, "checkout", "-q", "main");
  await ok(dir, ["task", "show", "kabanchik-k2-payments"]);
  assert.equal(exists(dir, ".ai/runtime/working/kabanchik-k2-payments"), true);
  const task = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(task.code, 0, both(task));
  assert.doesNotMatch(both(task), /nothing was changed/);
  assert.doesNotMatch(both(task), /kabanchik-k2-payments/);
  assert.equal(branchOf(dir), "main");
});

test("a started task whose branch is checked out here stops the upgrade, naming the task, its branch and the record", async (t) => {
  const dir = await unitProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  const head = git(dir, "rev-parse", "HEAD");

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /nothing was changed/);
  assert.match(both(r), /task T-1 is started and its branch task\/T-1 is checked out here \(record \.ai\/runtime\/working\/T-1\)/);
  assert.match(both(r), /`jig task start T-1 --worktree`/);
  assert.match(both(r), /if another session is still working on it, run the upgrade when it has finished/);
  // It quotes no age or command, since the record was just rewritten by this very run, and never advises deleting it.
  assert.doesNotMatch(both(r), / ago/);
  assert.doesNotMatch(both(r), /delete/);
  assert.equal(branchOf(dir), "task/T-1");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(branches(dir, "jig/upgrade-*"), "", "a refused upgrade cut a branch");
});

test("in the task's own worktree the refusal sends the upgrade to the main checkout", linkScene, async (t) => {
  const dir = await unitProject(t);
  const root = tmpDir(t);
  localConfig(dir, `git.worktree_root: ${root}`);
  const { r, wt } = await startWorktree(dir, "T-1");
  assert.equal(r.code, 0, both(r));
  assert.equal(fs.existsSync(wt), true, `no worktree was made: ${wt}`);
  await ok(wt, ["task", "show", "T-1"]);

  const up = await upgrade(wt, ["--from", sharedSource()]);
  assert.equal(up.code, 1);
  assert.match(both(up), /task T-1 is started and its branch task\/T-1 is checked out here/);
  assert.match(both(up), /run `jig upgrade` in the main checkout instead/);
  assert.doesNotMatch(both(up), /jig task start T-1 --worktree/);
  assert.equal(branchOf(wt), "task/T-1");
});

test("a worktree of a bare repository has no main checkout to name", async (t) => {
  const dir = await unitProject(t);
  const root = tmpDir(t);
  const bare = path.join(root, "bare.git");
  const wt = path.join(root, "bare-wt");
  git(dir, "clone", "-q", "--bare", ".", bare);
  git(bare, "worktree", "add", "-q", wt, "HEAD");
  await ok(wt, ["task", "new", "T-1"]);
  await ok(wt, ["task", "start", "T-1"]);
  // The bare clone has an origin; what is asked of the checkout belongs to the run that works in it
  // (upgrade.merge human, and no level that pushes).
  fs.writeFileSync(path.join(wt, ".ai/config.local.yaml"), "upgrade.merge: human\n");

  const r = await upgrade(wt, ["--from", sharedSource()]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /task T-1 is started and its branch task\/T-1 is checked out here/);
  assert.doesNotMatch(both(r), /run `jig upgrade` in the main checkout instead/);
  assert.match(both(r), /`jig task start T-1 --worktree`/);
});

test("with one branch for everything, a task on the checked-out branch occupies nothing the upgrade would take", async (t) => {
  const dir = await unitProject(t);
  commitConfig(dir, "git.branch_per_task", "false", "one branch");
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /is started and its branch/);
});

test("a `jig verify` running in this checkout stops the upgrade until it has finished", async (t) => {
  const dir = await unitProject(t);
  // A live process that is not this run's own: a record of the run itself is the one that is never a holder.
  writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${dir}\npid: ${process.ppid}\n`);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /`jig verify` is running in this checkout/);

  fs.rmSync(path.join(dir, ".ai/runtime/verify/busy"), { recursive: true });
  assert.equal((await upgrade(dir, ["--from", sharedSource()])).code, 0);
});

test("an invalid agent.git is refused before anything is touched, naming it", async (t) => {
  const dir = await unitProject(t);
  fs.writeFileSync(path.join(dir, ".ai/config.local.yaml"), "agent.git: sometimes\n");
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /invalid agent\.git: sometimes/);
  assert.match(both(r), /nothing was changed/);
  assert.equal(branchOf(dir), "main");
});

test("a base branch that exists nowhere is refused, naming it, and a branch name taken by another ref says nothing changed", async (t) => {
  const dir = await unitProject(t);
  commitConfig(dir, "git.base_branch", "trunk", "trunk");
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /no branch trunk here or on origin/);
  assert.equal(branchOf(dir), "main");

  // The upgrade's branch cannot be made where a ref already holds a name below it.
  commitConfig(dir, "git.base_branch", "main", "main again");
  git(dir, "branch", `${BRANCH}/blocker`);
  const blocked = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(blocked.code, 1);
  assert.match(both(blocked), /could not create branch/);
  assert.match(both(blocked), /nothing was changed/);
  assert.equal(branchOf(dir), "main");
});

test("a second branch is not cut for an upgrade still waiting on its own, but one the base already carries is", async (t) => {
  const dir = await unitProject(t);
  backdate(dir, "0.50.0");
  git(dir, "checkout", "-q", "-b", BRANCH);
  git(dir, "commit", "-q", "--allow-empty", "-m", "earlier upgrade, not merged");
  git(dir, "checkout", "-q", "main");

  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 1);
  assert.match(both(r), new RegExp(`already on branch ${esc(BRANCH)}, which has not been merged into main`));
  assert.equal(branchOf(dir), "main");
  assert.equal(branches(dir, `${BRANCH}-*`), "", "a second upgrade branch was cut");

  // No forge to ask: the refusal names no pull request and reads `failed`.
  const json = await upgrade(dir, ["--from", sourceV2(), "--json"]);
  assert.equal(json.code, 1);
  const error = (JSON.parse(json.out) as { error: { code: string; message: string } }).error;
  assert.equal(error.code, "failed");
  assert.ok(
    error.message.startsWith(`upgrade: the upgrade to ${RUNNING} is already on branch ${BRANCH}, which has not been merged into main yet. Merge it, or`),
    error.message,
  );
});

test("a pull request the forge squashed leaves a branch that is no ancestor of the base, and the base's manifest says it landed", async (t) => {
  const dir = await unitProject(t);
  // The base already records this version: its upgrade landed, though the local branch is no ancestor of it.
  git(dir, "checkout", "-q", "-b", BRANCH);
  git(dir, "commit", "-q", "--allow-empty", "-m", "the upgrade, as its branch had it");
  git(dir, "checkout", "-q", "main");
  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /has not been merged/);
  assert.match(r.out, new RegExp(`working on branch ${esc(BRANCH)}-2`));
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}-2`), true);
});

test("the commit of an upgrade from an old install names the manual steps still outstanding, and only those", async (t) => {
  const dir = await unitProject(t);
  backdate(dir, "0.15.1");
  localConfig(dir, "agent.git: commit");
  // An AGENTS.md whose markers were removed: upgrades cannot reach it, so the person is told to run the jig-init skill.
  const stripped = read(dir, "AGENTS.md").split("\n").filter((l) => !/jig:begin|jig:end/.test(l)).join("\n");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), stripped);
  git(dir, "commit", "-q", "-am", "unmark AGENTS.md");
  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  const body = git(dir, "log", "-1", "--format=%B");
  assert.match(body, /Run the jig-init skill/);
  assert.match(body, /Install the tools your project's checks need/);
  assert.match(body, /jig verify/);
});
});
