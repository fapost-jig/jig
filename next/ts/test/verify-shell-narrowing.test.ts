// The shell profile through `jig verify --changed` in a project `jig init --profiles shell` installed, with a stub `shellcheck` on the
// PATH of the run and a `tests/run.sh` that logs the filters it is started with (`run-log`, one per line, "(full)" for none): how the
// project's map (`-`, a `?` that falls back to the built-in rule, a glob token that is no file name), a filter that selects no test,
// a script with no test file and a `function test_x` written across lines decide the narrowed run; what an edited function of a shared
// library runs; what `verify.full_run: ci` leaves to CI beside filters and alone, and `--full` runs; and `.shellcheckrc`, which
// widens the lint to the whole tree, or leaves that to CI. The module's own cases without the dispatcher are in profile-shell.test.ts,
// the plan of a library edit in verify-shell-library.test.ts.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): test_verify_shell_profile_map_*, test_verify_shell_profile_full_run_*,
// test_verify_shell_profile_recognises_*, test_verify_shell_library_function_edit_runs_*, test_verify_shell_full_run_*,
// test_verify_shell_profile_widens_*. Rests on ADR-0041 (the map) and its 2026-10-08 amendment (under `ci` an ALL alone is left to CI).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git, readFile, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { commitAll, installProject, shellcheckStub, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";
import type { Verdict } from "./verify-gate-helpers.ts";

const RUNNER = "#!/usr/bin/env bash\nif [ $# -eq 0 ]; then\n  echo \"(full)\" >> run-log\nelse\n  printf '%s\\n' \"$@\" >> run-log\nfi\nexit 0\n";

const SHARED = ["# shared helpers", "SHARED_GLOBAL=1", "", "fa() {", "  printf 'a\\n'", "}", "", "fb() {", "  printf 'b\\n'", "}", "", "# one-line function", "fc() { printf 'c\\n'; }", ""].join("\n");

/** `_fixture_shell_scope_project`: the shell profile installed, a tests/run.sh stub that logs its filters, committed. */
const scopeBase = (): Promise<string> =>
  prototype("verify-shell-narrowing-scope", async (p: TestCtx) => {
    const dir = await installProject(p, "shell");
    write(dir, "tests/run.sh", RUNNER, 0o755);
    commitAll(dir, "a stub runner");
    return dir;
  });

/** `_fixture_shell_lib_project`: that, a shared library, three scripts and a test file for each, committed. */
const libBase = (): Promise<string> =>
  prototype("verify-shell-narrowing-lib", async (p: TestCtx) => {
    const dir = await copyProject(p, await scopeBase());
    write(dir, "scripts/lib/shared.sh", SHARED);
    write(dir, "scripts/lib/one.sh", "#!/usr/bin/env bash\nuse_a() {\n  fa\n}\n");
    write(dir, "scripts/lib/two.sh", "#!/usr/bin/env bash\nuse_b() {\n  fb\n}\n");
    write(dir, "scripts/lib/three.sh", "#!/usr/bin/env bash\nuse_one() {\n  use_a\n}\n");
    for (const n of ["one", "two", "three"]) write(dir, `tests/${n}.t.sh`, "test_x() { :; }\n");
    commitAll(dir, "a library");
    return dir;
  });

interface Sh {
  readonly root: string;
  /** `jig verify <args>` with the stub shellcheck on the PATH. */
  run(...args: string[]): Promise<Verdict>;
  /** What the runner was started with, by line, or undefined when it never ran. */
  runLog(): string | undefined;
  /** The paths the stub shellcheck was given, by line, or undefined when it never ran. */
  linted(): string | undefined;
  clearLogs(): void;
}

async function shellProject(t: TestCtx, base: () => Promise<string>): Promise<Sh> {
  const root = await copyProject(t, await base());
  const bin = tmpDir(t);
  const log = path.join(tmpDir(t), "sc-linted.log");
  shellcheckStub(bin, "1.0.0", 0, log);
  const read = (file: string): string | undefined => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined);
  return {
    root,
    run: (...args) => verify(root, args, { bin: [bin] }),
    runLog: () => read(path.join(root, "run-log")),
    linted: () => read(log),
    clearLogs: () => {
      fs.rmSync(path.join(root, "run-log"), { force: true });
      fs.rmSync(log, { force: true });
    },
  };
}

const ci = (root: string): void => {
  fs.appendFileSync(path.join(root, ".ai", "config.yaml"), "\nverify.full_run: ci\n");
  commitAll(root, "ci");
};
const SCRIPT = "#!/usr/bin/env bash\necho hi\n";
const CHANGED = "#!/usr/bin/env bash\necho hi2\n";

/** Edit the global of the shared library, which no function holds: the diff cannot say what it reaches (ALL). */
const editGlobal = (root: string): void => writeFile(root, "scripts/lib/shared.sh", readFile(root, "scripts/lib/shared.sh").replace("SHARED_GLOBAL=1", "SHARED_GLOBAL=2"));

test("a map `-` for the changed script skips the narrowed run, and a `?` falls back to the built-in rule: the script's own test file", skipOnWindows, async (t) => {
  let s = await shellProject(t, scopeBase);
  write(s.root, ".ai/verify/shell.map", "skip.sh -\n");
  write(s.root, "skip.sh", SCRIPT, 0o755);
  commitAll(s.root, "baseline");
  write(s.root, "skip.sh", CHANGED, 0o755);
  let r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): skip (scope: no changed file maps to a test)"), r.out);
  assert.equal(s.runLog(), undefined);

  s = await shellProject(t, scopeBase);
  write(s.root, ".ai/verify/shell.map", "irrelevant/** -\n");
  write(s.root, "foo.sh", SCRIPT, 0o755);
  write(s.root, "tests/foo.t.sh", "test_something() { :; }\n");
  commitAll(s.root, "baseline");
  write(s.root, "foo.sh", CHANGED, 0o755);
  r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: 1 filters)"), r.out);
  assert.ok(s.runLog()?.includes("foo::"), s.runLog());
});

test("a filter that selects no test, or a script with no test file, runs the full set and says why", skipOnWindows, async (t) => {
  let s = await shellProject(t, scopeBase);
  write(s.root, "tests/foo.t.sh", "# placeholder, no test functions in this file\n");
  commitAll(s.root, "baseline");
  fs.appendFileSync(path.join(s.root, "tests", "foo.t.sh"), "# still no test functions\n");
  let r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: filter 'foo::' selects no tests, ran full set)"), r.out);
  assert.ok(s.runLog()?.includes("(full)"), s.runLog());

  s = await shellProject(t, scopeBase);
  write(s.root, "lonely.sh", SCRIPT, 0o755);
  commitAll(s.root, "baseline");
  write(s.root, "lonely.sh", CHANGED, 0o755);
  r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: not narrowable, ran full set)"), r.out);
  assert.ok(s.runLog()?.includes("(full)"), s.runLog());
});

test("a `function test_x` with its brace on the next line is a test of the file, and a map decision's glob token is never a file name", skipOnWindows, async (t) => {
  let s = await shellProject(t, scopeBase);
  write(s.root, ".ai/verify/shell.map", "trigger.sh foo::test_bar\n");
  write(s.root, "tests/foo.t.sh", "function test_bar\n{\n  :\n}\n");
  write(s.root, "trigger.sh", SCRIPT, 0o755);
  commitAll(s.root, "baseline");
  write(s.root, "trigger.sh", CHANGED, 0o755);
  let r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: 1 filters)"), r.out);
  assert.ok(!r.out.includes("selects no tests"), r.out);
  assert.ok(s.runLog()?.includes("foo::test_bar"), s.runLog());

  // `a*` is a literal filter, though files a1 and a2 sit in the project root.
  s = await shellProject(t, scopeBase);
  write(s.root, "a1", "");
  write(s.root, "a2", "");
  write(s.root, ".ai/verify/shell.map", "trigger.sh a*\n");
  write(s.root, "trigger.sh", SCRIPT, 0o755);
  commitAll(s.root, "baseline");
  write(s.root, "trigger.sh", CHANGED, 0o755);
  r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: filter 'a*' selects no tests, ran full set)"), r.out);
  assert.ok(!r.out.includes("filter 'a1'") && !r.out.includes("filter 'a2'"), r.out);
});

test("an edited function of a shared library starts the runner with only the filters of the scripts that call it", skipOnWindows, async (t) => {
  const s = await shellProject(t, libBase);
  writeFile(s.root, "scripts/lib/shared.sh", readFile(s.root, "scripts/lib/shared.sh").replace("fb() {\n", "fb() {\n  : edited\n"));
  const r = await s.run("--changed", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: 1 filters)"), r.out);
  assert.equal(s.runLog(), "two::\n");
});

test("under verify.full_run: ci the full set an ALL asks for is left to CI, beside filters and alone, and --full runs it here", skipOnWindows, async (t) => {
  const s = await shellProject(t, libBase);
  ci(s.root);
  editGlobal(s.root);

  // ALL alone (ADR-0041, amended 2026-10-08): skipped, counted, and the way to run it named.
  let r = await s.run("--changed", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): skip (scope: not narrowable, full set left to CI)"), r.out);
  assert.ok(r.out.includes("verify: 1 check(s) left their full set to CI (verify.full_run: ci); jig verify --full runs it here"), r.out);
  assert.equal(s.runLog(), undefined);

  // The plan says the same.
  r = await s.run("--changed", "--explain", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN shell: tests (tests/run.sh): skip (scope: changed paths require the full set, full set left to CI)"), r.out);

  r = await s.run("--full", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("left to CI"), r.out);
  assert.ok(s.runLog()?.includes("(full)"), s.runLog());
  s.clearLogs();

  // Beside the filters of a changed test, the ALL is dropped and the filters run.
  fs.appendFileSync(path.join(s.root, "tests", "two.t.sh"), "test_y() { :; }\n");
  r = await s.run("--changed", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): pass (scope: 1 filters, full set left to CI)"), r.out);
  assert.equal(s.runLog(), "two::\n");
});

test("under verify.full_run: local an ALL beside filters keeps the full set", skipOnWindows, async (t) => {
  const s = await shellProject(t, libBase);
  editGlobal(s.root);
  fs.appendFileSync(path.join(s.root, "tests", "two.t.sh"), "test_y() { :; }\n");
  const r = await s.run("--changed", "--profile", "shell");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("scope: not narrowable, ran full set"), r.out);
  assert.ok(!r.out.includes("left to CI"), r.out);
});

/** A shell project with a tracked script and a `.shellcheckrc`, committed. */
const rcBase = (): Promise<string> =>
  prototype("verify-shell-narrowing-rc", async (p: TestCtx) => {
    const dir = await installProject(p, "shell");
    write(dir, "tracked.sh", "#!/usr/bin/env bash\necho tracked\n", 0o755);
    write(dir, ".shellcheckrc", "# shellcheck config\n");
    commitAll(dir, "baseline with a tracked script and .shellcheckrc");
    return dir;
  });

test("a changed .shellcheckrc widens the lint to the whole tree", skipOnWindows, async (t) => {
  const s = await shellProject(t, rcBase);
  fs.appendFileSync(path.join(s.root, ".shellcheckrc"), "# widened\n");
  const r = await s.run("--changed");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("scope: .shellcheckrc changed, whole tree"), r.out);
  assert.ok(s.linted()?.includes("tracked.sh"), s.linted());
});

test("under verify.full_run: ci the whole-tree lint a changed .shellcheckrc asks for is left to CI, a changed script is still linted, and --full lints the tree", skipOnWindows, async (t) => {
  const s = await shellProject(t, rcBase);
  ci(s.root);
  fs.appendFileSync(path.join(s.root, ".shellcheckrc"), "# widened\n");
  let r = await s.run("--changed", "--profile", "shell");
  assert.ok(r.out.includes("shell: lint (shellcheck): skip (scope: .shellcheckrc changed; whole script set, full set left to CI)"), r.out);
  assert.ok(r.out.includes("check(s) left their full set to CI"), r.out);
  assert.equal(s.linted(), undefined);

  r = await s.run("--changed", "--explain", "--profile", "shell");
  assert.ok(r.out.includes("PLAN shell: lint (shellcheck): skip (scope: .shellcheckrc changed; whole script set, full set left to CI)"), r.out);

  r = await s.run("--full", "--profile", "shell");
  assert.ok(!r.out.includes("left to CI"), r.out);
  assert.ok(s.linted()?.includes("tracked.sh"), s.linted());
  s.clearLogs();

  git(s.root, "checkout", "-q", ".shellcheckrc");
  fs.appendFileSync(path.join(s.root, "tracked.sh"), "echo more\n");
  r = await s.run("--changed", "--profile", "shell");
  assert.ok(r.out.includes("shell: lint (shellcheck): pass (shellcheck 1.0.0, scope: "), r.out);
  assert.ok(!r.out.includes("left to CI"), r.out);
  assert.ok(s.linted()?.includes("tracked.sh"), s.linted());
});
