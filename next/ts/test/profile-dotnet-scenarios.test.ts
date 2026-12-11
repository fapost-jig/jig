// The dotnet module (core/verify/profiles/dotnet.ts) and dotnet's detection, scenario by scenario: what makes a project a dotnet
// project, `jig verify` with no toolchain, a full run's verdicts with the SDK version, narrowing `dotnet format` to the changed
// source files and `dotnet test` to the test project a changed path resolves to, what forces the full run (a solution, MSBuild-wide
// files), the project's map decisions, `verify.full_run: ci`, the check table and a covered check.
// The tools are answered by the fake of profile-fake-tools.ts through the module's own environment prefix (no stub on a PATH), and
// the check table is the one of the stock profiles/dotnet/profile.yaml as `jig verify` hands it down.
// Moved from tests/profile-dotnet.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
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
import { dotnet } from "../src/core/verify/profiles/dotnet.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const skipOnWindows = { skip: process.platform === "win32" ? "the no-toolchain PATH is built from a symlink to git" : false };

function profiles(t: T, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

const stockTable = (t: T): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", "dotnet"), []);

const V = "8.0.100";
const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
const CHECKS = ["dotnet format", "dotnet test"];
const FORMAT = "dotnet format --verify-no-changes";
const TEST_PROJECT = '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.8.0" />\n    <PackageReference Include="xunit" Version="2.6.0" />\n  </ItemGroup>\n</Project>\n';
const NUNIT_PROJECT = TEST_PROJECT.replace("xunit", "NUnit");

/** The fixture of the bash tests: a solution, one library project and one test project; `dotnet` on the PATH of the run. */
function fixture(t: T, table: MergedRow[], rc: Record<string, number> = {}, extra: Record<string, string> = {}): FakeProject {
  const p = new FakeProject(t, dotnet, "dotnet", table);
  p.file("App.sln", "Microsoft Visual Studio Solution File, Format Version 12.00\n")
    .file("src/App/App.csproj", '<Project Sdk="Microsoft.NET.Sdk" />\n')
    .file("src/App/Program.cs")
    .file("tests/App.Tests/App.Tests.csproj", TEST_PROJECT)
    .file("tests/App.Tests/FooTests.cs");
  for (const [rel, text] of Object.entries(extra)) p.file(rel, text);
  return p.tool("dotnet", { version: V, rcBy: rc });
}

/** The calls that start one of `prefixes` (the checks, not the probes). */
const runs = (p: FakeProject, ...prefixes: string[]): string[] => p.calls().filter((c) => prefixes.some((x) => c === x || c.startsWith(`${x} `)));

const mapped = (path: string, decision: string) => ({ changed: [`${path}\t${decision}`], all: [] as string[] });
const NOT_NARROWABLE = `tests (dotnet test): pass (${V}, scope: not narrowable, ran full set)`;

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a .csproj, .sln or .fsproj at the root makes the project a dotnet project; a project without one is not", (t) => {
  for (const file of ["App.csproj", "App.sln", "App.fsproj"]) {
    const found = profiles(t, { [file]: "" }).detect(path.join(repoRoot, "profiles"));
    assert.ok(found.includes("dotnet"), `${file}: ${found.join(" ")}`);
  }
  const none = profiles(t).detect(path.join(repoRoot, "profiles"));
  assert.ok(!none.includes("dotnet"), none.join(" "));
});

// --- no toolchain -----------------------------------------------------------------------------------------------------

test("jig verify --profile dotnet with no dotnet on the PATH checks nothing: both checks skip by name and the run ends 3", skipOnWindows, async (t) => {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const env = cleanEnv({ HOME: root });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  fs.writeFileSync(path.join(root, "App.sln"), "");
  // No development tool is reachable, wherever the machine keeps them.
  const bin = `${root}-bin`;
  fs.mkdirSync(bin);
  fs.symlinkSync(proc("sh", ["-c", "command -v git"]).stdout.trim(), path.join(bin, "git"));
  const jig = async (argv: string[]): Promise<{ code: number; out: string }> => {
    let out = "";
    const code = await jigRun({ argv, env: { ...env, PATH: bin, PWD: root }, cwd: root, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (s) => (out += s), err: (s) => (out += s) } });
    return { code, out };
  };
  const init = await jig(["init", "--from", repoRoot, "--unreleased", "--profiles", "dotnet"]);
  assert.equal(init.code, 0, init.out);
  const r = await jig(["verify", "--profile", "dotnet"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("dotnet: style (dotnet format): skip (not found on PATH)"), r.out);
  assert.ok(r.out.includes("dotnet: tests (dotnet test): skip (not found on PATH)"), r.out);
  assert.ok(r.out.includes("RESULT dotnet: skip"), r.out);
});

// --- full (unscoped) run ---------------------------------------------------------------------------------------------

test("a full run passes with the SDK version in each verdict; a failing format and a failing test each fail the run", async (t) => {
  const table = stockTable(t);
  const ok = fixture(t, table);
  const badFormat = fixture(t, table, { format: 1 });
  const badTest = fixture(t, table, { test: 1 });
  const [a, b, c] = await Promise.all([ok.run(), badFormat.run(), badTest.run()]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, `dotnet: style (dotnet format): pass (${V})\ndotnet: tests (dotnet test): pass (${V})\n`);
  assert.equal(b.code, 1, b.output);
  assert.ok(b.output.includes(`dotnet: style (dotnet format): fail (${V})\n`), b.output);
  assert.equal(c.code, 1, c.output);
  assert.ok(c.output.includes(`dotnet: tests (dotnet test): fail (${V})\n`), c.output);
});

test("a full run starts plain `dotnet test`: with two solutions at the root, no project is guessed", async (t) => {
  const p = fixture(t, stockTable(t), {}, { "Second.sln": "" });
  const r = await p.run();
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.calls(), [`${FORMAT}`, "dotnet test"]);
});

// --- narrowing: format on the changed .cs/.fs/.vb files ----------------------------------------------------------------

test("format narrows to the changed source files; a change with no .cs/.fs/.vb skips it; documentation alone skips both checks", async (t) => {
  const table = stockTable(t);
  const src = fixture(t, table, {}, { "src/App/Extra.txt": "" });
  const none = fixture(t, table, {}, { "notes.txt": "" });
  const doc = fixture(t, table, {}, { "README.md": "" });
  const [a, b, c] = await Promise.all([
    src.run({ scope: changed(["src/App/Program.cs", "src/App/Extra.txt"]) }),
    none.run({ scope: changed(["notes.txt"]) }),
    doc.run({ scope: changed(["README.md"]) }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes(`dotnet: style (dotnet format): pass (${V}, scope: 1 files)\n`), a.output);
  assert.equal(runs(src, "dotnet format")[0], `${FORMAT} --include src/App/Program.cs`, "Extra.txt is not handed to dotnet format");
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("dotnet: style (dotnet format): skip (scope: no changed .cs/.fs/.vb files)\n"), b.output);
  // A documentation-only change reaches no check: both skip, and a run that checked nothing ends 2.
  assert.equal(c.code, 2, c.output);
  assert.ok(c.output.includes("dotnet: style (dotnet format): skip"), c.output);
  assert.ok(c.output.includes("dotnet: tests (dotnet test): skip"), c.output);
  assert.deepEqual(runs(doc, ...CHECKS), []);
});

// --- what forces the full run ------------------------------------------------------------------------------------------

test("a solution file runs both checks in full and says why", async (t) => {
  const p = fixture(t, stockTable(t));
  const r = await p.run({ scope: changed(["App.sln"]) });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, `dotnet: style (dotnet format): pass (${V}, scope: sln/build config changed, whole project)\ndotnet: ${NOT_NARROWABLE}\n`);
  assert.deepEqual(runs(p, ...CHECKS), [FORMAT, "dotnet test"]);
});

test("Directory.Build.props, global.json and nuget.config each send the tests to their full run", async (t) => {
  const table = stockTable(t);
  const files = ["Directory.Build.props", "global.json", "nuget.config"];
  const ps = files.map((f) => fixture(t, table, {}, { [f]: "" }));
  const rs = await Promise.all(ps.map((p, i) => p.run({ scope: changed([files[i] as string]) })));
  for (const [i, r] of rs.entries()) {
    assert.equal(r.code, 0, r.output);
    assert.ok(r.output.includes(`dotnet: ${NOT_NARROWABLE}\n`), `${files[i]}: ${r.output}`);
    assert.deepEqual(runs(ps[i] as FakeProject, ...CHECKS), [FORMAT, "dotnet test"], `${files[i]}: ${r.output}`);
  }
});

// --- narrowing: test project resolution ----------------------------------------------------------------------------------

test("a changed file in a test project narrows the tests to that project; one in a project that is no test project, or in none, runs the full set", async (t) => {
  const table = stockTable(t);
  const inTest = fixture(t, table);
  const inLib = fixture(t, table);
  const orphan = fixture(t, table, {}, { "notes.txt": "" });
  const [a, b, c] = await Promise.all([
    inTest.run({ scope: changed(["tests/App.Tests/FooTests.cs"]) }),
    inLib.run({ scope: changed(["src/App/Program.cs"]) }),
    orphan.run({ scope: changed(["notes.txt"]) }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes(`dotnet: tests (dotnet test): pass (${V}, scope: 1 test projects)\n`), a.output);
  assert.deepEqual(runs(inTest, "dotnet test"), ["dotnet test tests/App.Tests/App.Tests.csproj"]);
  for (const [r, p] of [[b, inLib], [c, orphan]] as const) {
    assert.equal(r.code, 0, r.output);
    assert.ok(r.output.includes(`dotnet: ${NOT_NARROWABLE}\n`), r.output);
    assert.deepEqual(runs(p, "dotnet test"), ["dotnet test"]);
  }
});

test("no changed file at all selects no test project: the tests skip, the run ends 2", async (t) => {
  const p = fixture(t, stockTable(t));
  const r = await p.run({ scope: changed([]) });
  assert.equal(r.code, 2, r.output);
  assert.ok(r.output.includes("dotnet: tests (dotnet test): skip (scope: no changed file maps to a test project)\n"), r.output);
  assert.deepEqual(runs(p, ...CHECKS), []);
});

test("a map that names a test project missing on disk is not a pass: the full set runs", async (t) => {
  const p = fixture(t, stockTable(t));
  const r = await p.run({ scope: changed(["tests/App.Tests/FooTests.cs"]), mapped: mapped("tests/App.Tests/FooTests.cs", "tests/Gone/Gone.csproj") });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes(`dotnet: tests (dotnet test): pass (${V}, scope: filter 'tests/Gone/Gone.csproj' selects no tests, ran full set)\n`), r.output);
  assert.deepEqual(runs(p, "dotnet test"), ["dotnet test"]);
});

// --- the project's map ------------------------------------------------------------------------------------------------

test("a map decision overrides the built-in project mapping; `-` means no impact; `?` falls back to the built-in rule", async (t) => {
  const table = stockTable(t);
  const other = fixture(t, table, {}, { "tests/Other.Tests/Other.Tests.csproj": NUNIT_PROJECT });
  const dash = fixture(t, table, {}, { "docs/change.md": "" });
  const question = fixture(t, table);
  const [a, b, c] = await Promise.all([
    other.run({ scope: changed(["src/App/Program.cs"]), mapped: mapped("src/App/Program.cs", "tests/Other.Tests/Other.Tests.csproj") }),
    dash.run({ scope: changed(["docs/change.md"]), mapped: mapped("docs/change.md", "-") }),
    question.run({ scope: changed(["tests/App.Tests/FooTests.cs"]), mapped: mapped("tests/App.Tests/FooTests.cs", "?") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(runs(other, "dotnet test"), ["dotnet test tests/Other.Tests/Other.Tests.csproj"], "App.Tests is not run");
  // Nothing maps to a test and nothing is a .cs/.fs/.vb file: both skip, the run ends 2.
  assert.equal(b.code, 2, b.output);
  assert.ok(b.output.includes("dotnet: tests (dotnet test): skip (scope: no changed file maps to a test project)\n"), b.output);
  assert.equal(c.code, 0, c.output);
  assert.deepEqual(runs(question, "dotnet test"), ["dotnet test tests/App.Tests/App.Tests.csproj"]);
});

// --- verify.full_run: ci ---------------------------------------------------------------------------------------------

test("under full_run ci a solution change leaves both checks to CI; the test project named beside it still runs", async (t) => {
  const table = stockTable(t);
  const only = fixture(t, table);
  const beside = fixture(t, table);
  const [a, b] = await Promise.all([only.run({ scope: changed(["App.sln"], "ci") }), beside.run({ scope: changed(["App.sln", "tests/App.Tests/FooTests.cs"], "ci") })]);
  assert.equal(a.code, 2, a.output);
  assert.ok(a.output.includes("dotnet: style (dotnet format): skip (scope: sln/build config changed, full set left to CI)\n"), a.output);
  assert.ok(a.output.includes("dotnet: tests (dotnet test): skip (scope: not narrowable, full set left to CI)\n"), a.output);
  assert.deepEqual(runs(only, ...CHECKS), []);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes(`dotnet: tests (dotnet test): pass (${V}, scope: 1 test projects, full set left to CI)\n`), b.output);
  assert.deepEqual(runs(beside, "dotnet test"), ["dotnet test tests/App.Tests/App.Tests.csproj"]);
});

// --- the check table ------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, one `dotnet test` per test project when narrowed, a solution file in full", async (t) => {
  const table = stockTable(t);
  const extra = { "tests/Other.Tests/Other.Tests.csproj": TEST_PROJECT, "tests/Other.Tests/BarTests.cs": "" };
  const full = fixture(t, table, {}, extra);
  const narrowed = fixture(t, table, {}, extra);
  const widened = fixture(t, table, {}, extra);
  const rs = await Promise.all([
    full.run(),
    narrowed.run({ scope: changed(["tests/App.Tests/FooTests.cs", "tests/Other.Tests/BarTests.cs"]) }),
    widened.run({ scope: changed(["App.sln"]) }),
  ]);
  for (const r of rs) assert.equal(r.code, 0, r.output);
  assert.deepEqual(runs(full, ...CHECKS), [FORMAT, "dotnet test"]);
  assert.deepEqual(runs(narrowed, ...CHECKS), [
    `${FORMAT} --include tests/App.Tests/FooTests.cs tests/Other.Tests/BarTests.cs`,
    "dotnet test tests/App.Tests/App.Tests.csproj",
    "dotnet test tests/Other.Tests/Other.Tests.csproj",
  ]);
  assert.deepEqual(runs(widened, ...CHECKS), [FORMAT, "dotnet test"], "a solution file runs both checks in full");
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "tests" && r.field === "narrowed" ? { ...r, value: "test --no-build {selection}" } : r));
  const p = fixture(t, table);
  const r = await p.run({ scope: changed(["tests/App.Tests/FooTests.cs"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(runs(p, "dotnet test"), ["dotnet test --no-build tests/App.Tests/App.Tests.csproj"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a tool; the plan skips them with the same words", async (t) => {
  const p = fixture(t, []);
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`dotnet: style (dotnet format): fail (${GAP("style")})`), r.output);
  assert.ok(r.output.includes(`dotnet: tests (dotnet test): fail (${GAP("tests")})`), r.output);
  assert.deepEqual(runs(p, ...CHECKS), []);
  const plan = await p.explain();
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN dotnet: style (dotnet format): skip (${GAP("style")})`), plan.output);
  assert.ok(plan.output.includes(`PLAN dotnet: tests (dotnet test): skip (${GAP("tests")})`), plan.output);
});

test("every role can be covered by another profile: the check says so and starts no tool, in a run and in a plan", async (t) => {
  const p = fixture(t, stockTable(t));
  const covered = "style=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "dotnet: style (dotnet format): skip (scope: covered by other, dotnet:style)\ndotnet: tests (dotnet test): skip (scope: covered by other, dotnet:tests)\n");
  const plan = await p.explain({ covered });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN dotnet: style (dotnet format): skip (scope: covered by other, dotnet:style)\nPLAN dotnet: tests (dotnet test): skip (scope: covered by other, dotnet:tests)\n");
  assert.deepEqual(p.calls(), [], "no dotnet ran");
});
