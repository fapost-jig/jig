// The dotnet module (core/verify/profiles/dotnet.ts) against a stub `dotnet` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dotnet } from "../src/core/verify/profiles/dotnet.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "style", field: "command", value: "dotnet" },
  { role: "style", field: "full", value: "format --verify-no-changes" },
  { role: "style", field: "narrowed", value: "format --verify-no-changes --include {selection}" },
  { role: "tests", field: "command", value: "dotnet" },
  { role: "tests", field: "full", value: "test" },
  { role: "tests", field: "narrowed", value: "test {selection}" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

const LIB = '<Project Sdk="Microsoft.NET.Sdk"></Project>\n';
const TESTS = '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.0.0" /></ItemGroup></Project>\n';

/** A project with files, and a `bin/` holding a `dotnet` that answers `--version` and logs every other call. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "dotnet"), `#!/bin/sh\ncase "$*" in *--version) echo "8.0.100"; exit 0 ;; esac\necho "dotnet $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withTool = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "dotnet", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return dotnet(input, { root: p.root, env: { PATH: withTool ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a change inside a test project formats the file and tests that project", skipOnWindows, async (t) => {
  const p = project(t, { "tests/App.Tests/App.Tests.csproj": TESTS, "tests/App.Tests/CalcTests.cs": "" });
  const r = await run(p, { scope: changed("tests/App.Tests/CalcTests.cs") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "dotnet: style (dotnet format): pass (8.0.100, scope: 1 files)\ndotnet: tests (dotnet test): pass (8.0.100, scope: 1 test projects)\n");
  assert.deepEqual(calls(p), ["dotnet format --verify-no-changes --include tests/App.Tests/CalcTests.cs", "dotnet test tests/App.Tests/App.Tests.csproj"]);
});

test("a source file whose project is not a test project runs the full tests, and says why", skipOnWindows, async (t) => {
  const p = project(t, { "src/App/App.csproj": LIB, "src/App/Calc.cs": "" });
  const r = await run(p, { scope: changed("src/App/Calc.cs") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "dotnet: style (dotnet format): pass (8.0.100, scope: 1 files)\ndotnet: tests (dotnet test): pass (8.0.100, scope: not narrowable, ran full set)\n");
  assert.deepEqual(calls(p), ["dotnet format --verify-no-changes --include src/App/Calc.cs", "dotnet test"]);
});

test("without dotnet both checks skip and the run ends 2", skipOnWindows, async (t) => {
  const p = project(t, { "App.csproj": LIB });
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(r.output, "dotnet: style (dotnet format): skip (not found on PATH)\ndotnet: tests (dotnet test): skip (not found on PATH)\n");
});

test("a plan names the files to format and the test project to run", skipOnWindows, async (t) => {
  const p = project(t, { "tests/App.Tests/App.Tests.csproj": TESTS, "tests/App.Tests/CalcTests.cs": "" });
  const r = await run(p, { explain: true, scope: changed("tests/App.Tests/CalcTests.cs") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "PLAN dotnet: style (dotnet format): filtered (changed files: tests/App.Tests/CalcTests.cs)\nPLAN dotnet: tests (dotnet test): filtered (test projects: tests/App.Tests/App.Tests.csproj)\n");
});
