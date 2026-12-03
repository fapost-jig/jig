// The dart module (core/verify/profiles/dart.ts) against stub `dart` and `flutter` programs on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dart } from "../src/core/verify/profiles/dart.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "static", field: "full", value: "analyze" },
  { role: "static", field: "narrowed", value: "analyze {selection}" },
  { role: "style", field: "command", value: "dart" },
  { role: "style", field: "full", value: "format --output=none --set-exit-if-changed ." },
  { role: "style", field: "narrowed", value: "format --output=none --set-exit-if-changed {selection}" },
  { role: "tests", field: "full", value: "test" },
  { role: "tests", field: "narrowed", value: "test {selection}" },
];

interface Project {
  root: string;
  log: string;
  bin: string;
}

/** A project with files, and a `bin/` of stubs that answer `--version` and log every other call. */
function project(t: { after(fn: () => void): void }, tools: string[], files: Record<string, string>): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  const log = path.join(base, "calls.log");
  for (const tool of tools) {
    const body = `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${tool} 9.9"; exit 0; fi\necho "${tool} $*" >> "${log}"\necho "ran ${tool}"\nexit 0\n`;
    fs.writeFileSync(path.join(bin, tool), body, { mode: 0o755 });
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, log, bin };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput>): Promise<ProfileResult> {
  const input: ProfileInput = { name: "dart", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return dart(input, { root: p.root, env: { PATH: `${p.bin}:/usr/bin:/bin` }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a narrowed run formats and analyzes the changed .dart files and runs the test file named after the source", skipOnWindows, async (t) => {
  const p = project(t, ["dart"], { "pubspec.yaml": "name: x\n", "lib/math.dart": "", "test/math_test.dart": "" });
  const r = await run(p, { scope: changed("lib/math.dart") });
  assert.equal(r.code, 0);
  assert.equal(
    r.output,
    [
      "ran dart",
      "dart: static (dart analyze): pass (dart 9.9, scope: 1 files)",
      "ran dart",
      "dart: style (dart format): pass (dart 9.9, scope: 1 files)",
      "ran dart",
      "dart: tests (dart test): pass (dart 9.9, scope: 1 test files)",
      "",
    ].join("\n"),
  );
  assert.deepEqual(calls(p), [
    "dart analyze lib/math.dart",
    "dart format --output=none --set-exit-if-changed lib/math.dart",
    "dart test test/math_test.dart",
  ]);
});

test("a source with no test file runs the full set; under ci it is left to CI", skipOnWindows, async (t) => {
  const p = project(t, ["dart"], { "lib/math.dart": "" });
  const full = await run(p, { scope: changed("lib/math.dart") });
  assert.match(full.output, /dart: tests \(dart test\): pass \(dart 9\.9, scope: filter 'test\/math_test\.dart' selects no tests, ran full set\)\n$/);
  assert.equal(calls(p).at(-1), "dart test");
  const q = project(t, ["dart"], { "lib/math.dart": "" });
  const ci = await run(q, { scope: { files: ["lib/math.dart"], base: "", fullRun: "ci" } });
  assert.match(ci.output, /dart: tests \(dart test\): skip \(scope: filter 'test\/math_test\.dart' selects no tests, full set left to CI\)\n$/);
  assert.equal(calls(q).some((c) => c.startsWith("dart test")), false);
});

test("a changed pubspec.yaml runs every check on the whole project", skipOnWindows, async (t) => {
  const p = project(t, ["dart"], { "pubspec.yaml": "name: x\n" });
  const r = await run(p, { scope: changed("pubspec.yaml") });
  assert.equal(r.code, 0);
  assert.match(r.output, /dart: static \(dart analyze\): pass \(dart 9\.9, scope: pubspec or analysis options changed, whole project\)/);
  assert.match(r.output, /dart: tests \(dart test\): pass \(dart 9\.9, scope: pubspec\.yaml can affect any test, ran full set\)/);
  assert.deepEqual(calls(p), ["dart analyze", "dart format --output=none --set-exit-if-changed .", "dart test"]);
});

test("a Flutter project runs flutter for analyze and test and dart for format", skipOnWindows, async (t) => {
  const p = project(t, ["dart", "flutter"], { "pubspec.yaml": "dependencies:\n  flutter:\n    sdk:   flutter\n", "lib/a/b.dart": "", "test/a/b_test.dart": "" });
  const r = await run(p, { scope: changed("lib/a/b.dart") });
  assert.equal(r.code, 0);
  assert.match(r.output, /dart: static \(flutter analyze\): pass \(flutter 9\.9, scope: 1 files\)/);
  assert.match(r.output, /dart: style \(dart format\): pass \(dart 9\.9, scope: 1 files\)/);
  assert.match(r.output, /dart: tests \(flutter test\): pass \(flutter 9\.9, scope: 1 test files\)/);
  assert.deepEqual(calls(p), [
    "flutter analyze lib/a/b.dart",
    "dart format --output=none --set-exit-if-changed lib/a/b.dart",
    "flutter test test/a/b_test.dart",
  ]);
});

test("without a toolchain every check is skipped and nothing ran: exit 2", async (t) => {
  const p = project(t, [], {});
  const r = await run(p, {});
  assert.equal(r.code, 2);
  assert.equal(
    r.output,
    ["dart: static (dart analyze): skip (dart not found on PATH)", "dart: style (dart format): skip (dart not found on PATH)", "dart: tests (dart test): skip (dart not found on PATH)", ""].join("\n"),
  );
});

test("a failing tool is a fail, the doc-only change maps to no test, a covered check stands down", skipOnWindows, async (t) => {
  const p = project(t, ["dart"], { "README.md": "" });
  fs.writeFileSync(path.join(p.bin, "dart"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo v; exit 0; fi\nexit 1\n', { mode: 0o755 });
  const r = await run(p, { scope: changed("README.md"), covered: "style=other" });
  assert.equal(r.code, 2); // every check skipped: nothing ran
  assert.equal(
    r.output,
    ["dart: static (dart analyze): skip (scope: no changed .dart files)", "dart: style (dart format): skip (scope: covered by other, dart:style)", "dart: tests (dart test): skip (scope: no changed file maps to a test)", ""].join("\n"),
  );
  const f = await run(p, {});
  assert.equal(f.code, 1);
  assert.match(f.output, /dart: static \(dart analyze\): fail \(v\)/);
});

test("explain prints a plan line per check and runs nothing", skipOnWindows, async (t) => {
  const p = project(t, ["dart"], { "lib/math.dart": "", "test/math_test.dart": "" });
  const r = await run(p, { explain: true, streams: "separate", scope: changed("lib/math.dart") });
  assert.equal(r.code, 0);
  assert.equal(
    r.output,
    [
      "PLAN dart: static (dart analyze): filtered (changed .dart files: lib/math.dart)",
      "PLAN dart: style (dart format): filtered (changed .dart files: lib/math.dart)",
      "PLAN dart: tests (dart test): filtered (test files: test/math_test.dart)",
      "",
    ].join("\n"),
  );
  assert.deepEqual(calls(p), []);
  const whole = await run(p, { explain: true, streams: "separate" });
  assert.match(whole.output, /^PLAN dart: static \(dart analyze\): full \(full scope\)\n/);
  assert.match(whole.output, /PLAN dart: tests \(dart test\): full \(full scope\)\n$/);
});
