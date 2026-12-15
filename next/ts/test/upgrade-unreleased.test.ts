// Code that is in no release (core/install/upgrade.ts `checkSource`, `sourceTakenVersion`; upgradePending): a copy-mode project takes released
// code only, and says so with the version it would be (`X.Y.Z+<sha>`), unless `--unreleased` takes it on purpose, when the manifest
// records the build and the branch is named for the build; a release tag with local changes is `+<sha>.dirty`; the released
// code replaces the build and the manifest names the plain version again; link mode takes any source; and the pending question is
// "unknown" (4) for a source that is no release.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself. The
// newer-unreleased hand-off with the flag is upgrade-handoff.test.ts: "a real run older than its source hands the whole run to the
// source's own port, with the flags bash passes".

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { upgradePending } from "../src/core/install/upgrade.ts";
import { cleanEnv } from "./helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { BRANCH, esc } from "./upgrade-scenario-helpers.ts";
import {
  PATH_NO_JIG,
  RUNNING,
  both,
  branchOf,
  branches,
  commitAll,
  copySource,
  declare,
  git,
  installFrom,
  jig,
  plainRepo,
  read,
  recordSource,
  sharedSource,
  unitProject,
  upgrade,
  writeFile,
} from "./upgrade-project-helpers.ts";
import type { TestCtx } from "./upgrade-project-helpers.ts";

/** `fixture_unreleased_source`: a copy of the released source with one commit past its release tag, in a directory of the test's own. */
function unreleasedSource(t: TestCtx, base: string = sharedSource()): { dir: string; sha: string } {
  const dir = copySource(t, base);
  fs.appendFileSync(path.join(dir, "profiles/generic/profile.yaml"), "\n# past the release tag\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", "past the release tag");
  return { dir, sha: git(dir, "rev-parse", "--short=7", "HEAD").trim() };
}

/** The upgrade branch the project stands on is merged into main, as its pull request would be, and the project is back on main. */
function landOnMain(dir: string): void {
  const branch = branchOf(dir);
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", branch);
}

const version = (dir: string): string => /^jig\.version: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1] ?? "";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-unreleased", SIDE_BY_SIDE, () => {
test("an unreleased source is refused, naming the build it is and the flag that takes it, and nothing is changed; a dry run and --json refuse too", async (t) => {
  const dir = await unitProject(t);
  const { dir: src, sha } = unreleasedSource(t);
  const head = git(dir, "rev-parse", "HEAD");
  const manifest = read(dir, ".ai/manifest");

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /is not a release/);
  assert.match(both(r), /--unreleased/);
  assert.ok(both(r).includes(`+${sha}`), both(r));
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(branchOf(dir), "main");
  assert.equal(branches(dir, "jig/upgrade-*"), "", "a refused upgrade made a branch");
  assert.equal(git(dir, "status", "--porcelain", "--untracked-files=no"), "", "a refused upgrade changed tracked files");
  assert.equal(read(dir, ".ai/manifest"), manifest);

  const dry = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.equal(dry.code, 1, both(dry));
  assert.match(both(dry), /is not a release/);
  assert.doesNotMatch(both(dry), /dry run/);

  const json = await upgrade(dir, ["--from", src, "--json"]);
  assert.equal(json.code, 1);
  assert.match(json.out, /"code":"unreleased-source"/);
  assert.equal(branchOf(dir), "main");
});

test("a source that is no git checkout cannot say what it is: refused as `+unknown`", async (t) => {
  const dir = await unitProject(t);
  const src = copySource(t);
  fs.rmSync(path.join(src, ".git"), { recursive: true, force: true });
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /not a git checkout/);
  assert.match(both(r), /\+unknown/);
});

test("--unreleased takes the code and records the build, the branch named for the build; the released code then records the plain version again", async (t) => {
  const dir = await unitProject(t);
  const { dir: src, sha } = unreleasedSource(t);

  const r = await upgrade(dir, ["--from", src, "--unreleased"]);
  assert.equal(r.code, 0, both(r));
  assert.equal(version(dir), `${RUNNING}+${sha}`);
  // The branch is named for the build, so it never takes the name of the release's own upgrade branch.
  assert.ok(both(r).includes(`${BRANCH}+${sha}`), both(r));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "took unreleased code");
  landOnMain(dir);

  // The released code replaces what the unreleased code changed, by hash, and the manifest says it is the release again.
  const back = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(back.code, 0, both(back));
  assert.equal(version(dir), RUNNING);
  assert.doesNotMatch(read(dir, ".ai/manifest"), /jig\.version: [0-9.]+\+/);
});

test("unreleased code that matches the release in every framework path still records the release when the released source comes", async (t) => {
  // One commit past the tag, outside the framework paths: an install from it places nothing the release lacks.
  const { dir: src } = unreleasedSource(t);
  writeFile(src, "README.md", "not a framework file\n");
  commitAll(src, "past the tag, outside framework paths");
  const dir = plainRepo(t);
  const init = await jig(dir, ["init", "--from", src, "--unreleased"]);
  assert.equal(init.code, 0, both(init));
  assert.match(version(dir), new RegExp(`^${esc(RUNNING)}\\+`));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init from unreleased code");

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), /manifest updated/);
  assert.equal(version(dir), RUNNING);
});

test("a release tag with local changes is refused as itself, `--unreleased` takes it as a dirty build, and the release replaces it", async (t) => {
  const dir = await unitProject(t);
  const src = copySource(t);
  const sha = git(src, "rev-parse", "--short=7", "HEAD").trim();
  fs.appendFileSync(path.join(src, "profiles/generic/profile.yaml"), "\n# edited at the tag\n");
  const head = git(dir, "rev-parse", "HEAD");
  const manifest = read(dir, ".ai/manifest");

  const dry = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.equal(dry.code, 1, both(dry));
  assert.match(both(dry), /at its release tag with uncommitted changes/);

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /at its release tag with uncommitted changes/);
  assert.match(both(r), /--unreleased/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(read(dir, ".ai/manifest"), manifest);

  const taken = await upgrade(dir, ["--from", src, "--unreleased"]);
  assert.equal(taken.code, 0, both(taken));
  assert.equal(version(dir), `${RUNNING}+${sha}.dirty`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "took a dirty build");
  landOnMain(dir);

  const back = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(back.code, 0, both(back));
  assert.equal(version(dir), RUNNING);
});

test("a source that declares a newer version and is unreleased is refused without the flag, before any hand-off", async (t) => {
  const dir = await unitProject(t);
  const newer = declare(copySource(t), "9.9.9");
  fs.appendFileSync(path.join(newer, "profiles/generic/profile.yaml"), "\n# past the tag\n");
  git(newer, "add", "-A");
  git(newer, "commit", "-q", "--no-verify", "-m", "past the tag");

  const r = await upgrade(dir, ["--from", newer]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /is not a release/);
  assert.doesNotMatch(both(r), /handing the upgrade/);
  assert.equal(branchOf(dir), "main");
});

test("link mode does not refuse an unreleased source: links lead to the checkout, whatever it is", noSymlinks, async (t) => {
  const { dir: src } = unreleasedSource(t);
  const dir = await installFrom(t, src, "--link");
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /is not a release/);
});

test("the pending question is unknown (4) for a recorded source that is no release, with nothing listed", async (t) => {
  const dir = await unitProject(t);
  const { dir: src } = unreleasedSource(t);
  // The project's recorded source is now code no release contains.
  recordSource(dir, src);
  // From the project's installed copy, which is no source root: the source is then the one the manifest records.
  const ctx = {
    root: dir,
    exec,
    clock: systemClock({}),
    env: cleanEnv({ HOME: dir, PATH: PATH_NO_JIG }),
    keys: KEY_LISTS,
    lib: path.join(dir, ".ai", "scripts", "lib"),
  };
  const p = await upgradePending(ctx);
  assert.equal(p.code, 4);
  assert.deepEqual(p.lines, []);
});
});
