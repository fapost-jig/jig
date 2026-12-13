// `jig verify --explain --changed --profile shell` over a shell project whose library script is edited: the shell profile
// (core/verify/profiles/shell.ts, the stock module `jig verify` runs) narrows an edited function to the tests of the scripts
// that call it, and keeps the full set where the diff cannot name what it changed.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): the test_verify_shell_library_* tests.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table and adr-20261210-parity-is-retired-after-its-last-run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { git, jig, writeFile, readFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

const skipOnWindows = { skip: process.platform === "win32" ? "the shell profile's stub runner is a POSIX script" : false };

const SHARED = ["# shared helpers", "SHARED_GLOBAL=1", "", "fa() {", "  printf 'a\\n'", "}", "", "fb() {", "  printf 'b\\n'", "}", "", "# one-line function", "fc() { printf 'c\\n'; }", ""].join("\n");

/** A project with the shell profile installed, a stub tests/run.sh, a shared library and three scripts with a test file each, committed. */
async function buildProject(t: TestCtx): Promise<string> {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  const r = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", "shell"]);
  assert.equal(r.code, 0, r.out + r.err);
  writeFile(dir, "tests/run.sh", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(dir, "tests", "run.sh"), 0o755);
  writeFile(dir, "scripts/lib/shared.sh", SHARED);
  writeFile(dir, "scripts/lib/one.sh", "#!/usr/bin/env bash\nuse_a() {\n  fa\n}\n");
  writeFile(dir, "scripts/lib/two.sh", "#!/usr/bin/env bash\nuse_b() {\n  fb\n}\n");
  writeFile(dir, "scripts/lib/three.sh", "#!/usr/bin/env bash\nuse_one() {\n  use_a\n}\n");
  for (const n of ["one", "two", "three"]) writeFile(dir, `tests/${n}.t.sh`, "test_x() { :; }\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline");
  return dir;
}

const base = (): Promise<string> => prototype("verify-shell-library", (t) => buildProject(t));

/** Add a line to the body of function `fn` of the shared library (`_edit_fn`). */
function editFn(dir: string, fn: string): void {
  const file = "scripts/lib/shared.sh";
  const out = readFile(dir, file)
    .split("\n")
    .flatMap((l) => (l.startsWith(`${fn}() {`) ? [l, "  : edited"] : [l]));
  writeFile(dir, file, out.join("\n"));
}

/** The narrowed plan of the shell profile (`_shell_lib_plan`). */
async function plan(dir: string): Promise<string> {
  const r = await jig(dir, ["verify", "--explain", "--changed", "--profile", "shell"]);
  assert.equal(r.code, 0, r.out + r.err);
  return r.out;
}

const FULL = "PLAN shell: tests (tests/run.sh): full";

describe("a change to a shared library narrows by function", skipOnWindows, () => {
  const mk = async (t: { after(fn: () => void): void }): Promise<string> => copyProject(t, await base());

  test("an edited function reaches the tests of the scripts that call it, transitively", async (t) => {
    const dir = await mk(t);
    editFn(dir, "fb");
    assert.ok((await plan(dir)).includes("PLAN shell: tests (tests/run.sh): filtered (test filters: two::)"));
    git(dir, "checkout", "-q", "scripts/lib/shared.sh");
    editFn(dir, "fa");
    // fa is called by use_a (one.sh), which three.sh calls: both tests, not two.
    const out = await plan(dir);
    assert.ok(out.includes("test filters: one::,three::"), out);
    assert.ok(!out.includes("two::"), out);
  });

  test("a one-line function does not lend its name to the next one when callers are scanned", async (t) => {
    const dir = await mk(t);
    writeFile(dir, "scripts/lib/one.sh", "#!/usr/bin/env bash\nnop() { :; }\nuse_a() {\n  fa\n}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "one-line function before the caller");
    editFn(dir, "fa");
    assert.ok((await plan(dir)).includes("test filters: one::,three::"));
  });

  test("a comment-only change reaches no test", async (t) => {
    const dir = await mk(t);
    writeFile(dir, "scripts/lib/shared.sh", readFile(dir, "scripts/lib/shared.sh").replace("# one-line function", "# a one-line function"));
    assert.ok((await plan(dir)).includes("no changed file maps to this check"));
  });

  test("a function nobody calls stays the full set", async (t) => {
    const dir = await mk(t);
    writeFile(dir, "scripts/lib/shared.sh", readFile(dir, "scripts/lib/shared.sh").replace("fc() { printf", "fc() { : edited; printf"));
    assert.notEqual(git(dir, "status", "--porcelain", "scripts/lib/shared.sh"), "", "the edit did not land");
    assert.ok((await plan(dir)).includes(FULL));
  });

  test("what the diff cannot name stays the full set: a global, a new function, a removed one, a new file", async (t) => {
    const dir = await mk(t);
    const restore = (): void => void git(dir, "checkout", "-q", "scripts/lib/shared.sh");
    writeFile(dir, "scripts/lib/shared.sh", readFile(dir, "scripts/lib/shared.sh").replace("SHARED_GLOBAL=1", "SHARED_GLOBAL=2"));
    assert.ok((await plan(dir)).includes(FULL), "a global, outside any function");
    restore();
    fs.appendFileSync(path.join(dir, "scripts/lib/shared.sh"), "\nfd() { :; }\n");
    assert.ok((await plan(dir)).includes(FULL), "a new function: nothing calls it yet");
    restore();
    writeFile(dir, "scripts/lib/shared.sh", readFile(dir, "scripts/lib/shared.sh").replace("fb() {\n  printf 'b\\n'\n}\n", ""));
    assert.ok((await plan(dir)).includes(FULL), "a removed function");
    restore();
    writeFile(dir, "scripts/lib/fresh.sh", "fz() { :; }\n");
    assert.ok((await plan(dir)).includes(FULL), "a brand new file");
  });

  test("a caller with no test of its own keeps the full set", async (t) => {
    const dir = await mk(t);
    writeFile(dir, "scripts/lib/untested.sh", "#!/usr/bin/env bash\nuse_b2() {\n  fb\n}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "a caller nobody tests");
    editFn(dir, "fb");
    assert.ok((await plan(dir)).includes(FULL));
  });

  test("a caller with no .sh name is answered by the project's map", async (t) => {
    const dir = await mk(t);
    writeFile(dir, "scripts/entry", "#!/usr/bin/env bash\nfb\n");
    fs.chmodSync(path.join(dir, "scripts", "entry"), 0o755);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "entry script");
    editFn(dir, "fb");
    assert.ok((await plan(dir)).includes(FULL), "no .sh name: ALL by the built-in rules");
    git(dir, "checkout", "-q", "scripts/lib/shared.sh");
    writeFile(dir, ".ai/verify/shell.map", "scripts/entry two::\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "map");
    editFn(dir, "fb");
    assert.ok((await plan(dir)).includes("test filters: two::)"));
  });
});
