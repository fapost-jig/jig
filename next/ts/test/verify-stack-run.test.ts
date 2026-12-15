// `jig verify` over project profiles that cover each other's checks, declare a check table, and stack on one another (`extends`):
// what a run, `--explain`, `--list` and `--profile` say and refuse, with the profiles' own verify.sh run through bash in an
// installed project. Moved from tests/verify.t.sh (task bash-tests-to-ts-6), the tests of covers, of the check table and of
// profile stacks. Rests on adr-20261117-a-profile-declares-its-checks-in-a-table and
// adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack. The model functions under it (stack, table lint, overrides)
// are held by verify-profiles-model.test.ts; this file holds what the command does with them.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpDir } from "./helpers.ts";
import { commitAll, skipOnWindows, write } from "./verify-gate-helpers.ts";
import { countLines, coverProfile, exists, genericProject, setProfiles, stackBase, stackLayer, tableProfile, verifyAll as verify } from "./verify-project-profiles.ts";

const has = (out: string, text: string): void => assert.ok(out.includes(text), `missing ${JSON.stringify(text)} in:\n${out}`);
const lacks = (out: string, text: string): void => assert.ok(!out.includes(text), `unexpected ${JSON.stringify(text)} in:\n${out}`);

// --- covers ---------------------------------------------------------------------------------------------------------------------

test("a covered map is kept by a profile that cannot read it; no map is handed to a profile that never reads one", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  coverProfile(root, "upper", "covers: [lower:tests]", "scope: [changed]");
  coverProfile(root, "lower", "checks: [tests]", "scope: [changed, map]");
  setProfiles(root, "upper", "lower");
  write(root, ".ai/verify/lower.map", "src/** ALL\n");
  commitAll(root, "base");
  write(root, "src/a.txt", "x\n");
  let r = await verify(root, ["--changed"]);
  // upper narrows without maps: lower.map's decisions would be dropped, so lower keeps its tests.
  has(r.out, "but reads no map, so .ai/verify/lower.map keeps 'lower' running it");
  has(r.out, "lower: covered=<unset>");
  r = await verify(root, []);
  has(r.out, "lower: covered=tests=upper");

  // upper reads maps, lower does not: upper is handed no mapped file, and lower's tests are covered.
  coverProfile(root, "upper", "covers: [lower:tests]", "scope: [changed, map]");
  write(root, ".ai/profiles/upper/verify.sh", '#!/usr/bin/env bash\necho "upper: mapped=${JIG_VERIFY_MAPPED-<unset>}"\nexit 0\n', 0o755);
  coverProfile(root, "lower", "checks: [tests]", "scope: [changed]");
  commitAll(root, "readers swapped");
  write(root, "src/b.txt", "y\n");
  r = await verify(root, ["--changed"]);
  has(r.out, "upper: mapped=<unset>");
  has(r.out, "lower: covered=tests=upper");
});

test("a circle of covers runs every check, and the cover goes to the first covering profile only", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  coverProfile(root, "left", "covers: [right:tests]", "checks: [tests]");
  coverProfile(root, "right", "covers: [left:tests]", "checks: [tests]");
  setProfiles(root, "left", "right");
  let r = await verify(root, []);
  // Each would hand its tests to the other and none would run them.
  has(r.out, "in a circle of covers that runs it nowhere; ignored, so it still runs");
  has(r.out, "left: covered=<unset>");
  has(r.out, "right: covered=<unset>");

  // A cover reaches only the covered profile, once, whatever the caller's environment says.
  coverProfile(root, "upper", "covers: [lower:tests, lower:tests]");
  coverProfile(root, "second", "covers: [lower:tests]");
  coverProfile(root, "lower", "checks: [tests]");
  coverProfile(root, "bystander");
  setProfiles(root, "upper", "second", "lower", "bystander");
  r = await verify(root, [], { env: { JIG_VERIFY_COVERED: "tests=leaked" } });
  has(r.out, "lower: covered=tests=upper");
  has(r.out, "bystander: covered=<unset>");
  has(r.out, "upper: covered=<unset>");
  lacks(r.out, "leaked");

  // A cover the covered profile cannot honour is warned of, and it still runs.
  coverProfile(root, "upper", "covers: [lower:tests, lower, lower:Bad]");
  coverProfile(root, "lower");
  setProfiles(root, "upper", "lower");
  r = await verify(root, []);
  has(r.out, "profile 'upper' covers 'lower:tests', but 'lower' names no check 'tests' (checks:), so it still runs");
  has(r.out, "profile 'upper' covers 'lower', which is not <profile>:<check>; ignored");
  has(r.out, "profile 'upper' covers 'lower:Bad', which is not <profile>:<check>; ignored");
  has(r.out, "lower: covered=<unset>");
});

// --- the check table ---------------------------------------------------------------------------------------------------------------

/** A project with generic and `tbl`, whose profile.yaml declares one `tests` row, and the `--full` line of it. */
async function tableProject(t: { after(fn: () => void): void }): Promise<string> {
  const root = await genericProject(t);
  tableProfile(root, "tbl", "scope: [explain]", "checks: [tests]", "checks.tests.command: echo", "checks.tests.full: --full  # all of it");
  setProfiles(root, "tbl");
  return root;
}

test("the check table is handed to the profile that declares one, and removed when the run is done", skipOnWindows, async (t) => {
  const root = await tableProject(t);
  const tmp = path.join(tmpDir(t), "tmp");
  fs.mkdirSync(tmp);
  const r = await verify(root, [], { env: { TMPDIR: tmp } });
  assert.equal(r.code, 0, r.out);
  has(r.out, "checks-file=set");
  has(r.out, "--full");
  lacks(r.out, "base");
  has(r.out, "tbl: echoer: pass");
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("a profile with only a checks list gets no table, and never sees the caller's checks file", skipOnWindows, async (t) => {
  const root = await tableProject(t);
  write(root, ".ai/profiles/tbl/profile.yaml", "name: tbl\nchecks: [tests]\nscope: [explain]\n");
  // `checks: [tests]` alone, as released before the table, is no table: the verify.sh that asks for one fails loudly.
  let r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "checks-file=<unset>");
  has(r.out, "tbl: echoer: fail (profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml)");
  write(root, "leaked.rows", "tests\tfull\t--leaked\n");
  r = await verify(root, [], { env: { JIG_VERIFY_CHECKS: path.join(root, "leaked.rows") } });
  has(r.out, "checks-file=<unset>");
  lacks(r.out, "leaked");
});

test("a bad check table fails the profile in a run and is an error in a preview; a role typo fails even with no rows", skipOnWindows, async (t) => {
  const root = await tableProject(t);
  const yaml = fs.readFileSync(path.join(root, ".ai", "profiles", "tbl", "profile.yaml"), "utf8");
  write(root, ".ai/profiles/tbl/profile.yaml", `${yaml}checks.tests.ful: --x\n`);
  let r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "RESULT tbl: fail (profile.yaml:7: unknown field 'ful' (command, full, narrowed))");
  lacks(r.out, "tbl: echoer");

  write(root, ".ai/profiles/tbl/profile.yaml", "name: tbl\nchecks: [tests]\nscope: [explain]\nchecks.Tests.full: x\n");
  r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "RESULT tbl: fail (profile.yaml:4: role 'Tests' must be");

  write(root, ".ai/profiles/tbl/profile.yaml", `${yaml}checks.tests.narrowed: run\n`);
  r = await verify(root, ["--explain"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "PLAN tbl: error (profile.yaml:7: narrowed needs exactly one {selection}, found none)");
});

// --- profile stacks (extends) -----------------------------------------------------------------------------------------------------------

test("a listed layer runs its base and is skipped quietly; a base named alone runs alone", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  stackBase(root, "base");
  stackLayer(root, "top", "base");
  setProfiles(root, "top");
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: top is a layer over base; its checks run in its bases");
  has(r.out, "RESULT base: pass");
  assert.ok(exists(root, "base.ran"));
  lacks(r.out, "no verify.sh");
  lacks(r.out, "RESULT top");
  // generic and base: the layer is not counted.
  has(r.out, "verify: 2 profiles, ");

  fs.rmSync(path.join(root, "base.ran"));
  r = await verify(root, ["--profile", "base"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT base: pass");
  lacks(r.out, "layer over");
});

test("--profile expands a layer to its stack; --explain names a pure layer, runs nothing, and does not call it unknown", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  stackBase(root, "base");
  stackLayer(root, "top", "base");
  let r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: top is a layer over base; its checks run in its bases");
  has(r.out, "RESULT base: pass");
  lacks(r.out, "RESULT generic");
  fs.rmSync(path.join(root, "base.ran"));

  r = await verify(root, ["--explain", "--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: top is a layer over base; its checks run in its bases");
  has(r.out, "PLAN base: tests: full (fixture)");
  lacks(r.out, "PLAN top");
  has(r.out, "1 profiles explained, 0 unknown, 0 error");
  assert.ok(!exists(root, "base.ran"));
});

test("a profile with neither extends nor verify.sh is still a broken install; a layer with its own verify.sh runs with its base", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  write(root, ".ai/profiles/hollow/profile.yaml", "name: hollow\n");
  let r = await verify(root, ["--profile", "hollow"]);
  has(r.out, "SKIP hollow: no verify.sh");

  stackBase(root, "base");
  stackBase(root, "top");
  write(root, ".ai/profiles/top/profile.yaml", "name: top\nextends: base\nscope: [explain]\n");
  r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT top: pass");
  has(r.out, "RESULT base: pass");
  lacks(r.out, "layer over");
  has(r.out, "verify: 2 profiles, 2 pass");
});

test("a missing base refuses the run and the preview before anything runs; a cycle and a list in extends are refused", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  stackBase(root, "other");
  stackLayer(root, "top", "ghost");
  setProfiles(root, "other", "top");
  let r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL top: extends 'ghost', which is not installed (run jig upgrade)");
  assert.ok(!exists(root, "other.ran"));
  lacks(r.out, "RESULT");
  r = await verify(root, ["--explain"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "PLAN top: error (extends 'ghost', which is not installed (run jig upgrade))");
  lacks(r.out, "PLAN other");

  fs.rmSync(path.join(root, ".ai", "profiles", "top"), { recursive: true });
  stackLayer(root, "a", "b");
  stackLayer(root, "b", "a");
  r = await verify(root, ["--profile", "a"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL a: extends cycle: a -> b -> a");

  fs.rmSync(path.join(root, ".ai", "profiles", "a"), { recursive: true });
  fs.rmSync(path.join(root, ".ai", "profiles", "b"), { recursive: true });
  stackLayer(root, "c", "[x, y]");
  r = await verify(root, ["--profile", "c"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL c: extends names one profile, not a list");
});

test("a project profile under a stock name is refused and not run", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  // A project's own `php`: no file of it is the shipped one, and it is not tracked.
  stackBase(root, "php");
  setProfiles(root, "php");
  const r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  has(r.out, "FAIL php: profile '.ai/profiles/php' is the project's own, but 'php' is a stock profile");
  assert.ok(!exists(root, "php.ran"));
});

test("--list shows layers and bases; table rows on a base and a layer over it are accepted", skipOnWindows, async (t) => {
  const root = await genericProject(t);
  stackBase(root, "base");
  stackLayer(root, "top", "base");
  setProfiles(root, "top");
  let r = await verify(root, ["--list"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "generic: installed");
  has(r.out, "top: installed (layer over base)");
  has(r.out, "base: installed (base of top)");

  // A base's rows in the check table's own format: a role its checks list names, a known field.
  fs.appendFileSync(path.join(root, ".ai", "profiles", "base", "profile.yaml"), "checks: [tests]\nchecks.tests.full: --fast\n");
  r = await verify(root, ["--profile", "top"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT base: pass");
  assert.equal(countLines(r.out, "RESULT base: pass"), 1);
});
