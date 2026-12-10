// `jig task ship` of a change that raises the version into the default branch (adr-20261026-a-task-that-raises-the-version-is-a-release):
// which files declare a version, what is and is not a raise, and why a release is not merged by the agent. Moved from
// tests/task.t.sh (task bash-tests-to-ts); the fake forge is the one of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseSetup, versionWrite } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const MERGED = "merged https://github.com/example/example/pull/99";

test("a raise of the version is read from each kind of version file and held for a human", async (t) => {
  const rows: Array<[string, string, string, string]> = [
    ["pyproject.toml", "1.0.0", "1.1.0", "pyproject.toml: 1.0.0 -> 1.1.0"],
    ["VERSION+crlf", "1.0.0", "1.1.0", "VERSION: 1.0.0 -> 1.1.0"],
    ["Cargo.toml+package", "0.4.0", "0.5.0", "Cargo.toml: 0.4.0 -> 0.5.0"],
    // [tool.poetry] written with spaces and a comment, its version in a literal (single-quoted) string.
    ["pyproject.toml+poetry", "1.0.0", "1.0.1", "pyproject.toml: 1.0.0 -> 1.0.1"],
  ];
  for (const [file, old, now, line] of rows) {
    const s = await releaseSetup(t, file, old, now);
    s.local("release.merge", "human");
    const r = await s.run(...SHIP);
    assert.equal(r.code, 0, `${file}: ${r.all}`);
    assert.ok(r.out.includes(`this change raises the version in ${line}`), `${file}: ${r.out}`);
    assert.equal(s.stub.mergeArgv, undefined, file);
  }
});

test("what is no release: a dependency's version, the same version written with a v, a lowered version", async (t) => {
  const rows: Array<[string, string, string, string]> = [
    // A dependency's version in a workspace Cargo.toml is not the package's.
    ["a dependency's version", "Cargo.toml", "1.0.0", "2.0.0"],
    ["the same version with a v", "VERSION", "1.0.0", "v1.0.0"],
    // A version that goes down raises nothing (a release never goes back); the ship is an ordinary one.
    ["a lowered version", "VERSION", "1.5.0", "1.4.0"],
  ];
  for (const [what, file, old, now] of rows) {
    const s = await releaseSetup(t, file, old, now);
    s.local("release.merge", "human");
    const r = await s.run(...SHIP);
    assert.equal(r.code, 0, `${what}: ${r.all}`);
    assert.ok(!r.out.includes("raises the version"), `${what}: ${r.out}`);
    assert.ok(r.out.includes(MERGED), `${what}: ${r.out}`);
  }
});

test("a version that is not X.Y.Z cannot be compared as numbers: any change of it is a major release, a draft that is not merged", async (t) => {
  const s = await releaseSetup(t, "VERSION", "1.0", "1.1");
  s.local("release.merge", "agent");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: a major release needs a human; the pull request is a draft"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a raise merged in from a fresher main is main's, not the task's", async (t) => {
  // origin/main is stale here, the local main is not, and the task merged the local main with its raise.
  const s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.33.0");
  s.local("release.merge", "human");
  const stale = s.git("rev-parse", "refs/remotes/origin/main").trim();
  s.git("checkout", "-q", "main");
  versionWrite(s.dir, "scripts/lib/version.sh", "0.34.0");
  s.git("commit", "-q", "-am", "release 0.34.0");
  s.git("push", "-q", "origin", "main");
  s.git("update-ref", "refs/remotes/origin/main", stale);
  s.git("checkout", "-q", "task/T-1");
  s.git("merge", "-q", "--no-edit", "main");
  s.stageChange();
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("raises the version"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);
});

test("the order of the release's holds: outside an unattended run it is the human's, then release.merge, and a draft is never merged", async (t) => {
  // Outside an unattended run a release is the human's, whatever release.merge says.
  let s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  s.local("autopilot.unattended", "false");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: this change raises the version; outside an unattended run a release's merge is the human's"), r.out);
  assert.ok(!r.out.includes("release.merge is human"), r.out);

  s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "agent");
  r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("this change raises the version in scripts/lib/version.sh: 0.33.0 -> 0.34.0"), r.out);
  assert.ok(s.stub.createArgv?.includes("--draft"), s.stub.createArgv);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // A second ship finds the pull request already open; the release is still held.
  s = await releaseSetup(t, "scripts/lib/version.sh", "0.33.0", "0.34.0");
  s.local("release.merge", "human");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.stub.existing = "https://github.com/example/example/pull/99";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("pr https://github.com/example/example/pull/99 (already open)"), r.out);
  assert.ok(r.out.includes("not merged: release.merge is human"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});
