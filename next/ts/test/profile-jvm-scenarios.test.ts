// The jvm module (core/verify/profiles/jvm.ts) and jvm's detection, scenario by scenario: what makes a project a jvm project, the
// skips without a build file or a toolchain, Gradle's and Maven's verdicts with their version, the project's wrapper before the
// tool on the PATH, narrowing to subprojects and modules (built-in rules and a project map's filters), the full set under
// `verify.full_run: ci`, the check table and a covered check.
// The tools are answered by the fake of profile-fake-tools.ts, through the module's own environment prefix (no stub on a PATH).
// The wrappers `./gradlew` and `./mvnw` are project files the module starts through `sh`; the fake of this file answers `sh ./gradlew`
// as a tool named `gradlew` (a file by that name is all the project needs to hold), so nothing here is a shell script.
// Moved from tests/profile-jvm.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass.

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
import { jvm } from "../src/core/verify/profiles/jvm.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const skipOnWindows = { skip: process.platform === "win32" ? "the no-toolchain PATH is built from a symlink to git" : false };

/** The table `jig verify` hands the jvm profile: the merged rows of the stock profile.yaml. */
function stockTable(t: T): MergedRow[] {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {}).merged(path.join(repoRoot, "profiles", "jvm"), []);
}

// The fake answers `sh ./gradlew ...` and `sh ./mvnw ...` as the tools `gradlew` and `mvnw`; the fake of the helper takes any `sh` for a `command -v`.
const REWRITE = 'let argv = process.argv.slice(2);\nif (argv[0] === "sh" && /^\\.\\/(gradlew|mvnw)$/.test(argv[1])) argv = argv.slice(1);';

class JvmProject extends FakeProject {
  constructor(t: T, table: MergedRow[]) {
    super(t, jvm, "jvm", table);
    const script = this["script"];
    fs.writeFileSync(script, fs.readFileSync(script, "utf8").replace("const argv = process.argv.slice(2);", REWRITE));
  }
}

const GRADLE_VERSION = "\nGradle 8.5"; // the real CLI's banner starts with a blank line
const MVN_VERSION = "Apache Maven 3.9.6";

/** A Gradle build of two subprojects, `app` and `lib`; `gradle` on the PATH unless told otherwise. */
function gradle(t: T, table: MergedRow[], rc = 0): JvmProject {
  const p = new JvmProject(t, table);
  p.file("settings.gradle.kts", 'rootProject.name = "demo"\ninclude(":app", ":lib")\n').file("build.gradle.kts").file("app/build.gradle.kts").file("app/Foo.kt").file("lib/build.gradle.kts").file("lib/Bar.kt");
  return p.tool("gradle", { version: GRADLE_VERSION, rc });
}

/** A Maven reactor of two modules, `module-a` and `module-b`; `mvn` on the PATH unless told otherwise. */
function maven(t: T, table: MergedRow[], rc = 0): JvmProject {
  const p = new JvmProject(t, table);
  p.file("pom.xml").file("module-a/pom.xml").file("module-a/A.java").file("module-b/pom.xml").file("module-b/B.java");
  return p.tool("mvn", { version: MVN_VERSION, rc });
}

const mapped = (...lines: string[]) => ({ changed: lines, all: [] });
const GAP = "profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml";

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a build.gradle, build.gradle.kts, settings.gradle or pom.xml at the root makes the project a jvm project", (t) => {
  for (const file of ["build.gradle", "build.gradle.kts", "settings.gradle", "pom.xml"]) {
    const root = tmpDir(t);
    fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
    fs.writeFileSync(path.join(root, file), "");
    const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
    assert.ok(new Profiles(ctx, () => {}).detect(path.join(repoRoot, "profiles")).includes("jvm"), file);
  }
});

// --- skips ------------------------------------------------------------------------------------------------------------

test("with no toolchain the check of each build system skips by name and the run ends 2; with neither build file both skip", async (t) => {
  const table = stockTable(t);
  const g = gradle(t, table);
  g.onPath = [];
  const rg = await g.run();
  assert.equal(rg.code, 2, rg.output);
  assert.equal(rg.output, "jvm: tests (gradle check): skip (gradlew not found and gradle not found on PATH)\n");
  const m = maven(t, table);
  m.onPath = [];
  const rm = await m.run();
  assert.equal(rm.code, 2, rm.output);
  assert.equal(rm.output, "jvm: tests (mvn test): skip (mvnw not found and mvn not found on PATH)\n");
  const none = await new JvmProject(t, table).run();
  assert.equal(none.code, 2, none.output);
  assert.equal(none.output, "jvm: tests (gradle check): skip (no build.gradle(.kts) or settings.gradle(.kts) at the repository root)\njvm: tests (mvn test): skip (no pom.xml at the repository root)\n");
});

/** A repository with one commit and `jig init --profiles jvm` from this checkout, and a PATH that holds `git` alone. */
test("jig verify --profile jvm: a run that checked nothing ends 3, with a Gradle build, a Maven reactor and no build file alike", skipOnWindows, async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const env = cleanEnv({ HOME: root });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  // No development tool is reachable, wherever the machine keeps them.
  const bin = `${root}-bin`;
  fs.mkdirSync(bin);
  fs.symlinkSync(proc("sh", ["-c", "command -v git"]).stdout.trim(), path.join(bin, "git"));
  const jig = async (argv: string[]): Promise<{ code: number; out: string }> => {
    let out = "";
    const code = await jigRun({ argv, env: { ...env, PATH: bin, PWD: root }, cwd: root, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (s) => (out += s), err: (s) => (out += s) } });
    return { code, out };
  };
  const init = await jig(["init", "--from", repoRoot, "--unreleased", "--profiles", "jvm"]);
  assert.equal(init.code, 0, init.out);
  const dead = "verify: nothing was checked, so this is not a pass";
  const bare = await jig(["verify", "--profile", "jvm"]);
  assert.equal(bare.code, 3, bare.out);
  assert.ok(bare.out.includes("jvm: tests (gradle check): skip (no build.gradle(.kts) or settings.gradle(.kts) at the repository root)"), bare.out);
  assert.ok(bare.out.includes("jvm: tests (mvn test): skip (no pom.xml at the repository root)"), bare.out);
  assert.ok(bare.out.includes(dead), bare.out);
  fs.writeFileSync(path.join(root, "build.gradle.kts"), "");
  const g = await jig(["verify", "--profile", "jvm"]);
  assert.equal(g.code, 3, g.out);
  assert.ok(g.out.includes("jvm: tests (gradle check): skip (gradlew not found and gradle not found on PATH)"), g.out);
  assert.ok(g.out.includes(dead), g.out);
  fs.rmSync(path.join(root, "build.gradle.kts"));
  fs.writeFileSync(path.join(root, "pom.xml"), "");
  const m = await jig(["verify", "--profile", "jvm"]);
  assert.equal(m.code, 3, m.out);
  assert.ok(m.out.includes("jvm: tests (mvn test): skip (mvnw not found and mvn not found on PATH)"), m.out);
  assert.ok(m.out.includes(dead), m.out);
});

// --- a full run: verdicts, version, the wrapper before the tool on the PATH ------------------------------------------------

test("Gradle: a full run passes with the version of the banner's `Gradle` line, a failing check fails the run with exit 1", async (t) => {
  const table = stockTable(t);
  const pass = gradle(t, table);
  const r = await pass.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (gradle check): pass (8.5)\n");
  assert.deepEqual(pass.calls(), ["gradle check"]);
  const fail = gradle(t, table, 1);
  const f = await fail.run();
  assert.equal(f.code, 1, f.output);
  assert.equal(f.output, "jvm: tests (gradle check): fail (8.5)\n");
});

test("Maven: a full run passes with the first line of the version, a failing test fails the run with exit 1", async (t) => {
  const table = stockTable(t);
  const pass = maven(t, table);
  const r = await pass.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6)\n");
  assert.deepEqual(pass.calls(), ["mvn test"]);
  const fail = maven(t, table, 1);
  const f = await fail.run();
  assert.equal(f.code, 1, f.output);
  assert.equal(f.output, "jvm: tests (mvn test): fail (Apache Maven 3.9.6)\n");
});

test("the project's gradlew and mvnw run before the tool on the PATH, through sh", async (t) => {
  const table = stockTable(t);
  const g = gradle(t, table).tool("gradlew", { version: "\nGradle 8.5-wrapper" }, "gradlew");
  const rg = await g.run();
  assert.equal(rg.code, 0, rg.output);
  assert.equal(rg.output, "jvm: tests (gradle check): pass (8.5-wrapper)\n");
  assert.deepEqual(g.calls(), ["gradlew check"], "the wrapper ran, gradle on the PATH did not");
  const m = maven(t, table).tool("mvnw", { version: "Apache Maven 3.9.6 (wrapper)" }, "mvnw");
  const rm = await m.run();
  assert.equal(rm.code, 0, rm.output);
  assert.equal(rm.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6 (wrapper))\n");
  assert.deepEqual(m.calls(), ["mvnw test"], "the wrapper ran, mvn on the PATH did not");
});

// --- Gradle narrowing -------------------------------------------------------------------------------------------------

test("Gradle: a change inside one or two subprojects runs their check tasks and counts them in the note", async (t) => {
  const table = stockTable(t);
  const one = gradle(t, table);
  const two = gradle(t, table);
  const [a, b] = await Promise.all([one.run({ scope: changed(["app/Foo.kt"]) }), two.run({ scope: changed(["app/Foo.kt", "lib/Bar.kt"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, "jvm: tests (gradle check): pass (8.5, scope: 1 subprojects)\n");
  assert.deepEqual(one.calls(), ["gradle :app:check"]);
  assert.equal(b.code, 0, b.output);
  assert.equal(b.output, "jvm: tests (gradle check): pass (8.5, scope: 2 subprojects)\n");
  assert.deepEqual(two.calls(), ["gradle :app:check :lib:check"]);
});

test("Gradle: a root build file, the wrapper's directory or a file outside every subproject runs the full set", async (t) => {
  const table = stockTable(t);
  const files = ["build.gradle.kts", "gradle/wrapper/gradle-wrapper.properties", "notes.txt"];
  const runs = files.map((f) => gradle(t, table).file(f));
  const results = await Promise.all(runs.map((p, i) => p.run({ scope: changed([files[i] as string]) })));
  results.forEach((r, i) => {
    assert.equal(r.code, 0, r.output);
    assert.equal(r.output, "jvm: tests (gradle check): pass (8.5, scope: not narrowable, ran full set)\n", files[i]);
    assert.deepEqual((runs[i] as JvmProject).calls(), ["gradle check"], files[i]);
  });
});

test("Gradle: no changed file that maps to a subproject skips the check, and the run ends 2", async (t) => {
  const p = gradle(t, stockTable(t));
  const r = await p.run({ scope: changed([]) });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "jvm: tests (gradle check): skip (scope: no changed file maps to a subproject)\n");
  assert.deepEqual(p.calls(), []);
});

test("Gradle: a selected subproject that does not exist falls back to the full set and says so", async (t) => {
  const p = gradle(t, stockTable(t));
  const r = await p.run({ scope: changed(["app/Foo.kt"]), mapped: mapped("app/Foo.kt\tgone") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (gradle check): pass (8.5, scope: filter 'gone' selects no tests, ran full set)\n");
  assert.deepEqual(p.calls(), ["gradle check"]);
});

test("Gradle: a project map's filter overrides the built-in rule, `-` means no impact, `?` falls back to the built-in rule", async (t) => {
  const table = stockTable(t);
  const over = gradle(t, table);
  const dash = gradle(t, table).file("docs/change.md");
  const question = gradle(t, table);
  const [a, b, c] = await Promise.all([
    over.run({ scope: changed(["app/Foo.kt"]), mapped: mapped("app/Foo.kt\tlib") }),
    dash.run({ scope: changed(["docs/change.md"]), mapped: mapped("docs/change.md\t-") }),
    question.run({ scope: changed(["app/Foo.kt"]), mapped: mapped("app/Foo.kt\t?") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(over.calls(), ["gradle :lib:check"], "lib only, not app");
  assert.equal(b.code, 2, b.output);
  assert.equal(b.output, "jvm: tests (gradle check): skip (scope: no changed file maps to a subproject)\n");
  assert.deepEqual(dash.calls(), []);
  assert.equal(c.code, 0, c.output);
  assert.deepEqual(question.calls(), ["gradle :app:check"]);
});

// --- Maven narrowing --------------------------------------------------------------------------------------------------

test("Maven: a change inside one or two modules runs -pl <modules> -am test, the modules joined by a comma", async (t) => {
  const table = stockTable(t);
  const one = maven(t, table);
  const two = maven(t, table);
  const [a, b] = await Promise.all([one.run({ scope: changed(["module-a/A.java"]) }), two.run({ scope: changed(["module-a/A.java", "module-b/B.java"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: 1 modules)\n");
  assert.deepEqual(one.calls(), ["mvn -pl module-a -am test"]);
  assert.equal(b.code, 0, b.output);
  assert.equal(b.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: 2 modules)\n");
  assert.deepEqual(two.calls(), ["mvn -pl module-a,module-b -am test"]);
});

test("Maven: the root pom.xml, the .mvn directory or a file outside every module runs the full set", async (t) => {
  const table = stockTable(t);
  const files = ["pom.xml", ".mvn/jvm.config", "notes.txt"];
  const runs = files.map((f) => maven(t, table).file(f));
  const results = await Promise.all(runs.map((p, i) => p.run({ scope: changed([files[i] as string]) })));
  results.forEach((r, i) => {
    assert.equal(r.code, 0, r.output);
    assert.equal(r.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: not narrowable, ran full set)\n", files[i]);
    assert.deepEqual((runs[i] as JvmProject).calls(), ["mvn test"], files[i]);
  });
});

test("Maven: no changed file that maps to a module skips the test, and the run ends 2", async (t) => {
  const p = maven(t, stockTable(t));
  const r = await p.run({ scope: changed([]) });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "jvm: tests (mvn test): skip (scope: no changed file maps to a module)\n");
  assert.deepEqual(p.calls(), []);
});

test("Maven: a selected module that does not exist falls back to the full set and says so", async (t) => {
  const p = maven(t, stockTable(t));
  const r = await p.run({ scope: changed(["module-a/A.java"]), mapped: mapped("module-a/A.java\tmodule-gone") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: filter 'module-gone' selects no tests, ran full set)\n");
  assert.deepEqual(p.calls(), ["mvn test"]);
});

test("Maven: a project map's filter overrides the built-in rule, `-` means no impact, `?` falls back to the built-in rule", async (t) => {
  const table = stockTable(t);
  const over = maven(t, table);
  const dash = maven(t, table).file("docs/change.md");
  const question = maven(t, table);
  const [a, b, c] = await Promise.all([
    over.run({ scope: changed(["module-a/A.java"]), mapped: mapped("module-a/A.java\tmodule-b") }),
    dash.run({ scope: changed(["docs/change.md"]), mapped: mapped("docs/change.md\t-") }),
    question.run({ scope: changed(["module-a/A.java"]), mapped: mapped("module-a/A.java\t?") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(over.calls(), ["mvn -pl module-b -am test"], "module-b only, not module-a");
  assert.equal(b.code, 2, b.output);
  assert.equal(b.output, "jvm: tests (mvn test): skip (scope: no changed file maps to a module)\n");
  assert.deepEqual(dash.calls(), []);
  assert.equal(c.code, 0, c.output);
  assert.deepEqual(question.calls(), ["mvn -pl module-a -am test"]);
});

// --- verify.full_run: ci ----------------------------------------------------------------------------------------------

test("under full_run ci a root build file's or a root pom's full set is left to CI, while a named subproject or module still runs", async (t) => {
  const table = stockTable(t);
  const ci = (...files: string[]) => changed(files, "ci");
  const gRoot = gradle(t, table);
  const gNamed = gradle(t, table);
  const mRoot = maven(t, table);
  const mNamed = maven(t, table);
  const [a, b, c, d] = await Promise.all([
    gRoot.run({ scope: ci("build.gradle.kts") }),
    gNamed.run({ scope: ci("build.gradle.kts", "app/Foo.kt") }),
    mRoot.run({ scope: ci("pom.xml") }),
    mNamed.run({ scope: ci("pom.xml", "module-a/A.java") }),
  ]);
  assert.equal(a.code, 2, a.output);
  assert.equal(a.output, "jvm: tests (gradle check): skip (scope: not narrowable, full set left to CI)\n");
  assert.deepEqual(gRoot.calls(), []);
  assert.equal(b.code, 0, b.output);
  assert.equal(b.output, "jvm: tests (gradle check): pass (8.5, scope: 1 subprojects, full set left to CI)\n");
  assert.deepEqual(gNamed.calls(), ["gradle :app:check"]);
  assert.equal(c.code, 2, c.output);
  assert.equal(c.output, "jvm: tests (mvn test): skip (scope: not narrowable, full set left to CI)\n");
  assert.deepEqual(mRoot.calls(), []);
  assert.equal(d.code, 0, d.output);
  assert.equal(d.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: 1 modules, full set left to CI)\n");
  assert.deepEqual(mNamed.calls(), ["mvn -pl module-a -am test"]);
});

// --- the check table --------------------------------------------------------------------------------------------------

/** Both build systems at once: the Gradle build, and a Maven reactor with the same `app` module. */
function both(t: T, table: MergedRow[]): JvmProject {
  const p = gradle(t, table);
  return p.file("pom.xml").file("app/pom.xml").tool("mvn", { version: MVN_VERSION });
}

test("the check table keeps every command line: a full run, a narrowed run, and a path outside every module widening it", async (t) => {
  const table = stockTable(t);
  const full = both(t, table);
  const narrowed = both(t, table);
  const wide = both(t, table);
  const [f, n, w] = await Promise.all([full.run(), narrowed.run({ scope: changed(["app/Foo.kt"]) }), wide.run({ scope: changed(["app/Foo.kt", "lib/Bar.kt", "pom.xml"]) })]);
  assert.equal(f.code, 0, f.output);
  assert.deepEqual(full.calls().sort(), ["gradle check", "mvn test"]);
  assert.equal(n.code, 0, n.output);
  assert.deepEqual(narrowed.calls().sort(), ["gradle :app:check", "mvn -pl app -am test"]);
  assert.equal(w.code, 0, w.output);
  assert.deepEqual(wide.calls().sort(), ["gradle check", "mvn test"], "a path outside every Gradle subproject runs the full Gradle set, the root pom.xml the full Maven set");
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.field === "narrowed" ? { ...r, value: "--parallel {selection} -x lint" } : r));
  const p = gradle(t, table);
  const r = await p.run({ scope: changed(["app/Foo.kt"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.calls(), ["gradle --parallel :app:check -x lint"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a build; the plan skips them with the same words", async (t) => {
  const p = both(t, []);
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`jvm: tests (gradle check): fail (${GAP})`), r.output);
  assert.ok(r.output.includes(`jvm: tests (mvn test): fail (${GAP})`), r.output);
  assert.deepEqual(p.calls(), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN jvm: tests (gradle check): skip (${GAP})`), plan.output);
  assert.ok(plan.output.includes(`PLAN jvm: tests (mvn test): skip (${GAP})`), plan.output);
});

// --- a covered check --------------------------------------------------------------------------------------------------

test("the role can be covered by another profile: both build systems say so and start no tool, in a run and in a plan", async (t) => {
  const p = both(t, stockTable(t));
  const covered = "tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "jvm: tests (gradle check): skip (scope: covered by other, jvm:tests)\njvm: tests (mvn test): skip (scope: covered by other, jvm:tests)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN jvm: tests (gradle check): skip (scope: covered by other, jvm:tests)\nPLAN jvm: tests (mvn test): skip (scope: covered by other, jvm:tests)\n");
  assert.deepEqual(p.calls(), []);
});

test("with one build system only, the covered line is that build system's and the plan keeps the absent one's own `no root` skip", async (t) => {
  const table = stockTable(t);
  const covered = "tests=other";
  const g = gradle(t, table);
  const rg = await g.run({ covered });
  assert.equal(rg.code, 2, rg.output);
  assert.equal(rg.output, "jvm: tests (gradle check): skip (scope: covered by other, jvm:tests)\n");
  const pg = await g.explain({ covered });
  assert.ok(pg.output.includes("PLAN jvm: tests (gradle check): skip (scope: covered by other, jvm:tests)\n"), pg.output);
  assert.ok(pg.output.includes("PLAN jvm: tests (mvn test): skip (no root pom.xml)\n"), pg.output);
  assert.ok(!pg.output.includes("tests (mvn test): skip (scope: covered"), pg.output);
  assert.deepEqual(g.calls(), []);
  const m = maven(t, table);
  const rm = await m.run({ covered });
  assert.equal(rm.code, 2, rm.output);
  assert.equal(rm.output, "jvm: tests (mvn test): skip (scope: covered by other, jvm:tests)\n");
  const pm = await m.explain({ covered });
  assert.ok(pm.output.includes("PLAN jvm: tests (mvn test): skip (scope: covered by other, jvm:tests)\n"), pm.output);
  assert.ok(pm.output.includes("PLAN jvm: tests (gradle check): skip (no root Gradle build)\n"), pm.output);
  assert.ok(!pm.output.includes("tests (gradle check): skip (scope: covered"), pm.output);
  assert.deepEqual(m.calls(), []);
});
