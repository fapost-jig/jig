// The shell module (core/verify/profiles/shell.ts) against stub `shellcheck` and tests/run.sh programs in a git project.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shell } from "../src/core/verify/profiles/shell.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";
import { fakeEnv } from "./runenv-fake-env.ts";
import { git as gitIn, worktreeEnv, linkedWorktree } from "./profile-worktree.ts";

const TABLE: MergedRow[] = [
  { role: "lint", field: "narrowed", value: "-s bash -e SC1091 {selection}" },
  { role: "tests", field: "narrowed", value: "{selection}" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

/** A committed git project with files, a stub shellcheck on PATH and a tests/run.sh that logs its filters and exits `rc`. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>, rc = 0): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.writeFileSync(path.join(bin, "shellcheck"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "version: 0.9.9"; exit 0; fi\necho "shellcheck $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "tests", "run.sh"), `#!/bin/sh\necho "run.sh $*" >> "${log}"\nexit ${rc}\n`, { mode: 0o755 });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return shell(input, { root: p.root, env: { PATH: `${p.bin}:/usr/bin:/bin`, HOME: p.root }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a full run lints every script git lists and runs the whole suite; a changed script with a test file of its own runs that file's filter", skipOnWindows, async (t) => {
  const p = project(t, { "scripts/a.sh": "a() { :; }\n", "tools/run": "#!/usr/bin/env bash\n:\n", "README": "x\n" });
  const r = await run(p);
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "shell: lint (shellcheck): pass (shellcheck 0.9.9)\nshell: tests (tests/run.sh): pass\n");
  assert.deepEqual(calls(p), ["shellcheck -s bash -e SC1091 scripts/a.sh", "shellcheck -s bash -e SC1091 tests/run.sh", "shellcheck -s bash -e SC1091 tools/run", "run.sh "]);

  const q = project(t, { "scripts/a.sh": "a() { :; }\n", "tests/a.t.sh": "test_a() { :; }\n" });
  const s = await run(q, { scope: changed("scripts/a.sh") });
  assert.equal(s.output, "shell: lint (shellcheck): pass (shellcheck 0.9.9, scope: 1 files)\nshell: tests (tests/run.sh): pass (scope: 1 filters)\n");
  assert.deepEqual(calls(q).slice(-1), ["run.sh a::"]);
});

test("an edited function of a library reaches the tests of the scripts that call it", skipOnWindows, async (t) => {
  const p = project(t, {
    "lib/util.sh": "helper() {\n  echo one\n}\n",
    "scripts/b.sh": "b_main() {\n  helper\n}\n",
    "tests/b.t.sh": "test_b() { :; }\n",
  });
  fs.writeFileSync(path.join(p.root, "lib/util.sh"), "helper() {\n  echo two\n}\n");
  const r = await run(p, { scope: changed("lib/util.sh") });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(calls(p).slice(-1), ["run.sh b::"]);
  const plan = await run(p, { scope: changed("lib/util.sh"), explain: true });
  assert.equal(plan.output, "PLAN shell: lint (shellcheck): filtered (changed scripts: lib/util.sh)\nPLAN shell: tests (tests/run.sh): filtered (test filters: b::)\n");
});

test("a change outside any function, or a filter that selects nothing, runs the full set", skipOnWindows, async (t) => {
  const p = project(t, { "lib/util.sh": "X=1\nhelper() { :; }\n", "tests/a.t.sh": "test_a() { :; }\n" });
  fs.writeFileSync(path.join(p.root, "lib/util.sh"), "X=2\nhelper() { :; }\n");
  let r = await run(p, { scope: changed("lib/util.sh") });
  assert.match(r.output, /shell: tests \(tests\/run\.sh\): pass \(scope: not narrowable, ran full set\)\n/);
  r = await run(p, { scope: changed("tests/missing.t.sh") });
  assert.match(r.output, /tests \(tests\/run\.sh\): pass \(scope: filter 'missing::' selects no tests, ran full set\)/);
});

test("under verify.full_run: ci the full set is left to CI", skipOnWindows, async (t) => {
  const p = project(t, { "tests/a.t.sh": "test_a() { :; }\n" });
  const r = await run(p, { scope: { files: ["tests/run.sh"], base: "", fullRun: "ci" } });
  assert.equal(r.output, "shell: lint (shellcheck): pass (shellcheck 0.9.9, scope: 1 files)\nshell: tests (tests/run.sh): skip (scope: not narrowable, full set left to CI)\n");
});

test("a runner killed by a signal is incomplete (3), a failing one fails (1)", skipOnWindows, async (t) => {
  const killed = project(t, { "a.txt": "" }, 137);
  assert.equal((await run(killed, { covered: "lint=other" })).code, 3);
  assert.match((await run(killed, { covered: "lint=other" })).output, /tests \(tests\/run\.sh\): incomplete \(killed by signal 9\)/);
  const failing = project(t, { "a.txt": "" }, 1);
  const r = await run(failing, { covered: "lint=other" });
  assert.equal(r.code, 1);
  assert.equal(r.output, "shell: lint (shellcheck): skip (scope: covered by other, shell:lint)\nshell: tests (tests/run.sh): fail\n");
});

test("everything covered ends 2, and a table with no tests row fails loudly", skipOnWindows, async (t) => {
  const p = project(t, { "a.txt": "" });
  assert.equal((await run(p, { covered: "lint=x tests=y" })).code, 2);
  const r = await run(p, { checks: [{ role: "lint", field: "narrowed", value: "{selection}" }] });
  assert.equal(r.code, 1);
  assert.match(r.output, /shell: tests \(tests\/run\.sh\): fail \(profile\.yaml names no check 'tests'/);
});

// Under an environment the listing and the diff of a narrowed run still come from git on this machine (core/verify/profile-lib.ts
// `git()`): a linked worktree's `.git` is a host path the container lacks. Were they asked there, the listing would fall back to a
// walk (lint an ignored script) and the diff would be unreadable (ALL: the whole suite).
const envSkip = { skip: process.platform === "win32" ? "tests/run.sh must be executable, which Windows does not record" : false };

test("under an environment, a full run in a linked worktree lints what git lists, not what a walk finds", envSkip, async (t) => {
  const { root } = linkedWorktree(t, { "scripts/a.sh": "a() { :; }\n", ".gitignore": "ignored/\n", "tests/run.sh": "exit 0\n" });
  fs.mkdirSync(path.join(root, "ignored"));
  fs.writeFileSync(path.join(root, "ignored/skipped.sh"), "#!/bin/sh\n:\n");
  fs.chmodSync(path.join(root, "tests/run.sh"), 0o755);
  const env = fakeEnv(tmpDir(t), { tools: ["shellcheck", "tests/run.sh"] });
  const input: ProfileInput = { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged" };
  const r = await shell(input, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "" } });
  assert.equal(r.code, 0, r.output);
  const lint = env.calls().filter((c) => c.startsWith("shellcheck -s"));
  assert.ok(lint.includes("shellcheck -s bash -e SC1091 ./scripts/a.sh") || lint.includes("shellcheck -s bash -e SC1091 scripts/a.sh"), lint.join("\n"));
  assert.ok(!lint.some((c) => c.includes("skipped.sh")), lint.join("\n"));
  assert.deepEqual(env.calls().filter((c) => c.startsWith("git")), []);
});

test("under an environment, a narrowed run reads the diff on this machine: the edited function narrows the tests", envSkip, async (t) => {
  const { root } = linkedWorktree(t, {
    "lib/util.sh": "helper() {\n  echo one\n}\n",
    "scripts/b.sh": "b_main() {\n  helper\n}\n",
    "tests/b.t.sh": "test_b() { :; }\n",
    "tests/run.sh": "exit 0\n",
  });
  fs.chmodSync(path.join(root, "tests/run.sh"), 0o755);
  gitIn(root, "update-index", "--chmod=+x", "tests/run.sh");
  gitIn(root, "commit", "-q", "-m", "x");
  fs.writeFileSync(path.join(root, "lib/util.sh"), "helper() {\n  echo two\n}\n");
  const env = fakeEnv(tmpDir(t), { tools: ["shellcheck", "tests/run.sh"] });
  const input: ProfileInput = { name: "shell", dir: "", explain: true, scope: { files: ["lib/util.sh"], base: "", fullRun: "" }, mapped: undefined, covered: "", checks: TABLE, streams: "merged" };
  const r = await shell(input, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: env.prefix, token: "" } });
  assert.equal(r.output, "PLAN shell: lint (shellcheck): filtered (changed scripts: lib/util.sh)\nPLAN shell: tests (tests/run.sh): filtered (test filters: b::)\n");
  assert.deepEqual(env.calls().filter((c) => c.startsWith("git")), []);
});

// The suite gets the scope it ran for, as 0.51.2's verify.sh gave it: JIG_VERIFY_SCOPE and JIG_VERIFY_FILES (a file listing the
// changed files). What only the decision needed (base, full run, mapped) is removed.
function scopeStub(p: Project): void {
  const body = [
    "#!/bin/sh",
    `echo "run.sh $*" >> "${p.log}"`,
    `echo "scope=\${JIG_VERIFY_SCOPE-unset}" >> "${p.log}"`,
    `echo "base=\${JIG_VERIFY_BASE-unset}" >> "${p.log}"`,
    `echo "full=\${JIG_VERIFY_FULL_RUN-unset}" >> "${p.log}"`,
    `echo "mapall=\${JIG_VERIFY_MAPPED_ALL-unset}" >> "${p.log}"`,
    `echo "files=\${JIG_VERIFY_FILES-unset}" >> "${p.log}"`,
    `if [ -n "\${JIG_VERIFY_FILES-}" ]; then sed 's/^/content=/' "$JIG_VERIFY_FILES" >> "${p.log}"; fi`,
    `exit \${STUB_RC:-0}`,
    "",
  ].join("\n");
  fs.writeFileSync(path.join(p.root, "tests", "run.sh"), body, { mode: 0o755 });
}

const hostEnv = (p: Project, extra: Record<string, string> = {}) => ({ PATH: `${p.bin}:/usr/bin:/bin`, HOME: p.root, ...extra });
const withScopeVars = { JIG_VERIFY_BASE: "b", JIG_VERIFY_FULL_RUN: "ci", JIG_VERIFY_MAPPED_ALL: "1" };
const listFiles = (p: Project): string[] => fs.readdirSync(p.root).filter((n) => n.startsWith("jig-verify-files"));
const fileOf = (lines: string[]): string => (lines.find((l) => l.startsWith("files=")) ?? "").slice("files=".length);

test("a scoped run hands the suite its scope and the changed files, and not what only the decision needed", skipOnWindows, async (t) => {
  const p = project(t, { "scripts/a.sh": "a() { :; }\n", "scripts/b.sh": "b() { :; }\n", "tests/a.t.sh": "test_a() { :; }\n", "tests/b.t.sh": "test_b() { :; }\n" });
  scopeStub(p);
  const r = await shell(
    { name: "shell", dir: "", explain: false, scope: { files: ["scripts/a.sh", "scripts/b.sh"], base: "main", fullRun: "" }, mapped: undefined, covered: "", checks: TABLE, streams: "merged" },
    { root: p.root, env: hostEnv(p, withScopeVars), tmpDir: p.root },
  );
  assert.equal(r.code, 0, r.output);
  const lines = calls(p);
  assert.equal(lines.filter((l) => l.startsWith("run.sh ")).length, 2);
  assert.equal(lines.filter((l) => l === "scope=changed").length, 2);
  for (const k of ["base", "full", "mapall"]) assert.equal(lines.filter((l) => l === `${k}=unset`).length, 2, lines.join("\n"));
  assert.deepEqual(lines.filter((l) => l.startsWith("content=")), ["content=scripts/a.sh", "content=scripts/b.sh", "content=scripts/a.sh", "content=scripts/b.sh"]);
  const file = fileOf(lines);
  assert.ok(file !== "" && file !== "unset");
  assert.equal(fs.existsSync(file), false, "the list is removed after the run");
  assert.deepEqual(listFiles(p), []);
});

test("a scoped run that resolves to the full set hands the suite its scope and the files too", skipOnWindows, async (t) => {
  const p = project(t, { "tests/a.t.sh": "test_a() { :; }\n" });
  scopeStub(p);
  const r = await shell(
    { name: "shell", dir: "", explain: false, scope: { files: ["tests/lib/x.sh"], base: "", fullRun: "" }, mapped: undefined, covered: "", checks: TABLE, streams: "merged" },
    { root: p.root, env: hostEnv(p, withScopeVars), tmpDir: p.root },
  );
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /scope: not narrowable, ran full set/);
  const lines = calls(p);
  assert.deepEqual(lines.filter((l) => l.startsWith("run.sh ")), ["run.sh "]);
  assert.ok(lines.includes("scope=changed") && lines.includes("content=tests/lib/x.sh") && lines.includes("base=unset") && lines.includes("full=unset") && lines.includes("mapall=unset"), lines.join("\n"));
  assert.equal(fs.existsSync(fileOf(lines)), false);
  assert.deepEqual(listFiles(p), []);
});

test("an unscoped run hands the suite no scope and no file", skipOnWindows, async (t) => {
  const p = project(t, { "a.txt": "" });
  scopeStub(p);
  const r = await shell(
    { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged" },
    { root: p.root, env: hostEnv(p, withScopeVars), tmpDir: p.root },
  );
  assert.equal(r.code, 0, r.output);
  const lines = calls(p);
  assert.ok(lines.includes("scope=unset") && lines.includes("files=unset") && !lines.some((l) => l.startsWith("content=")), lines.join("\n"));
  assert.deepEqual(listFiles(p), []);
});

test("a failing suite in a scoped run still has its list removed", skipOnWindows, async (t) => {
  const p = project(t, { "scripts/a.sh": "a() { :; }\n", "tests/a.t.sh": "test_a() { :; }\n" });
  scopeStub(p);
  const r = await shell(
    { name: "shell", dir: "", explain: false, scope: { files: ["scripts/a.sh"], base: "", fullRun: "" }, mapped: undefined, covered: "", checks: TABLE, streams: "merged" },
    { root: p.root, env: hostEnv(p, { STUB_RC: "1" }), tmpDir: p.root },
  );
  assert.equal(r.code, 1, r.output);
  const lines = calls(p);
  assert.ok(lines.includes("content=scripts/a.sh"), lines.join("\n"));
  assert.equal(fs.existsSync(fileOf(lines)), false);
  assert.deepEqual(listFiles(p), []);
});

test("under an environment, a scoped run hands the suite no list: the prefix does not carry this machine's environment or paths", envSkip, async (t) => {
  const { root } = linkedWorktree(t, { "scripts/b.sh": "b_main() { :; }\n", "tests/b.t.sh": "test_b() { :; }\n", "tests/run.sh": "exit 0\n" });
  fs.chmodSync(path.join(root, "tests/run.sh"), 0o755);
  const dir = tmpDir(t);
  const env = fakeEnv(dir, { tools: ["shellcheck", "tests/run.sh"] });
  // The fake prefix logs only the words it is handed; the variables travel in its environment, so a wrapper in front of it writes
  // down what reached the prefix.
  const seen = path.join(dir, "seen.log");
  const wrapper = path.join(dir, "wrap");
  fs.writeFileSync(wrapper, `#!/bin/sh\nprintf 'scope=%s files=%s\\n' "\${JIG_VERIFY_SCOPE-unset}" "\${JIG_VERIFY_FILES-unset}" >> "${seen}"\nexec "$@"\n`, { mode: 0o755 });
  const input: ProfileInput = { name: "shell", dir: "", explain: false, scope: { files: ["scripts/b.sh"], base: "", fullRun: "" }, mapped: undefined, covered: "", checks: TABLE, streams: "merged" };
  const r = await shell(input, { root, env: worktreeEnv(root), tmpDir: root, exec: { prefix: [wrapper, ...env.prefix], token: "" } });
  assert.equal(r.code, 0, r.output);
  const reached = fs.readFileSync(seen, "utf8").split("\n").filter((l) => l !== "");
  assert.ok(reached.length > 0, "nothing went through the prefix");
  for (const l of reached) assert.equal(l, "scope=unset files=unset");
  const suite = env.rawCalls().filter((c) => c.includes("tests/run.sh"));
  assert.ok(suite.length > 0, env.rawCalls().join("\n"));
  assert.ok(!env.rawCalls().some((c) => c.includes("JIG_VERIFY_FILES") || c.includes("JIG_VERIFY_SCOPE") || c.includes("jig-verify-files")), env.rawCalls().join("\n"));
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith("jig-verify-files")), []);
});
