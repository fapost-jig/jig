// `jig task ship` of a release (a change that raises the version into the default branch) and of the notes that release
// carries: which version files are read, who may merge a release, the draft of a major one, the Release-Notes-Through
// trailer and the guard that refuses a release whose notes are behind the base (before the push and again right before the
// merge), and `jig task set <id> notes_through`. Also what the ship takes from the clone's own settings only
// (agent.ci_timeout, agent.git).
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261026-a-task-that-raises-the-version-is-a-release, adr-20261112-release-notes-name-the-commit-they-describe and
// adr-20260921-agent-git-rights-are-a-local-setting; the forge is the fake of task-prdo-helpers.ts. The version files
// themselves are covered by task-ship-release.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, localConfig, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { Ship, programsDir, releaseSetup, routeDone, shipSetup, versionWrite } from "./task-prdo-helpers.ts";
import { cutFromEpic, configLine, head, rewriteState } from "./task-staging-helpers.ts";
import { tmpDir } from "./helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";
const MERGED = `merged ${PR}`;

type T = { after(fn: () => void): void };

/** `rship_setup <file> <old> <new> [<file2> <version2>]`: releaseSetup with a second version file that no change touches. */
async function releaseWith(t: T, file: string, old: string, now: string, other: [string, string]): Promise<Ship> {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  versionWrite(dir, file, old);
  git(dir, "add", file);
  versionWrite(dir, other[0], other[1]);
  git(dir, "add", other[0]);
  git(dir, "commit", "-q", "-m", `fixture: version ${old}`);
  const originDir = tmpDir(t, "jig-origin-");
  const origin = path.join(originDir, "origin.git");
  git(originDir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  const s = new Ship(dir, origin, programsDir(t));
  await s.ok("task", "new", "T-1");
  await s.ok("task", "start", "T-1");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
  localConfig(dir, "agent.git: merge");
  localConfig(dir, "agent.ci_timeout: 0");
  localConfig(dir, "autopilot.unattended: true");
  await routeDone(s, "T-1");
  await s.ok("task", "set", "T-1", "notes_through", git(dir, "rev-parse", "origin/main").trim());
  versionWrite(dir, file, now);
  git(dir, "add", file);
  return s;
}

/** `rship_advance_origin <subject>`: an empty commit lands on origin's main from a clone of its own. */
function advanceOrigin(s: Ship, subject: string): void {
  const other = fs.mkdtempSync(path.join(path.dirname(s.origin), "adv-"));
  git(other, "clone", "-q", s.origin, ".");
  git(other, "commit", "-q", "--allow-empty", "-m", subject);
  git(other, "push", "-q", "origin", "HEAD:main");
  fs.rmSync(other, { recursive: true, force: true });
}

/** `rship_drop_notes_through`: the task never recorded where its notes end. */
function dropNotesThrough(s: Ship): void {
  rewriteState(s, (x) => x.replace(/^notes_through:.*\n/m, ""));
}

/** The branch the clone is on, as origin has it ("" when it was never pushed). */
const pushed = (s: Ship): string => s.originGit("branch", "--list", s.git("branch", "--show-current").trim()).trim();

const lastMessage = (s: Ship): string => s.git("log", "-1", "--format=%B");

test("a raise is read from package.json and composer.json, and from a later file when an earlier one is unchanged; release.merge human holds it", async (t) => {
  // A raise in version.sh: the pull request is opened, said where the version rose, and the merge is the person's.
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("this change raises the version in scripts/lib/version.sh: 0.33.0 -> 0.34.0"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(r.out.includes("not merged: release.merge is human in this clone; the release's merge is the person's"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  for (const [file, old, now] of [
    ["composer.json", "2.0.0", "2.0.1"],
    ["package.json", "1.4.0", "1.5.0"],
  ] as const) {
    s = await releaseSetup(t, file, old, now);
    s.local("release.merge", "human");
    r = await s.run(...SHIP);
    assert.equal(r.code, 0, `${file}: ${r.all}`);
    assert.ok(r.out.includes(`this change raises the version in ${file}: ${old} -> ${now}`), `${file}: ${r.out}`);
    assert.ok(r.out.includes("not merged: release.merge is human"), `${file}: ${r.out}`);
    assert.equal(s.stub.mergeArgv, undefined, file);
  }

  // VERSION comes before package.json in the order the files are asked, and it did not change: the raise is still found.
  s = await releaseWith(t, "package.json", "1.4.0", "1.5.0", ["VERSION", "1.0.0"]);
  s.local("release.merge", "human");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("this change raises the version in package.json: 1.4.0 -> 1.5.0"), r.out);
  assert.ok(r.out.includes("not merged: release.merge is human"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("with release.merge agent a patch release is merged as a ready pull request; a major one is a draft that asks for a human and is not merged", async (t) => {
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.33.1");
  s.local("release.merge", "agent");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("this change raises the version"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);
  assert.ok(!(s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);

  s = await releaseSetup(t, "scripts/lib/version.sh", "1.2.3", "2.0.0");
  s.local("release.merge", "agent");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.equal((s.stub.createBody ?? "").split("\n")[0], "Needs a human: major release?");
  assert.ok((s.stub.createBody ?? "").includes("Body line one."), s.stub.createBody);
  assert.ok(r.out.includes("not merged: a major release needs a human; the pull request is a draft"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a change that is no release is merged as before: the same version, a first declaration, a raise into an epic, and no notes_through is no refusal", async (t) => {
  // The version stays; and a task that never recorded its notes is not asked for them.
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.33.0");
  s.local("release.merge", "human");
  dropNotesThrough(s);
  s.stageChange();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("raises the version"), r.out);
  assert.ok(!r.out.includes("not sent"), r.out);
  assert.ok(!r.out.includes("Release-Notes-Through"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);

  // The first declaration of a version in the project is nothing to compare with.
  s = await shipSetup(t, "merge", "");
  s.local("release.merge", "human");
  s.local("autopilot.unattended", "true");
  versionWrite(s.dir, "composer.json", "0.1.0");
  s.git("add", "composer.json");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("raises the version"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);

  // A raise into an epic is not a raise into the default branch.
  s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  cutFromEpic(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("raises the version"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);
});

test("the ship appends the commit its release notes describe as a trailer, once", async (t) => {
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("release notes describe the base through"), r.out);
  assert.ok(lastMessage(s).includes(`Release-Notes-Through: ${s.git("rev-parse", "origin/main").trim()}`), lastMessage(s));

  // A message that already carries the trailer is not given a second one.
  s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  fs.appendFileSync(path.join(s.dir, "msg.txt"), `\nRelease-Notes-Through: ${s.git("rev-parse", "origin/main").trim()}\n`);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(lastMessage(s).split("\n").filter((l) => l.startsWith("Release-Notes-Through: ")).length, 1);
});

test("notes_through stores the full sha of a commit and refuses a value that is not one", async (t) => {
  const s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  const full = s.git("rev-parse", "origin/main").trim();
  let r = await s.run("task", "set", "T-1", "notes_through", s.git("rev-parse", "--short", "origin/main").trim());
  assert.equal(r.code, 0, r.all);
  assert.ok(fs.readFileSync(path.join(taskDir(s.dir, "T-1"), "state"), "utf8").includes(`notes_through: ${full}`));

  const before = fs.readFileSync(path.join(taskDir(s.dir, "T-1"), "state"), "utf8");
  r = await s.run("task", "set", "T-1", "notes_through", "not-a-commit");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("notes_through is not a commit here: not-a-commit"), r.all);
  assert.equal(fs.readFileSync(path.join(taskDir(s.dir, "T-1"), "state"), "utf8"), before);
});

test("a release whose notes are not recorded is refused before anything is pushed, at push the notes are not asked for", async (t) => {
  const s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  dropNotesThrough(s);
  s.local("agent.git", "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("not sent: this change raises the version"), r.all);
  assert.ok(r.all.includes("Release-Notes-Through"), r.all);
  assert.equal(pushed(s), "");
  assert.equal(s.stub.createArgv, undefined);

  // At push nothing is opened and the notes are not looked at.
  s.local("agent.git", "push");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("stopped at push"), r.out);
  assert.ok(!r.out.includes("not sent"), r.out);
});

test("a release whose notes are behind the base is refused naming what reached it, and goes through once the notes reach its tip", async (t) => {
  const s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("agent.git", "pr");
  advanceOrigin(s, "Late feature on main");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("not sent: this change raises the version"), r.all);
  assert.ok(r.all.includes("1 commit(s) reached the base after"), r.all);
  assert.ok(r.all.includes("Late feature on main"), r.all);
  assert.equal(pushed(s), "");
  assert.equal(s.stub.createArgv, undefined);

  // The notes are written up to the tip: the same ship now opens the pull request.
  s.git("fetch", "-q", "origin");
  await s.ok("task", "set", "T-1", "notes_through", s.git("rev-parse", "origin/main").trim());
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(!r.out.includes("not sent"), r.out);
});

test("a release is not merged when the base moves after the pull request is opened, or while the checks are awaited", async (t) => {
  // Between the push and the merge: the base moves at `pr create`.
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.33.1");
  s.local("release.merge", "agent");
  s.stub.onCreate = () => advanceOrigin(s, "Raced onto main");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(r.out.includes("not merged: 1 commit(s) reached the base after"), r.out);
  assert.ok(r.out.includes("Raced onto main"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // After the ship-time checks, before the merge: the base moves at `pr checks`.
  s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.33.1");
  s.local("release.merge", "agent");
  const stub = s.stub;
  let moved = false;
  s.forge.rules.unshift({
    cmd: "gh",
    match: "pr checks",
    answer: (a) => {
      if (!moved) advanceOrigin(s, "Landed during CI");
      moved = true;
      return stub.gh(a);
    },
  });
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: 1 commit(s) reached the base after"), r.out);
  assert.ok(r.out.includes("Landed during CI"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a release shipped again with only newer notes makes an empty commit that carries them", async (t) => {
  const s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("agent.git", "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  advanceOrigin(s, "Landed after the first ship");
  s.git("fetch", "-q", "origin");
  const tip = s.git("rev-parse", "origin/main").trim();
  const first = head(s);
  await s.ok("task", "set", "T-1", "notes_through", tip);
  s.stub.existing = PR;

  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`no change but the release notes reaching ${s.git("rev-parse", "--short", tip).trim()}`), r.out);
  assert.ok(!r.out.includes("not sent"), r.out);
  assert.notEqual(head(s), first, "no new commit was made");
  assert.ok(lastMessage(s).includes(`Release-Notes-Through: ${tip}`), lastMessage(s));
});

test("the merge level reads agent.ci_timeout and agent.git from the clone's own settings only", async (t) => {
  // agent.git: merge in the project's config is nobody's right to merge: the clone's own none stands.
  const s = await shipSetup(t, "none", "");
  configLine(s, "agent.git: merge");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.equal(s.stub.mergeArgv, undefined);

  // An unreadable timeout of the clone is refused before anything is merged.
  s.local("agent.git", "merge");
  s.local("agent.ci_timeout", "soon");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: invalid agent.ci_timeout: soon (expected whole minutes)"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);

  // The same words in the project's config are not read at all.
  const local = path.join(s.dir, ".ai", "config.local.yaml");
  fs.writeFileSync(local, fs.readFileSync(local, "utf8").replace(/^agent\.ci_timeout:.*\n/m, ""));
  configLine(s, "agent.ci_timeout: soon");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(MERGED), r.out);
});
