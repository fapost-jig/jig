// The release numbers and the framework source checkout, as core/version.ts, core/release.ts and storage/framework.ts
// answer them: which tag is a release, which of two versions is newer, what a source declares, whether a checkout is a
// release (at its tag, the top of its own repository) or unreleased code (`X.Y.Z+<sha>`, `X.Y.Z+unknown`), where it
// stands, and what `jig version` prints from one, directly or through a project's link. Literal expectations only.
//
// Moved from tests/dispatcher.t.sh (task bash-tests-to-ts-7): test_release_version_accepts_only_three_numeric_fields,
// test_version_newer_*, test_newest_release_*, test_declared_version_reads_exactly_one_quoted_declaration,
// test_source_release_*, test_source_version_fails_without_a_declared_version, test_version_core_drops_the_build_part,
// test_source_where_names_branch_detached_and_no_git, test_dispatcher_version_*.
// Rests on adr-20261106-copy-mode-projects-take-released-code-only and adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { exec } from "../src/core/exec.ts";
import { newestRelease } from "../src/core/release.ts";
import { declaredVersion } from "../src/core/storage/framework.ts";
import { atReleaseTag, releaseVersion, sourceReleased, sourceVersion, sourceWhere, versionCore, versionNewer } from "../src/core/version.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git } from "./task-helpers.ts";

const ctx = { root: "/", exec, clock: systemClock({}), env: {} };

function writeVersionSh(dir: string, version: string): void {
  fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "lib", "version.sh"), `JIG_VERSION="${version}"\n`);
}

/** `_src_fixture`: a minimal framework checkout, released: one commit, tagged v<version>. */
function released(t: { after(fn: () => void): void }, version = "1.2.3"): string {
  const dir = tmpDir(t);
  writeVersionSh(dir, version);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "release");
  git(dir, "tag", "-a", `v${version}`, "-m", `v${version}`);
  return dir;
}

/** `_src_commit`: one more commit, past whatever tag HEAD carries. */
function commitPast(dir: string): string {
  fs.appendFileSync(path.join(dir, "change.txt"), `${Math.random()}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "past the tag");
  return sha(dir);
}

const sha = (dir: string): string => git(dir, "rev-parse", "--short=7", "HEAD").trim();

/** `_src_state`: "<release yes|no> <version>" as the port answers for `dir`. */
async function state(dir: string): Promise<string> {
  const declared = declaredVersion(path.join(dir, "scripts"));
  const rel = declared !== undefined && (await atReleaseTag(ctx, dir, declared));
  return `${rel ? "yes" : "no"} ${(await sourceVersion(ctx, dir)) ?? "-"}`;
}

test("a release tag is v and three numeric fields, leading zeros kept; nothing else is one", () => {
  const got = ["v0.1.0", "v10.20.30", "v01.2.3", "0.1.0", "v1.0.0-rc1", "v1.0", "v1.0.0.0", "v1..0", "va.b.c", ""].map((t) => `${t}=${releaseVersion(t) ?? "no"}`);
  assert.equal(got.join(" "), "v0.1.0=0.1.0 v10.20.30=10.20.30 v01.2.3=01.2.3 0.1.0=no v1.0.0-rc1=no v1.0=no v1.0.0.0=no v1..0=no va.b.c=no =no");
});

test("versions compare field by field as numbers, a build suffix ignored, anything unreadable is never newer", () => {
  const pairs: Array<[string, string]> = [
    ["0.10.0", "0.9.0"],
    ["1.0.0", "0.99.99"],
    ["0.1.1", "0.1.0"],
    ["0.1.0", "0.1.0"],
    ["0.9.0", "0.10.0"],
    ["08.0.0", "7.0.0"],
    ["1.0.0-rc1", "0.1.0"],
    ["0.1.0", "junk"],
    // `X.Y.Z+<sha>` is unreleased code and orders by its X.Y.Z alone.
    ["0.41.0+abc1234", "0.40.0"],
    ["0.40.0+abc", "0.40.0"],
    ["0.40.0", "0.40.0+abc"],
    ["0.40.0+abc", "0.41.0"],
    ["0.40.0+abc", "0.40.0+def"],
  ];
  const got = pairs.map(([a, b]) => `${a}${versionNewer(a, b) ? ">" : "!>"}${b}`).join(" ");
  assert.equal(
    got,
    "0.10.0>0.9.0 1.0.0>0.99.99 0.1.1>0.1.0 0.1.0!>0.1.0 0.9.0!>0.10.0 08.0.0>7.0.0 1.0.0-rc1!>0.1.0 0.1.0!>junk " +
      "0.41.0+abc1234>0.40.0 0.40.0+abc!>0.40.0 0.40.0!>0.40.0+abc 0.40.0+abc!>0.41.0 0.40.0+abc!>0.40.0+def",
  );
});

test("the build part is dropped from a version, and only that", () => {
  assert.equal(["1.2.3", "1.2.3+abc1234", "1.2.3+unknown", "0.40.0+0123456", ""].map((v) => `[${versionCore(v)}]`).join(" "), "[1.2.3] [1.2.3] [1.2.3] [0.40.0] []");
});

test("the newest release is read from tags and `git ls-remote` lines alike; with no release tag there is none", () => {
  const lines = ["4e41650e\trefs/tags/v0.9.0", "0b9ed917\trefs/tags/v0.9.0^{}", "v0.10.0", "v1.0.0-rc1", "not-a-release", "refs/tags/v0.2.0"];
  assert.equal(newestRelease(`${lines.join("\n")}\n`), "v0.10.0");
  assert.equal(newestRelease("v1.0.0-rc1\nlatest\n"), undefined);
});

test("a source declares its version only by exactly one quoted JIG_VERSION line", (t) => {
  const dir = tmpDir(t);
  const put = (name: string, body?: string): void => {
    if (body === undefined) return;
    fs.mkdirSync(path.join(dir, name, "scripts", "lib"), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "scripts", "lib", "version.sh"), body);
  };
  put("one", '# comment\nJIG_VERSION="1.2.3"\nexport JIG_VERSION\n');
  put("two", 'JIG_VERSION="1.2.3"\nJIG_VERSION="2.0.0"\n');
  put("bare", "JIG_VERSION=1.2.3\n");
  fs.mkdirSync(path.join(dir, "none"));
  const got = ["one", "two", "bare", "none"].map((d) => `${d}=${declaredVersion(path.join(dir, d, "scripts")) ?? "no"}`);
  assert.equal(got.join(" "), "one=1.2.3 two=no bare=no none=no");
});

test("a checkout is a release only at the tag of the version it declares; past it, raised without a tag, or on any other commit it is X.Y.Z+<sha>", async (t) => {
  const dir = released(t);
  assert.equal(await state(dir), "yes 1.2.3");
  // A branch at the release commit holds the release's bytes.
  git(dir, "checkout", "-q", "-b", "somewhere-else");
  assert.equal(await state(dir), "yes 1.2.3");
  // A branch past the tag, and the same commit detached.
  const past = commitPast(dir);
  assert.equal(await state(dir), `no 1.2.3+${past}`);
  git(dir, "checkout", "-q", "--detach");
  assert.equal(await state(dir), `no 1.2.3+${past}`);
  // Detached at the tag again.
  git(dir, "checkout", "-q", "--detach", "v1.2.3");
  assert.equal(await state(dir), "yes 1.2.3");
  // The version raised and committed, not tagged: the tag at HEAD (none) is not for the declared version.
  git(dir, "checkout", "-q", "-b", "raise");
  writeVersionSh(dir, "1.2.4");
  git(dir, "commit", "-q", "-am", "raise the version");
  assert.equal(await state(dir), `no 1.2.4+${sha(dir)}`);
  assert.equal(await sourceReleased(ctx, dir), false);
});

test("a source without git, one inside somebody else's repository, and one that declares nothing are never a release", async (t) => {
  const bare = tmpDir(t);
  writeVersionSh(bare, "1.2.3");
  assert.equal(await state(bare), "no 1.2.3+unknown");

  // A copy of the framework placed inside somebody else's repository must not answer with that repository's tags.
  const outer = released(t);
  writeVersionSh(path.join(outer, "vendor", "jig"), "1.2.3");
  git(outer, "add", "-A");
  git(outer, "commit", "-q", "--amend", "--no-edit");
  git(outer, "tag", "-f", "-a", "v1.2.3", "-m", "v1.2.3");
  assert.equal(await state(path.join(outer, "vendor", "jig")), "no 1.2.3+unknown");

  const none = tmpDir(t);
  assert.equal(await sourceVersion(ctx, none), undefined);
  assert.equal(declaredVersion(path.join(none, "scripts")), undefined);
  assert.equal(await sourceReleased(ctx, none), false);
});

test("where an unreleased checkout stands is said as a branch, detached, or not a git checkout", async (t) => {
  const dir = released(t);
  const bare = tmpDir(t);
  writeVersionSh(bare, "1.2.3");
  const at = sha(dir);
  assert.equal(await sourceWhere(ctx, dir), `on branch main at ${at}`);
  assert.equal(await sourceWhere(ctx, bare), "not a git checkout");
  git(dir, "checkout", "-q", "--detach");
  assert.equal(await sourceWhere(ctx, dir), `detached at ${at}`);
});

/** A whole framework tree as `isSourceRoot` knows one (skills/, templates/, scripts/jig), released at v1.2.3. */
function frameworkCheckout(t: { after(fn: () => void): void }): string {
  const dir = tmpDir(t);
  writeVersionSh(dir, "1.2.3");
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.2.3\n");
  fs.writeFileSync(path.join(dir, "scripts", "jig"), "#!/bin/sh\n");
  for (const d of ["skills", "templates"]) {
    fs.mkdirSync(path.join(dir, d));
    fs.writeFileSync(path.join(dir, d, ".keep"), "");
  }
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "release");
  git(dir, "tag", "-a", "v1.2.3", "-m", "v1.2.3");
  return dir;
}

async function jigAt(entryDir: string, argv: string[]): Promise<string> {
  let out = "";
  const code = await run({ argv, env: {}, cwd: entryDir, entryDir, io: { out: (s) => (out += s), err: () => undefined } });
  assert.equal(code, 0);
  return out;
}

test("`jig --version` and `jig version` of a framework checkout name unreleased code: the plain number at the tag, X.Y.Z+<sha> past it", async (t) => {
  const dir = frameworkCheckout(t);
  const scripts = path.join(dir, "scripts");
  assert.equal(await jigAt(scripts, ["--version"]), "jig 1.2.3\n", "at its tag the plain number");
  const past = commitPast(dir);
  assert.equal(await jigAt(scripts, ["--version"]), `jig 1.2.3+${past}\n`);
  assert.equal(await jigAt(scripts, ["version"]), `jig 1.2.3+${past}\n`);
});

test("link mode: the version run through a project's .ai/scripts link names the checkout's code too", noSymlinks, async (t) => {
  const dir = frameworkCheckout(t);
  const past = commitPast(dir);
  const project = tmpDir(t);
  fs.mkdirSync(path.join(project, ".ai"));
  fs.symlinkSync(path.join(dir, "scripts"), path.join(project, ".ai", "scripts"), "dir");
  assert.equal(await jigAt(path.join(project, ".ai", "scripts"), ["--version"]), `jig 1.2.3+${past}\n`);
});
