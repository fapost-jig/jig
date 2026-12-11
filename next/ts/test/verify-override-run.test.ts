// `jig verify` over a pure layer that overrides, drops or merges the checks of the base it extends: what the run and `--explain` say
// and refuse, which profile runs a covered check, and the sentence of a run whose checks were all dropped. The profiles' own
// verify.sh runs through bash in an installed project, asking the project's profile library for each command line. Moved from
// tests/verify.t.sh (task bash-tests-to-ts-6): the tests of layer overrides, of a run whose checks were dropped, and of covers
// meeting overrides. Rests on adr-20261118-a-layer-overrides-its-bases-checks-by-role; the lint of each override line is held
// by verify-profiles-model.test.ts and verify-layer-refusal.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skipOnWindows, write } from "./verify-gate-helpers.ts";
import { countLines, exists, genericProject, overrideBase, setProfiles, stackBase, stackLayer, verifyAll as verify } from "./verify-project-profiles.ts";

const has = (out: string, text: string): void => assert.ok(out.includes(text), `missing ${JSON.stringify(text)} in:\n${out}`);
const lacks = (out: string, text: string): void => assert.ok(!out.includes(text), `unexpected ${JSON.stringify(text)} in:\n${out}`);

/** A base and a pure layer `top` over it with `lines`. */
async function overrideProject(t: { after(fn: () => void): void }, ...lines: string[]): Promise<string> {
  const root = await genericProject(t);
  overrideBase(root, "base");
  stackLayer(root, "top", "base", ...lines);
  return root;
}

/** The base's profile.yaml with `scope: [changed, explain]`, so a narrowed run reaches it. */
function baseNarrows(root: string): void {
  const file = path.join(root, ".ai", "profiles", "base", "profile.yaml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^scope: .*/m, "scope: [changed, explain]"));
}

test("a layer overrides the arguments of a base check and names itself before the base's lines; --explain shows it and runs nothing; the base named alone gets none", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.full: --fast");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: pass (cmd run-tests --fast)");
  // the field it left alone, and the other role, are the base's
  has(r.out, "base: lint: pass (cmd lint)");
  has(r.out, "verify: base:tests: full from top");
  lacks(r.out, "verify: base:lint");
  // said before the base's own lines
  const said = r.out.slice(0, r.out.indexOf("base: tests"));
  has(said, "verify: base:tests: full from top");

  r = await verify(root, ["--profile", "base"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: pass (cmd run-tests --all)");
  lacks(r.out, "from top");

  fs.rmSync(path.join(root, "base.ran"), { force: true });
  r = await verify(root, ["--explain", "--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: base:tests: full from top");
  has(r.out, "PLAN base: tests: full (cmd run-tests --fast)");
  has(r.out, "PLAN base: lint: full (cmd lint)");
  assert.ok(!exists(root, "base.ran"));
});

test("a layer overrides narrowed and command, and erases a field with empty brackets", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.narrowed: --pick {selection}", "checks.lint.command: other-lint", "checks.lint.full: []");
  let r = await verify(root, ["--profile", "top"], { env: { BASE_MODE: "narrowed" } });
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: pass (cmd run-tests --pick s1 s2)");
  has(r.out, "base: lint: pass (cmd other-lint)");
  has(r.out, "verify: base:tests: narrowed from top");
  has(r.out, "verify: base:lint: command, full from top");

  // `full: []` erases the base's `--all`.
  stackLayer(root, "top", "base", "checks.tests.full: []");
  r = await verify(root, ["--profile", "top"]);
  has(r.out, "base: tests: pass (cmd run-tests)");
});

test("a layer drops a check in a run and in a preview, and the drop is named by the check's own skip", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.drop: true");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: skip (scope: dropped by top, base:tests)");
  has(r.out, "base: lint: pass (cmd lint)");
  lacks(r.out, "run-tests");
  lacks(r.out, "verify: base:tests");

  r = await verify(root, ["--explain", "--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "PLAN base: tests: skip (scope: dropped by top, base:tests)");
  has(r.out, "PLAN base: lint: full (cmd lint)");
});

test("two layers in a chain win field by field and both are named; the lower layer alone has its own", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "base");
  stackLayer(root, "mid", "base", "checks.tests.full: --mid", "checks.tests.narrowed: --mid {selection}");
  stackLayer(root, "top", "mid", "checks.tests.full: --top");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: pass (cmd run-tests --top)");
  has(r.out, "verify: base:tests: full from top; narrowed from mid");
  // the tree is the one the green run above carries over (adr-20261208-verify-carries-a-green-run-over-docs-and-comments): ask again
  r = await verify(root, ["--rerun", "--profile", "top"], { env: { BASE_MODE: "narrowed" } });
  has(r.out, "base: tests: pass (cmd run-tests --mid s1 s2)");
  // the layer under the top one alone: its own full
  r = await verify(root, ["--rerun", "--profile", "mid"]);
  has(r.out, "base: tests: pass (cmd run-tests --mid)");
  has(r.out, "verify: base:tests: full, narrowed from mid");
});

test("a field or a drop over a role a lower layer dropped is refused; the lower layer alone and another role above it are fine", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "base");
  stackLayer(root, "mid", "base", "checks.tests.drop: true");
  stackLayer(root, "top", "mid", "checks.tests.full: --top");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL top: profile.yaml:3: base:tests is dropped by mid; an override here would never be read");
  lacks(r.out, "RESULT");
  r = await verify(root, ["--explain", "--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "PLAN top: error (profile.yaml:3: base:tests is dropped by mid; an override here would never be read)");

  // a second drop of the same role is refused for the same reason
  stackLayer(root, "top", "mid", "checks.tests.drop: true");
  r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL top: profile.yaml:3: base:tests is dropped by mid");

  // the lower layer alone is fine, and a role it left alone can still be changed above it
  stackLayer(root, "top", "mid", "checks.lint.command: other-lint");
  r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: skip (scope: dropped by mid, base:tests)");
  has(r.out, "base: lint: pass (cmd other-lint)");
});

test("a profile whose every check was dropped is named, not blamed on missing tools; narrowed, the ending and the exit code are what they were", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.drop: true", "checks.lint.drop: true");
  // a full run streams live and reads no output: the gap ending, as ever, exit 3
  let r = await verify(root, ["--full", "--profile", "top"]);
  assert.equal(r.code, 3, r.out);
  has(r.out, "verify: nothing was checked, so this is not a pass — every check of base was dropped by top; nothing verified it");
  lacks(r.out, "install the project's tools");
  // the combined ending replaces the plain line, it does not follow it
  assert.equal(countLines(r.out, "was dropped by top"), 1, r.out);

  // narrowed to changed files: the exit code and the ending are what they were (every skip names a scope), and the dropped
  // checks are said beside it
  baseNarrows(root);
  write(root, "changed.txt", "x\n");
  r = await verify(root, ["--changed", "--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: every check of base was dropped by top; nothing verified it");
  lacks(r.out, "so this is not a pass");
  has(r.out, "this change touches nothing any profile covers");
});

test("a dropped base beside a profile that skips by scope does not refuse a narrowed run", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.drop: true", "checks.lint.drop: true");
  baseNarrows(root);
  write(root, ".ai/profiles/other/profile.yaml", "name: other\nscope: [changed]\n");
  write(root, ".ai/profiles/other/verify.sh", '#!/usr/bin/env bash\necho "other: tests: skip (scope: changed, nothing in scope)"\nexit 2\n', 0o755);
  setProfiles(root, "top", "other");
  write(root, "notes.md", "x\n");
  const r = await verify(root, ["--changed"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: every check of base was dropped by top; nothing verified it");
  has(r.out, "this change touches nothing any profile covers");
  lacks(r.out, "so this is not a pass");
});

test("a dropped base is named beside a passing or a failing profile, once, and the exit code stays the other profile's", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.drop: true", "checks.lint.drop: true");
  write(root, ".ai/profiles/other/profile.yaml", "name: other\n");
  write(root, ".ai/profiles/other/verify.sh", '#!/usr/bin/env bash\necho "other: tests: pass (cmd t)"\nexit 0\n', 0o755);
  setProfiles(root, "top", "other");
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: every check of base was dropped by top; nothing verified it");
  assert.equal(countLines(r.out, "was dropped by top"), 1, r.out);
  lacks(r.out, "so this is not a pass");

  write(root, ".ai/profiles/other/verify.sh", '#!/usr/bin/env bash\necho "other: tests: FAIL"\nexit 1\n', 0o755);
  r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "verify: every check of base was dropped by top; nothing verified it");
  assert.equal(countLines(r.out, "was dropped by top"), 1, r.out);
});

test("dropping only some checks still passes, and says nothing of a dropped profile", skipOnWindows, async (t) => {
  const root = await overrideProject(t, "checks.tests.drop: true");
  const r = await verify(root, ["--full", "--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  lacks(r.out, "was dropped by");
});

test("two branches over one base changing one role are refused; different roles merge", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "base");
  stackLayer(root, "a", "base", "checks.tests.full: --a");
  stackLayer(root, "b", "base", "checks.tests.full: --b");
  setProfiles(root, "a", "b");
  let r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL b: profile.yaml:3: a and b both override base:tests; base runs once, so one of them would be ignored");
  lacks(r.out, "RESULT");
  r = await verify(root, ["--explain"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "PLAN b: error (profile.yaml:3: a and b both override base:tests");

  // different roles merge: the base runs with both layers' fields
  stackLayer(root, "b", "base", "checks.lint.command: other-lint");
  r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "base: tests: pass (cmd run-tests --a)");
  has(r.out, "base: lint: pass (cmd other-lint)");
  has(r.out, "verify: base:tests: full from a");
  has(r.out, "verify: base:lint: command from b");
});

test("an override of a role the base does not narrow, or of a base with no check table, is refused and nothing runs", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "base");
  stackLayer(root, "top", "base", "checks.lint.narrowed: {selection}");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL top: profile.yaml:");
  has(r.out, "base:lint does not narrow; a narrowed override would never be read");
  lacks(r.out, "RESULT");
  r = await verify(root, ["--explain", "--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "PLAN top: error (profile.yaml:");
  has(r.out, "base:lint does not narrow; a narrowed override would never be read");
  lacks(r.out, "PLAN base");

  // a base that lists the role but declares no table: its verify.sh would not read one
  stackBase(root, "plain");
  fs.appendFileSync(path.join(root, ".ai", "profiles", "plain", "profile.yaml"), "checks: [tests]\n");
  stackLayer(root, "top", "plain", "checks.tests.full: --x");
  r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL top: profile.yaml:3: plain declares no check table; an override of plain:tests would not be read");
  assert.ok(!exists(root, "plain.ran"));
});

test("a layer with its own verify.sh cannot override a base role it shares a name with: its rows are its own table", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "base");
  // `top` has its own verify.sh and its own `tests`: its rows are its own table, and the base's `tests` is out of reach.
  overrideBase(root, "top");
  write(
    root,
    ".ai/profiles/top/profile.yaml",
    "name: top\nextends: base\nscope: [explain]\nchecks: [tests, lint]\nchecks.tests.command: own-tests\nchecks.tests.full: --own\nchecks.lint.command: own-lint\n",
  );
  const r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "top: tests: pass (cmd own-tests --own)");
  has(r.out, "base: tests: pass (cmd run-tests --all)");
  lacks(r.out, "verify: base:tests");
});

// --- covers and overrides ---------------------------------------------------------------------------------------------------

/** `up` covers `low:tests`; `warehouse` is a pure layer over `up`. Both bases have a table and stand their checks down through the library. */
async function coverOverrideProject(t: { after(fn: () => void): void }): Promise<string> {
  const root = await genericProject(t);
  overrideBase(root, "up", "covers: [low:tests]");
  overrideBase(root, "low");
  stackLayer(root, "warehouse", "up");
  setProfiles(root, "warehouse", "low");
  return root;
}

test("a dropped check covers nothing, and the lower profile runs it", skipOnWindows, async (t) => {
  const root = await coverOverrideProject(t);
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "low: tests: skip (scope: covered by up, low:tests)");
  has(r.out, "up: tests: pass (cmd run-tests --all)");

  stackLayer(root, "warehouse", "up", "checks.tests.drop: true");
  r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: up:tests is dropped by warehouse, so up no longer covers low:tests; low runs it");
  has(r.out, "up: tests: skip (scope: dropped by warehouse, up:tests)");
  has(r.out, "low: tests: pass (cmd run-tests --all)");
  lacks(r.out, "covered by up");

  r = await verify(root, ["--explain"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: up:tests is dropped by warehouse, so up no longer covers low:tests; low runs it");
  has(r.out, "PLAN up: tests: skip (scope: dropped by warehouse, up:tests)");
  has(r.out, "PLAN low: tests: full (cmd run-tests --all)");
});

test("a dropped check that is itself covered keeps its own cover, until nothing above runs it", skipOnWindows, async (t) => {
  const root = await coverOverrideProject(t);
  // `myapp covers up:tests`, `up covers low:tests` and `warehouse` dropping up's tests still run the suite once, in myapp.
  overrideBase(root, "myapp", "covers: [up:tests]");
  stackLayer(root, "warehouse", "up", "checks.tests.drop: true");
  setProfiles(root, "myapp", "warehouse", "low");
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  assert.equal(countLines(r.out, ": tests: pass"), 1, r.out);
  has(r.out, "myapp: tests: pass (cmd run-tests --all)");
  has(r.out, "up: tests: skip (scope: covered by myapp, up:tests)");
  has(r.out, "low: tests: skip (scope: covered by myapp, low:tests)");
  has(r.out, "verify: warning: warehouse overrides up:tests, but myapp runs it in this run (covers), so the override has no effect");
  lacks(r.out, "no longer covers");
  lacks(r.out, "was dropped by");

  r = await verify(root, ["--explain"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(countLines(r.out, ": tests: full ("), 1, r.out);
  has(r.out, "PLAN myapp: tests: full (cmd run-tests --all)");
  has(r.out, "PLAN low: tests: skip (scope: covered by myapp, low:tests)");
  lacks(r.out, "no longer covers");

  // myapp's own tests dropped too: nothing above runs up's tests, so both covers are lifted, low runs the suite once, and each
  // line names the profile that really runs it (not up, whose tests are dropped).
  stackLayer(root, "mytop", "myapp", "checks.tests.drop: true");
  setProfiles(root, "mytop", "warehouse", "low");
  r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  assert.equal(countLines(r.out, ": tests: pass"), 1, r.out);
  has(r.out, "low: tests: pass (cmd run-tests --all)");
  has(r.out, "up: tests: skip (scope: dropped by warehouse, up:tests)");
  has(r.out, "myapp: tests: skip (scope: dropped by mytop, myapp:tests)");
  has(r.out, "verify: up:tests is dropped by warehouse, so up no longer covers low:tests; low runs it");
  has(r.out, "verify: myapp:tests is dropped by mytop, so myapp no longer covers up:tests; low runs it");
  lacks(r.out, "up runs it");
});

test("an override of a check another profile covers is warned of, and works with the coverer out of the run", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  overrideBase(root, "up", "covers: [low:tests]");
  overrideBase(root, "low");
  stackLayer(root, "shop", "low", "checks.tests.full: --x");
  setProfiles(root, "up", "shop");
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: warning: shop overrides low:tests, but up runs it in this run (covers), so the override has no effect");
  has(r.out, "low: tests: skip (scope: covered by up, low:tests)");

  // the cover does not hold with `up` out of the run: no warning, the override works
  r = await verify(root, ["--profile", "shop"]);
  lacks(r.out, "warning: shop overrides");
  has(r.out, "low: tests: pass (cmd run-tests --x)");
});
