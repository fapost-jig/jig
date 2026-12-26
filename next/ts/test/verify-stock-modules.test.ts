// A stock profile that has a TypeScript module runs it, whether or not a `verify.sh` is installed: the source ships no
// `verify.sh` for the twelve stock profiles. What `jig verify` does with one in link mode and in copy mode, and
// what `jig upgrade` does with the leftover scripts of an older install. Which of them runs, the module or a leftover
// script (unedited, edited, not in the manifest), is the stock gate of profile-lib.test.ts.
// The fixtures build their own source: they do not read the profiles' `verify.sh` of this checkout, which is going away.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { releaseSource } from "./status-head-helpers.ts";
import { installProjectFrom, jigIn, strippedSource } from "./verify-stock-helpers.ts";
import { git } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

// The script leaves a file in the project root (its output goes to the process's own stdout, not to the run's captured one).
const SCRIPT = "#!/usr/bin/env bash\ntouch script.ran\nexit 0\n";
const ranScript = (dir: string): boolean => fs.existsSync(path.join(dir, "script.ran"));
const MODULE_LINE = /generic: repository: skip \(no stack-specific checks/;

const rel = ".ai/profiles/generic/verify.sh";
const read = (dir: string, f: string): string => fs.readFileSync(path.join(dir, f), "utf8");

/** What `git hash-object` says of `file`: the hash a manifest line records. */
function hashOf(dir: string, f: string): string {
  return git(dir, "hash-object", f).trim();
}

/** Plant `verify.sh` as an older install left it, with or without the manifest line of its bytes. */
function leftover(dir: string, body: string, listed: boolean): void {
  fs.writeFileSync(path.join(dir, rel), body);
  if (listed) fs.appendFileSync(path.join(dir, ".ai/manifest"), `${hashOf(dir, rel)} ${rel}\n`);
}

test("the fixture source ships no verify.sh", (t) => {
  const src = strippedSource(t);
  assert.equal(fs.existsSync(path.join(src, "profiles/generic/profile.yaml")), true);
  for (const p of fs.readdirSync(path.join(src, "profiles"))) assert.equal(fs.existsSync(path.join(src, "profiles", p, "verify.sh")), false, p);
});

for (const mode of ["link", "copy"] as const) {
  test(`a stock profile installed without verify.sh runs its module in ${mode} mode`, async (t) => {
    const dir = await installProjectFrom(t, strippedSource(t), ["--profiles", "python", ...(mode === "link" ? ["--link"] : [])]);
    assert.equal(fs.existsSync(path.join(dir, rel)), false, "no verify.sh was installed");
    const r = await jigIn(dir, ["verify"]);
    assert.match(r.out, MODULE_LINE);
    // A profile with checks of its own, and none of its tools here: nothing ran, and the run says so.
    for (const line of ["python: lint (ruff): skip", "python: typecheck (mypy): skip", "python: tests (pytest): skip", "RESULT python: skip"]) assert.ok(r.out.includes(line), r.out);
    assert.equal(r.code, 3, r.out);
    assert.doesNotMatch(r.out, /no verify\.sh|SKIP generic|not installed/);
    assert.doesNotMatch(r.out, /FAIL/);
  });
}

test("--explain plans a module profile that has no verify.sh", async (t) => {
  const dir = await installProjectFrom(t, strippedSource(t), []);
  const r = await jigIn(dir, ["verify", "--explain"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /PLAN generic: repository: skip/);
  assert.doesNotMatch(r.out, /unknown \(no verify\.sh\)|error \(/);
});

test("a profile without a module and without verify.sh is still a pure layer or a broken install, as before", async (t) => {
  const dir = await installProjectFrom(t, strippedSource(t), []);
  // A project's own profile: a directory with a profile.yaml and no script.
  fs.mkdirSync(path.join(dir, ".ai/profiles/mine"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai/profiles/mine/profile.yaml"), "name: mine\n");
  fs.writeFileSync(path.join(dir, ".ai/config.yaml"), "profiles: [generic, mine]\nadapters: [claude, codex]\n");
  const r = await jigIn(dir, ["verify"]);
  assert.match(r.out, /SKIP mine: no verify\.sh/);
});

// --- jig upgrade -----------------------------------------------------------------------------------------------------

/** A copy-mode project installed from the stripped source, its install committed, with a leftover verify.sh placed. */
async function upgradeProject(t: TestCtx, body: string): Promise<{ dir: string; src: string }> {
  const src = strippedSource(t);
  const dir = await installProjectFrom(t, src, []);
  leftover(dir, body, true);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "an older install's script");
  // The source moves on (a changed profile), so there is something to upgrade to.
  const next = tmpDir(t);
  fs.cpSync(src, next, { recursive: true });
  fs.appendFileSync(path.join(next, "profiles/generic/profile.yaml"), "\n# the source moved on\n");
  releaseSource(next);
  return { dir, src: next };
}

test("jig upgrade from a source that ships no verify.sh deletes an unedited one and its manifest line", async (t) => {
  const { dir, src } = await upgradeProject(t, SCRIPT);
  const r = await jigIn(dir, ["upgrade", "--from", src, "--unreleased"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^delete \.ai\/profiles\/generic\/verify\.sh$/m);
  assert.equal(fs.existsSync(path.join(dir, rel)), false);
  assert.doesNotMatch(read(dir, ".ai/manifest"), /generic\/verify\.sh/);
});

test("jig upgrade keeps an edited verify.sh the source no longer ships, and the project's script goes on running", async (t) => {
  const { dir, src } = await upgradeProject(t, SCRIPT);
  fs.appendFileSync(path.join(dir, rel), "# edited by the project\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "edited");
  const r = await jigIn(dir, ["upgrade", "--from", src, "--unreleased"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^keep-orphaned-modified \.ai\/profiles\/generic\/verify\.sh$/m);
  assert.match(read(dir, rel), /edited by the project/);
  const v = await jigIn(dir, ["verify"]);
  assert.equal(ranScript(dir), true, v.out);
});

