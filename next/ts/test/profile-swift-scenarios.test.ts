// The swift module (core/verify/profiles/swift.ts) and swift's detection, scenario by scenario: `jig init` detecting the profile by
// its Package.swift, the skip without a toolchain, the verdicts with the version, a scoped run that never narrows, documentation and
// map decisions that skip the checks, `verify.full_run: ci`, the check table and a covered check. The real `jig verify --changed` run
// with a project map is next/ts/test/verify-installed.test.ts.
// The tool is answered by the fake of profile-fake-tools.ts, through the module's own environment prefix (no stub on a PATH).
// Moved from tests/profile-swift.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run as jigRun } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { swift } from "../src/core/verify/profiles/swift.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const VERSION = "Swift version 5.9 (swift-5.9-RELEASE)";

/** The table `jig verify` hands the swift profile: the merged rows of the stock profile.yaml. */
function stockTable(t: T): MergedRow[] {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {}).merged(path.join(repoRoot, "profiles", "swift"), []);
}

/** A Swift package with one source file; `swift` answers on the PATH with the exit codes given. */
function pkg(t: T, table: MergedRow[], rcBy: Record<string, number> = {}): FakeProject {
  const p = new FakeProject(t, swift, "swift", table);
  return p.file("Package.swift", "// swift-tools-version:5.9\n").file("Sources/App/main.swift", 'print("hi")\n').tool("swift", { version: VERSION, rcBy });
}

const NOTE = "scope: not narrowable, ran full set";
const gap = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;

// --- detect (`jig init` names the profiles it found) ----------------------------------------------------------------

test("jig init detects swift by its Package.swift, and names no swift without one", async (t) => {
  const init = async (withPackage: boolean): Promise<{ code: number; out: string }> => {
    const root = path.join(tmpDir(t), "proj");
    fs.mkdirSync(root);
    const env = cleanEnv({ HOME: root });
    proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
    proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
    if (withPackage) fs.writeFileSync(path.join(root, "Package.swift"), "// swift-tools-version:5.9\n");
    let out = "";
    const code = await jigRun({ argv: ["init", "--from", repoRoot, "--unreleased"], env: { ...env, PWD: root }, cwd: root, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (s) => (out += s), err: (s) => (out += s) } });
    return { code, out };
  };
  const [yes, no] = await Promise.all([init(true), init(false)]);
  assert.equal(yes.code, 0, yes.out);
  assert.ok(yes.out.includes("detected profiles:"), yes.out);
  assert.ok(/detected profiles:.*\bswift\b/.test(yes.out), yes.out);
  assert.equal(no.code, 0, no.out);
  assert.ok(!no.out.includes("swift"), no.out);
});

// --- no swift on the PATH ---------------------------------------------------------------------------------------------

test("without swift on the PATH both checks skip by name and the run ends 2", async (t) => {
  const p = pkg(t, stockTable(t));
  p.onPath = [];
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "swift: build (swift build): skip (swift not found on PATH)\nswift: tests (swift test): skip (swift not found on PATH)\n");
  assert.deepEqual(p.calls(), []);
});

// --- an unscoped run --------------------------------------------------------------------------------------------------

test("an unscoped run passes with the version in each verdict and runs build, then test; a failing build does not skip the test", async (t) => {
  const table = stockTable(t);
  const pass = pkg(t, table);
  const r = await pass.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, `swift: build (swift build): pass (${VERSION})\nswift: tests (swift test): pass (${VERSION})\n`);
  assert.deepEqual(pass.calls(), ["swift build", "swift test"]);
  const both = pkg(t, table, { build: 1, test: 1 });
  const f = await both.run();
  assert.equal(f.code, 1, f.output);
  assert.ok(f.output.includes("swift: build (swift build): fail"), f.output);
  assert.ok(f.output.includes("swift: tests (swift test): fail"), f.output);
  const build = pkg(t, table, { build: 1 });
  const b = await build.run();
  assert.equal(b.code, 1, b.output);
  assert.ok(b.output.includes("swift: build (swift build): fail"), b.output);
  assert.ok(b.output.includes("swift: tests (swift test): pass"), b.output);
  assert.deepEqual(build.calls(), ["swift build", "swift test"]);
});

// --- a scoped run never narrows -----------------------------------------------------------------------------------------

test("a scoped run with a code change, the manifest, or documentation beside code runs the full set and says it cannot narrow", async (t) => {
  const table = stockTable(t);
  for (const files of [["Sources/App/main.swift"], ["Package.swift"], ["README.md", "Sources/App/main.swift"]]) {
    const p = pkg(t, table);
    const r = await p.run({ scope: changed(files) });
    assert.equal(r.code, 0, r.output);
    assert.equal(r.output, `swift: build (swift build): pass (${VERSION}, ${NOTE})\nswift: tests (swift test): pass (${VERSION}, ${NOTE})\n`, files.join(" "));
    assert.deepEqual(p.calls(), ["swift build", "swift test"], files.join(" "));
  }
});

test("a scoped run of documentation alone skips both checks and starts neither build nor test", async (t) => {
  const p = pkg(t, stockTable(t));
  const r = await p.run({ scope: changed(["README.md", "docs/guide.md"]) });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "swift: build (swift build): skip (scope: only documentation changed)\nswift: tests (swift test): skip (scope: only documentation changed)\n");
  assert.deepEqual(p.calls(), []);
});

test("a project map's `-` on the only changed file skips both checks; any other decision on a documentation file runs the full set", async (t) => {
  const table = stockTable(t);
  const dash = pkg(t, table);
  const all = pkg(t, table);
  const [a, b] = await Promise.all([
    dash.run({ scope: changed(["Sources/App/main.swift"]), mapped: { changed: ["Sources/App/main.swift\t-"], all: [] } }),
    all.run({ scope: changed(["README.md"]), mapped: { changed: ["README.md\tALL"], all: [] } }),
  ]);
  assert.equal(a.code, 2, a.output);
  assert.equal(a.output, "swift: build (swift build): skip (scope: only documentation changed)\nswift: tests (swift test): skip (scope: only documentation changed)\n");
  assert.deepEqual(dash.calls(), []);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes(NOTE), b.output);
  assert.deepEqual(all.calls(), ["swift build", "swift test"]);
});

test("under full_run ci a code change's full set is left to CI, build and test alike, and nothing runs", async (t) => {
  const p = pkg(t, stockTable(t));
  const r = await p.run({ scope: changed(["Sources/App/main.swift"], "ci") });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "swift: build (swift build): skip (scope: not narrowable, full set left to CI)\nswift: tests (swift test): skip (scope: not narrowable, full set left to CI)\n");
  assert.deepEqual(p.calls(), []);
});

// --- the check table --------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run and a scoped run both run `swift build` and `swift test`", async (t) => {
  const table = stockTable(t);
  const full = pkg(t, table);
  const scoped = pkg(t, table);
  const [a, b] = await Promise.all([full.run(), scoped.run({ scope: changed(["Sources/App/main.swift"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(full.calls(), ["swift build", "swift test"]);
  assert.equal(b.code, 0, b.output);
  assert.deepEqual(scoped.calls(), ["swift build", "swift test"]);
});

test("the table is what runs: a changed row changes the command line", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "tests" && r.field === "full" ? { ...r, value: "test --parallel" } : r));
  const p = pkg(t, table);
  const r = await p.run();
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.calls(), ["swift build", "swift test --parallel"]);
});

test("a table that names no check fails each check it would run, loudly and without starting swift; the plan skips them with the same words", async (t) => {
  const p = pkg(t, []);
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`swift: build (swift build): fail (${gap("build")})`), r.output);
  assert.ok(r.output.includes(`swift: tests (swift test): fail (${gap("tests")})`), r.output);
  assert.deepEqual(p.calls(), [], "no build or test ran");
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN swift: build (swift build): skip (${gap("build")})`), plan.output);
  assert.ok(plan.output.includes(`PLAN swift: tests (swift test): skip (${gap("tests")})`), plan.output);
});

test("every role can be covered by another profile: the check says so and starts no swift, in a run and in a plan", async (t) => {
  const p = pkg(t, stockTable(t));
  const covered = "build=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "swift: build (swift build): skip (scope: covered by other, swift:build)\nswift: tests (swift test): skip (scope: covered by other, swift:tests)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN swift: build (swift build): skip (scope: covered by other, swift:build)\nPLAN swift: tests (swift test): skip (scope: covered by other, swift:tests)\n");
  assert.deepEqual(p.calls(), []);
});
