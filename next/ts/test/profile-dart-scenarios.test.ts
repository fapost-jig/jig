// The dart module (core/verify/profiles/dart.ts) and dart's detection, scenario by scenario: the toolchain it needs, `flutter` in a
// Flutter project and `dart format` always, how analyze and format narrow to the changed .dart files and test to the test file named
// after a source, the project's map decisions, what forces the full set (pubspec, analysis options), the front end under web/ that
// maps to no test, `verify.full_run: ci`, the plan, the check table and a covered check. The tools are answered by the fake of
// profile-fake-tools.ts, through the module's own environment prefix (no stub on a PATH), and the check table is the one of the stock
// profiles/dart/profile.yaml as `jig verify` hands it down.
// Moved from tests/profile-dart.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20261125-verify-ends-the-processes-it-started.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { dart } from "../src/core/verify/profiles/dart.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

function profiles(t: T, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

/** The table `jig verify` hands the dart profile: the merged rows of the stock profile.yaml. */
const stockTable = (t: T): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", "dart"), []);

const PLAIN = "name: my_pkg\nenvironment:\n  sdk: '>=3.0.0 <4.0.0'\n";
const FLUTTER = "name: my_flutter_app\nenvironment:\n  sdk: '>=3.0.0 <4.0.0'\ndependencies:\n  flutter:\n    sdk: flutter\n";
const FORMAT = "format --output=none --set-exit-if-changed";
const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;

/** A dart project (or a Flutter one) over `table`, its tools on the PATH of the run. */
function dartFx(t: T, table: MergedRow[]) {
  return (opts: { flutter?: boolean; tools?: ("dart" | "flutter")[]; rc?: Record<string, number> } = {}): FakeProject => {
    const p = new FakeProject(t, dart, "dart", table);
    p.file("pubspec.yaml", opts.flutter === true ? FLUTTER : PLAIN);
    for (const tool of opts.tools ?? (opts.flutter === true ? ["flutter", "dart"] : ["dart"])) p.tool(tool, { version: `${tool} stub-version`, ...(opts.rc !== undefined ? { rcBy: opts.rc } : {}) });
    return p;
  };
}

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a pubspec.yaml makes the project a dart project, and no other stack", (t) => {
  const detected = profiles(t, { "pubspec.yaml": "" }).detect(path.join(repoRoot, "profiles"));
  assert.ok(detected.includes("generic"));
  assert.ok(detected.includes("dart"));
  assert.ok(!detected.includes("ruby"));
  assert.ok(!detected.includes("go"));
});

// --- the toolchain --------------------------------------------------------------------------------------------------

test("without a toolchain every check skips with the same reason and the run ends 2; a Flutter project without dart skips only the format", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const none = fx({ tools: [] });
  const r = await none.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "dart: static (dart analyze): skip (dart not found on PATH)\ndart: style (dart format): skip (dart not found on PATH)\ndart: tests (dart test): skip (dart not found on PATH)\n");
  const flutterOnly = fx({ flutter: true, tools: ["flutter"] });
  const f = await flutterOnly.run();
  assert.equal(f.code, 0, f.output);
  assert.equal(
    f.output,
    "dart: static (flutter analyze): pass (flutter stub-version)\ndart: style (dart format): skip (dart not found on PATH)\ndart: tests (flutter test): pass (flutter stub-version)\n",
  );
  assert.deepEqual(flutterOnly.calls(), ["flutter analyze", "flutter test"]);
});

// --- analyze, format, test: pass, fail, version in the verdict -------------------------------------------------------

test("analyze, format and test each pass or fail with the tool's version in the verdict, and run their stock command line", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const ok = fx();
  const r = await ok.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "dart: static (dart analyze): pass (dart stub-version)\ndart: style (dart format): pass (dart stub-version)\ndart: tests (dart test): pass (dart stub-version)\n");
  assert.deepEqual(ok.calls(), ["dart analyze", `dart ${FORMAT} .`, "dart test"]);
  const failing = await Promise.all(
    ["analyze", "format", "test"].map(async (sub) => {
      const p = fx({ rc: { [sub]: 1 } });
      return { sub, r: await p.run() };
    }),
  );
  const label: Record<string, string> = { analyze: "static (dart analyze)", format: "style (dart format)", test: "tests (dart test)" };
  for (const { sub, r: f } of failing) {
    assert.equal(f.code, 1, f.output);
    assert.ok(f.output.includes(`dart: ${label[sub]}: fail (dart stub-version)\n`), f.output);
  }
});

// --- narrowing analyze and format -----------------------------------------------------------------------------------

test("analyze and format take the changed .dart files only; a scope with no .dart file skips them and maps no test", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const some = fx().file("lib/math.dart").file("README.md", "# fixture\n");
  const none = fx().file("README.md", "# fixture\n");
  const [a, b] = await Promise.all([some.run({ scope: changed(["lib/math.dart", "README.md"]) }), none.run({ scope: changed(["README.md"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.match(a.output, /dart: static \(dart analyze\): pass \(dart stub-version, scope: 1 files\)\n/);
  assert.match(a.output, /dart: style \(dart format\): pass \(dart stub-version, scope: 1 files\)\n/);
  assert.deepEqual(some.calls().slice(0, 2), ["dart analyze lib/math.dart", `dart ${FORMAT} lib/math.dart`]);
  assert.equal(b.code, 2, b.output);
  assert.equal(
    b.output,
    "dart: static (dart analyze): skip (scope: no changed .dart files)\ndart: style (dart format): skip (scope: no changed .dart files)\ndart: tests (dart test): skip (scope: no changed file maps to a test)\n",
  );
  assert.deepEqual(none.calls(), []);
});

test("a changed pubspec.yaml runs every check on the whole project; a pubspec beside a .dart file does too, for test and for the file list that precedes it", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const pubspec = fx();
  const beside = fx().file("lib/a.dart");
  const [a, b] = await Promise.all([pubspec.run({ scope: changed(["pubspec.yaml"]) }), beside.run({ scope: changed(["lib/a.dart", "pubspec.yaml"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.match(a.output, /dart: static \(dart analyze\): pass \(dart stub-version, scope: pubspec or analysis options changed, whole project\)\n/);
  assert.match(a.output, /dart: style \(dart format\): pass \(dart stub-version, scope: pubspec or analysis options changed, whole project\)\n/);
  assert.match(a.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: pubspec\.yaml can affect any test, ran full set\)\n/);
  assert.deepEqual(pubspec.calls(), ["dart analyze", `dart ${FORMAT} .`, "dart test"]);
  // The file list of the first checks leaves the scope decision of the later one as it was: tests still say why the full set runs.
  assert.match(b.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: pubspec\.yaml can affect any test, ran full set\)\n/);
});

// --- narrowing test -------------------------------------------------------------------------------------------------

test("test maps lib/<x>.dart to test/<x>_test.dart, a changed test file to itself, and a missing test file to the full run", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const lib = fx().file("lib/math.dart").file("test/math_test.dart");
  const self = fx().file("test/math_test.dart");
  const missing = fx().file("lib/nomatch.dart");
  const [a, b, c] = await Promise.all([lib.run({ scope: changed(["lib/math.dart"]) }), self.run({ scope: changed(["test/math_test.dart"]) }), missing.run({ scope: changed(["lib/nomatch.dart"]) })]);
  assert.match(a.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: 1 test files\)\n/);
  assert.deepEqual(lib.callsOf("dart").filter((c) => c.startsWith("dart test")), ["dart test test/math_test.dart"]);
  assert.equal(b.code, 0, b.output);
  assert.deepEqual(self.calls().filter((c) => c.startsWith("dart test")), ["dart test test/math_test.dart"]);
  assert.match(c.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: filter 'test\/nomatch_test\.dart' selects no tests, ran full set\)\n/);
  assert.deepEqual(missing.calls().filter((x) => x.startsWith("dart test")), ["dart test"]);
});

test("a map decision replaces the builtin mapping: its test files are run, two on one line are two arguments, `-` selects nothing", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const custom = fx().file("lib/math.dart").file("test/custom_test.dart");
  const two = fx().file("lib/math.dart").file("test/math_a_test.dart").file("test/math_b_test.dart");
  const dash = fx().file("lib/math.dart");
  const map = (line: string) => ({ changed: [line], all: [] });
  const [a, b, c] = await Promise.all([
    custom.run({ scope: changed(["lib/math.dart"]), mapped: map("lib/math.dart\ttest/custom_test.dart") }),
    two.run({ scope: changed(["lib/math.dart"]), mapped: map("lib/math.dart\ttest/math_a_test.dart test/math_b_test.dart") }),
    dash.run({ scope: changed(["lib/math.dart"]), mapped: map("lib/math.dart\t-") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(custom.calls().filter((x) => x.startsWith("dart test")), ["dart test test/custom_test.dart"]);
  assert.equal(b.code, 0, b.output);
  // Analyze narrowed to the one file before test chose two filters: its own file-list handling must not corrupt the later decision.
  assert.match(b.output, /dart: static \(dart analyze\): pass \(dart stub-version, scope: 1 files\)\n/);
  assert.match(b.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: 2 test files\)\n/);
  assert.deepEqual(two.calls().filter((x) => x.startsWith("dart test")), ["dart test test/math_a_test.dart test/math_b_test.dart"]);
  assert.equal(c.code, 0, c.output);
  assert.match(c.output, /dart: tests \(dart test\): skip \(scope: no changed file maps to a test\)\n/);
  assert.deepEqual(dash.calls().filter((x) => x.startsWith("dart test")), []);
});

// --- the front end under web/ ---------------------------------------------------------------------------------------

test("a change under web/ runs no test and skips every check; beside a .dart file only that file's test runs; the plan says so", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const html = fx({ flutter: true }).file("web/index.html");
  const css = fx({ flutter: true }).file("web/style.css");
  const beside = fx({ flutter: true }).file("lib/math.dart").file("test/math_test.dart").file("web/index.html");
  const plan = fx({ flutter: true }).file("web/index.html");
  const pubspecPlan = fx({ flutter: true });
  const [a, b, c, d, e] = await Promise.all([
    html.run({ scope: changed(["web/index.html"]) }),
    css.run({ scope: changed(["web/style.css"]) }),
    beside.run({ scope: changed(["web/index.html", "lib/math.dart"]) }),
    plan.explain({ scope: changed(["web/index.html"]) }),
    pubspecPlan.explain({ scope: changed(["pubspec.yaml"]) }),
  ]);
  assert.equal(a.code, 2, a.output);
  assert.match(a.output, /dart: tests \(flutter test\): skip \(scope: no changed file maps to a test\)\n/);
  assert.deepEqual(html.calls(), []);
  assert.equal(b.code, 2, b.output);
  assert.equal(
    b.output,
    "dart: static (flutter analyze): skip (scope: no changed .dart files)\ndart: style (dart format): skip (scope: no changed .dart files)\ndart: tests (flutter test): skip (scope: no changed file maps to a test)\n",
  );
  assert.equal(c.code, 0, c.output);
  assert.match(c.output, /dart: tests \(flutter test\): pass \(flutter stub-version, scope: 1 test files\)\n/);
  assert.deepEqual(beside.calls().filter((x) => x.startsWith("flutter test")), ["flutter test test/math_test.dart"]);
  assert.equal(d.code, 0, d.output);
  assert.match(d.output, /^PLAN dart: tests \(flutter test\): skip \(no changed file maps to this check\)$/m);
  assert.deepEqual(plan.calls(), []);
  // The path that does force the full set is named in the plan.
  assert.equal(e.code, 0, e.output);
  assert.match(e.output, /^PLAN dart: tests \(flutter test\): full \(pubspec\.yaml can affect any test\)$/m);
  assert.deepEqual(pubspecPlan.calls(), []);
});

// --- verify.full_run: ci --------------------------------------------------------------------------------------------

test("under full_run ci a pubspec change leaves every full run to CI; the test file named beside it still runs", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const only = fx();
  const beside = fx().file("lib/math.dart").file("test/math_test.dart");
  const [a, b] = await Promise.all([only.run({ scope: changed(["pubspec.yaml"], "ci") }), beside.run({ scope: changed(["pubspec.yaml", "lib/math.dart"], "ci") })]);
  assert.match(a.output, /dart: tests \(dart test\): skip \(scope: pubspec\.yaml can affect any test, full set left to CI\)\n/);
  assert.match(a.output, /dart: static \(dart analyze\): skip \(scope: pubspec or analysis options changed, full set left to CI\)\n/);
  assert.match(a.output, /dart: style \(dart format\): skip \(scope: pubspec or analysis options changed, full set left to CI\)\n/);
  assert.deepEqual(only.calls(), []);
  assert.equal(b.code, 0, b.output);
  assert.match(b.output, /dart: tests \(dart test\): pass \(dart stub-version, scope: 1 test files, full set left to CI\)\n/);
  assert.deepEqual(beside.calls().filter((x) => x.startsWith("dart test")), ["dart test test/math_test.dart"]);
});

// --- the check table ------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, a narrowed run, one widened by a pubspec, and a Flutter project's runner", async (t) => {
  const fx = dartFx(t, stockTable(t));
  const source = () => fx().file("lib/math.dart").file("test/math_test.dart");
  const full = source();
  const narrowed = source();
  const widened = source();
  const flutter = fx({ flutter: true }).file("lib/math.dart").file("test/math_test.dart");
  const [a, b, c, d] = await Promise.all([
    full.run(),
    narrowed.run({ scope: changed(["lib/math.dart"]) }),
    widened.run({ scope: changed(["lib/math.dart", "pubspec.yaml"]) }),
    flutter.run({ scope: changed(["lib/math.dart"]) }),
  ]);
  for (const r of [a, b, c, d]) assert.equal(r.code, 0, r.output);
  assert.deepEqual(full.calls(), ["dart analyze", `dart ${FORMAT} .`, "dart test"]);
  assert.deepEqual(narrowed.calls(), ["dart analyze lib/math.dart", `dart ${FORMAT} lib/math.dart`, "dart test test/math_test.dart"]);
  assert.deepEqual(widened.calls(), ["dart analyze", `dart ${FORMAT} .`, "dart test"], "a changed pubspec falls back to the full set");
  assert.deepEqual(flutter.calls(), ["flutter analyze lib/math.dart", `dart ${FORMAT} lib/math.dart`, "flutter test test/math_test.dart"]);
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "tests" && r.field === "narrowed" ? { ...r, value: "test --concurrency=1 {selection}" } : r));
  const p = dartFx(t, table)().file("lib/math.dart").file("test/math_test.dart");
  const r = await p.run({ scope: changed(["lib/math.dart"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.calls().filter((x) => x.startsWith("dart test")), ["dart test --concurrency=1 test/math_test.dart"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a tool; the plan skips them with the same words", async (t) => {
  const p = dartFx(t, [])();
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`dart: static (dart analyze): fail (${GAP("static")})`));
  assert.ok(r.output.includes(`dart: style (dart format): fail (${GAP("style")})`));
  assert.ok(r.output.includes(`dart: tests (dart test): fail (${GAP("tests")})`));
  assert.deepEqual(p.calls(), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN dart: static (dart analyze): skip (${GAP("static")})`));
  assert.ok(plan.output.includes(`PLAN dart: style (dart format): skip (${GAP("style")})`));
  assert.ok(plan.output.includes(`PLAN dart: tests (dart test): skip (${GAP("tests")})`));
});

test("every role can be covered by another profile: the check says so and starts no tool, in a run and in a plan", async (t) => {
  const p = dartFx(t, stockTable(t))();
  const covered = "static=other style=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "dart: static (dart analyze): skip (scope: covered by other, dart:static)\ndart: style (dart format): skip (scope: covered by other, dart:style)\ndart: tests (dart test): skip (scope: covered by other, dart:tests)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN dart: static (dart analyze): skip (scope: covered by other, dart:static)\nPLAN dart: style (dart format): skip (scope: covered by other, dart:style)\nPLAN dart: tests (dart test): skip (scope: covered by other, dart:tests)\n");
  assert.deepEqual(p.calls(), []);
});
