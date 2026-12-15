// The swift module (core/verify/profiles/swift.ts) against a stub `swift` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { swift } from "../src/core/verify/profiles/swift.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "build", field: "full", value: "build" },
  { role: "tests", field: "full", value: "test" },
];

function setup(t: { after(fn: () => void): void }): { root: string; bin: string; log: string } {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "swift"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Swift 6.0"; exit 0; fi\necho "swift $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return { root, bin, log };
}

function run(s: { root: string; bin: string }, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "swift", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return swift(input, { root: s.root, env: { PATH: `${s.bin}:/usr/bin:/bin` }, tmpDir: s.root });
}

const skipOnWindows = { skip: process.platform === "win32" };

test("a narrowed run builds and tests in full and says it cannot narrow", skipOnWindows, async (t) => {
  const s = setup(t);
  const r = await run(s, { scope: { files: ["Sources/App/main.swift"], base: "", fullRun: "" } });
  assert.equal(r.code, 0);
  assert.equal(r.output, "swift: build (swift build): pass (Swift 6.0, scope: not narrowable, ran full set)\nswift: tests (swift test): pass (Swift 6.0, scope: not narrowable, ran full set)\n");
  assert.deepEqual(fs.readFileSync(s.log, "utf8").trim().split("\n"), ["swift build", "swift test"]);
});

test("only documentation changed: both checks skip and the run ends 2", skipOnWindows, async (t) => {
  const s = setup(t);
  const r = await run(s, { scope: { files: ["README.md", "docs/a.txt"], base: "", fullRun: "" } });
  assert.equal(r.code, 2);
  assert.equal(r.output, "swift: build (swift build): skip (scope: only documentation changed)\nswift: tests (swift test): skip (scope: only documentation changed)\n");
});

test("under verify.full_run: ci the plan and the run leave the full set to CI", skipOnWindows, async (t) => {
  const s = setup(t);
  const scope = { files: ["Package.swift"], base: "", fullRun: "ci" };
  assert.match((await run(s, { explain: true, scope })).output, /PLAN swift: build \(swift build\): skip \(scope: swift checks cannot narrow by file, full set left to CI\)/);
  assert.match((await run(s, { scope })).output, /swift: tests \(swift test\): skip \(scope: not narrowable, full set left to CI\)/);
});
