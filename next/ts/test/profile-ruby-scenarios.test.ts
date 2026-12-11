// The ruby module (core/verify/profiles/ruby.ts) and ruby's detection, scenario by scenario: what makes a project a ruby project,
// the verdicts of rubocop and of the test runner with their versions, rubocop narrowed to the changed .rb/.rake files, rspec and
// minitest narrowed to the test files the changed paths map to (app/, lib/, a changed spec), what forces the full set (a Gemfile, a
// lockfile, config/*, the front-end build files), what a front-end source change leaves out, the project's map decisions,
// `verify.full_run: ci`, the plan, the check table and a covered check.
// The tools are answered by a fake of this file (a copy-extension of profile-fake-tools.ts that answers `bundle exec <tool>` and the
// project's own bin/rails as the tool they start) through the module's own environment prefix: no stub on a PATH, no shell script.
// Moved from tests/profile-ruby.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
// adr-20261117-a-profile-declares-its-checks-in-a-table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { ruby } from "../src/core/verify/profiles/ruby.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

function profiles(t: T, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

const stockTable = (t: T): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", "ruby"), []);

// `bundle exec <tool> ...` and the project's `bin/rails ...` are answered as the tool `<tool>` / `rails`; `--version` is answered
// and not logged, every other call is logged as `<tool> <arguments>`.
const FAKE = `"use strict";
const fs = require("node:fs");
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_CFG, "utf8"));
const argv = process.argv.slice(2);
if (argv[0] === "sh") process.exit(cfg.onPath.includes(argv[4]) ? 0 : 1);
let name = argv[0].replace(/^.*[\\\\/]/, "").replace(/\\.(cmd|exe)$/, "");
let args = argv.slice(1);
if (name === "bundle" && args[0] === "exec") { name = args[1]; args = args.slice(2); }
const tool = cfg.tools[name];
if (tool === undefined) process.exit(127);
if (args[0] === "--version") { console.log(tool.version); process.exit(0); }
fs.appendFileSync(cfg.log, [name, ...args].join(" ") + "\\n");
process.exit(tool.rc || 0);
`;

class RubyProject extends FakeProject {
  constructor(t: T, table: MergedRow[]) {
    super(t, ruby, "ruby", table);
    fs.writeFileSync(this["script"], FAKE);
  }
}

const VERSIONS: Record<string, string> = { rubocop: "rubocop stub-version", rspec: "rspec stub-version", rake: "rake stub-version", rails: "Rails stub-version" };

interface Opts {
  /** Gems of the Gemfile.lock (none: the lockfile of a project with no test framework locked). */
  gems?: string[];
  /** Exit code by tool (`rubocop`, `rspec`, `rake`, `rails`). */
  rc?: Record<string, number>;
  /** A bin/rails in the project, and `bundle` missing from the PATH. */
  rails?: boolean;
  bundle?: boolean;
  /** More project files. */
  files?: Record<string, string>;
}

/** The fixture of the bash tests: a Gemfile, a Gemfile.lock resolving `gems`, `bundle` on the PATH and a fake for each tool. */
function fx(t: T, table: MergedRow[], opts: Opts = {}): RubyProject {
  const gems = opts.gems ?? ["rubocop", "rspec-core", "rspec"];
  const p = new RubyProject(t, table);
  p.file("Gemfile");
  p.file("Gemfile.lock", `GEM\n  remote: https://rubygems.org/\n  specs:\n${gems.map((g) => `    ${g} (1.0.0)\n`).join("")}\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n${gems.map((g) => `  ${g}\n`).join("")}\nBUNDLED WITH\n   2.4.10\n`);
  for (const dir of ["app/models", "lib", "spec/models", "spec/lib", "test/models"]) fs.mkdirSync(path.join(p.root, dir), { recursive: true });
  if (opts.bundle !== false) p.tool("bundle", {});
  for (const name of ["rubocop", "rspec", "rake", "rails"]) p.tools[name] = { version: VERSIONS[name] as string, ...(opts.rc?.[name] !== undefined ? { rc: opts.rc[name] as number } : {}) };
  if (opts.rails === true) p.file("bin/rails");
  for (const [rel, text] of Object.entries(opts.files ?? {})) p.file(rel, text);
  return p;
}

/** The calls that start one of `prefixes` (the checks, not the probes). */
const calls = (p: FakeProject, ...prefixes: string[]): string[] => p.calls().filter((c) => prefixes.some((x) => c === x || c.startsWith(`${x} `)));
const mapped = (path: string, decision: string) => ({ changed: [`${path}\t${decision}`], all: [] as string[] });
const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
const RB = "class Foo\nend\n";
const SPEC = 'RSpec.describe "x" do\nend\n';

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: a Gemfile makes the project a ruby project, with the generic profile and no node or dart", (t) => {
  const found = profiles(t, { Gemfile: "" }).detect(path.join(repoRoot, "profiles"));
  assert.ok(found.includes("ruby"), found.join(" "));
  assert.ok(found.includes("generic"), found.join(" "));
  assert.ok(!found.includes("node") && !found.includes("dart"), found.join(" "));
  assert.ok(!profiles(t).detect(path.join(repoRoot, "profiles")).includes("ruby"));
});

// --- no bundle ---------------------------------------------------------------------------------------------------------------

test("without bundle both checks skip with the same reason, started nothing, and the run ends 2; the plan says so too", async (t) => {
  const p = fx(t, stockTable(t), { bundle: false });
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "ruby: lint (rubocop): skip (bundle not found on PATH)\nruby: tests (rspec): skip (bundle not found on PATH)\n");
  const plan = await p.explain();
  assert.equal(plan.output, "PLAN ruby: lint (rubocop): skip (bundle not found on PATH)\nPLAN ruby: tests (rspec): skip (bundle not found on PATH)\n");
  assert.deepEqual(p.calls(), []);
});

// --- verdicts: pass, fail, version, skip -----------------------------------------------------------------------------------

test("a full run passes with each tool's version in its verdict; a failing rubocop and a failing rspec each fail the run; an unlocked rubocop skips", async (t) => {
  const table = stockTable(t);
  const ok = fx(t, table);
  const badLint = fx(t, table, { rc: { rubocop: 1 } });
  const badTests = fx(t, table, { rc: { rspec: 1 } });
  const noRubocop = fx(t, table, { gems: ["rspec-core", "rspec"] });
  const [a, b, c, d] = await Promise.all([ok.run(), badLint.run(), badTests.run(), noRubocop.run()]);
  assert.equal(a.code, 0, a.output);
  assert.equal(a.output, "ruby: lint (rubocop): pass (rubocop stub-version)\nruby: tests (rspec): pass (rspec stub-version)\n");
  assert.deepEqual(calls(ok, "rubocop", "rspec"), ["rubocop", "rspec"]);
  assert.equal(b.code, 1, b.output);
  assert.ok(b.output.includes("ruby: lint (rubocop): fail (rubocop stub-version)\n"), b.output);
  assert.equal(c.code, 1, c.output);
  assert.ok(c.output.includes("ruby: tests (rspec): fail (rspec stub-version)\n"), c.output);
  assert.equal(d.code, 0, d.output);
  assert.ok(d.output.includes("ruby: lint (rubocop): skip (rubocop not listed in Gemfile.lock)\n"), d.output);
});

// --- rubocop narrowing ----------------------------------------------------------------------------------------------

test("rubocop narrows to the changed .rb and .rake files; .rubocop.yml runs it on the whole project; a change with neither skips both checks", async (t) => {
  const table = stockTable(t);
  const files = fx(t, table, { files: { "app/models/foo.rb": RB, "lib/tasks/x.rake": "task :x\n", "README.md": "# fixture\n" } });
  const yml = fx(t, table, { files: { ".rubocop.yml": "" } });
  const doc = fx(t, table, { files: { "README.md": "# fixture\n" } });
  const [a, b, c] = await Promise.all([
    files.run({ scope: changed(["app/models/foo.rb", "lib/tasks/x.rake", "README.md"]) }),
    yml.run({ scope: changed([".rubocop.yml"]) }),
    doc.run({ scope: changed(["README.md"]) }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("ruby: lint (rubocop): pass (rubocop stub-version, scope: 2 files)\n"), a.output);
  assert.deepEqual(calls(files, "rubocop"), ["rubocop app/models/foo.rb lib/tasks/x.rake"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("ruby: lint (rubocop): pass (rubocop stub-version, scope: .rubocop.yml changed, whole project)\n"), b.output);
  assert.deepEqual(calls(yml, "rubocop"), ["rubocop"]);
  // Neither check finds anything to run against a documentation-only change: both skip, and a run that checked nothing ends 2.
  assert.equal(c.code, 2, c.output);
  assert.ok(c.output.includes("ruby: lint (rubocop): skip (scope: no changed .rb or .rake files)\n"), c.output);
  assert.ok(c.output.includes("ruby: tests (rspec): skip (scope: no changed file maps to a test)\n"), c.output);
});

// --- rspec narrowing --------------------------------------------------------------------------------------------------

test("rspec runs the spec named after an app/ or lib/ file and a changed spec itself, sorted; lib/ prefers spec/lib/ when both specs exist", async (t) => {
  const table = stockTable(t);
  const mixed = fx(t, table, {
    files: { "app/models/foo.rb": RB, "spec/models/foo_spec.rb": SPEC, "lib/bar.rb": "module Bar\nend\n", "spec/bar_spec.rb": SPEC, "spec/other_spec.rb": SPEC },
  });
  const both = fx(t, table, { files: { "lib/baz.rb": "module Baz\nend\n", "spec/lib/baz_spec.rb": SPEC, "spec/baz_spec.rb": SPEC } });
  const [a, b] = await Promise.all([mixed.run({ scope: changed(["app/models/foo.rb", "lib/bar.rb", "spec/other_spec.rb"]) }), both.run({ scope: changed(["lib/baz.rb"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: 3 test files)\n"), a.output);
  assert.deepEqual(calls(mixed, "rspec"), ["rspec spec/bar_spec.rb spec/models/foo_spec.rb spec/other_spec.rb"]);
  assert.equal(b.code, 0, b.output);
  assert.deepEqual(calls(both, "rspec"), ["rspec spec/lib/baz_spec.rb"]);
});

test("rspec runs the full set, and says why, for a lockfile, a spec that does not exist, and a config/ file whose sibling is on disk", async (t) => {
  const table = stockTable(t);
  const lock = fx(t, table);
  const orphan = fx(t, table, { files: { "app/orphan/missing.rb": "class Missing\nend\n" } });
  // The pattern config/* must stay a pattern: a deleted config/routes.rb still matches it though config/application.rb is on disk.
  const config = fx(t, table, { files: { "config/application.rb": "" } });
  const [a, b, c] = await Promise.all([
    lock.run({ scope: changed(["Gemfile.lock"]) }),
    orphan.run({ scope: changed(["app/orphan/missing.rb"]) }),
    config.run({ scope: changed(["config/routes.rb"]) }),
  ]);
  assert.ok(a.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: Gemfile.lock can affect any test, ran full set)\n"), a.output);
  assert.deepEqual(calls(lock, "rspec"), ["rspec"]);
  assert.ok(b.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: filter 'spec/orphan/missing_spec.rb' selects no tests, ran full set)\n"), b.output);
  assert.deepEqual(calls(orphan, "rspec"), ["rspec"]);
  assert.ok(c.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: config/routes.rb can affect any test, ran full set)\n"), c.output);
  for (const r of [a, b, c]) assert.equal(r.code, 0, r.output);
});

// --- minitest -------------------------------------------------------------------------------------------------------------

test("minitest through bin/rails narrows to the test named after the file, and plain `test` when unscoped; through rake it is never narrowed", async (t) => {
  const table = stockTable(t);
  const rails = fx(t, table, { gems: [], rails: true, files: { "app/models/foo.rb": RB, "test/models/foo_test.rb": 'require "test_helper"\n' } });
  const plain = fx(t, table, { gems: [], rails: true });
  const rake = fx(t, table, { gems: ["minitest", "rake"], files: { Rakefile: "", "test/foo_test.rb": 'require "minitest/autorun"\n' } });
  const [a, b, c] = await Promise.all([rails.run({ scope: changed(["app/models/foo.rb"]) }), plain.run(), rake.run({ scope: changed(["test/foo_test.rb"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("ruby: tests (minitest): pass (Rails stub-version, scope: 1 test files)\n"), a.output);
  assert.deepEqual(calls(rails, "rails"), ["rails test test/models/foo_test.rb"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("ruby: tests (minitest): pass (Rails stub-version)\n"), b.output);
  assert.deepEqual(calls(plain, "rails"), ["rails test"]);
  assert.equal(c.code, 0, c.output);
  assert.ok(c.output.includes("ruby: tests (minitest): pass (rake stub-version, scope: not narrowable, ran full set)\n"), c.output);
  assert.deepEqual(calls(rake, "rake"), ["rake test"]);
});

test("a project with no test framework locked skips its tests with the reason and the run ends 2", async (t) => {
  const p = fx(t, stockTable(t), { gems: ["sinatra"] });
  const r = await p.run();
  assert.equal(r.code, 2, r.output);
  assert.ok(r.output.includes("ruby: lint (rubocop): skip (rubocop not listed in Gemfile.lock)\n"), r.output);
  assert.ok(r.output.includes("ruby: tests: skip (no rspec or minitest runner found"), r.output);
  assert.deepEqual(p.calls(), []);
});

// --- the project's map ----------------------------------------------------------------------------------------------------

test("a map decision overrides the built-in mapping, may name two filters, and `-` selects nothing; a file-list rubocop run before it changes none of that", async (t) => {
  const table = stockTable(t);
  const one = fx(t, table, { files: { "app/models/foo.rb": RB, "spec/custom_spec.rb": SPEC } });
  const two = fx(t, table, { files: { "app/models/user.rb": "class User\nend\n", "spec/models/user_a_spec.rb": SPEC, "spec/models/user_b_spec.rb": SPEC } });
  const dash = fx(t, table, { files: { "app/models/foo.rb": RB } });
  const [a, b, c] = await Promise.all([
    one.run({ scope: changed(["app/models/foo.rb"]), mapped: mapped("app/models/foo.rb", "spec/custom_spec.rb") }),
    two.run({ scope: changed(["app/models/user.rb"]), mapped: mapped("app/models/user.rb", "spec/models/user_a_spec.rb spec/models/user_b_spec.rb") }),
    dash.run({ scope: changed(["app/models/foo.rb"]), mapped: mapped("app/models/foo.rb", "-") }),
  ]);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(calls(one, "rspec"), ["rspec spec/custom_spec.rb"]);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("ruby: lint (rubocop): pass (rubocop stub-version, scope: 1 files)\n"), b.output);
  assert.ok(b.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: 2 test files)\n"), b.output);
  assert.deepEqual(calls(two, "rspec"), ["rspec spec/models/user_a_spec.rb spec/models/user_b_spec.rb"]);
  assert.equal(c.code, 0, c.output);
  assert.ok(c.output.includes("ruby: tests (rspec): skip (scope: no changed file maps to a test)\n"), c.output);
  assert.deepEqual(calls(dash, "rspec"), []);
});

test("a project-wide file beside a file that rubocop narrowed to still runs the whole rspec set", async (t) => {
  const p = fx(t, stockTable(t), { files: { "app/models/user.rb": "class User\nend\n" } });
  const r = await p.run({ scope: changed(["app/models/user.rb", "Gemfile"]) });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("ruby: lint (rubocop): pass (rubocop stub-version, scope: 1 files)\n"), r.output);
  assert.ok(r.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: Gemfile can affect any test, ran full set)\n"), r.output);
  assert.deepEqual(calls(p, "rspec"), ["rspec"]);
});

// --- front end: what can and cannot change the result of the test run ---------------------------------------------------

test("a front-end source change runs no test and no rubocop; a script or stylesheet reaches no check", async (t) => {
  const table = stockTable(t);
  const script = fx(t, table, { files: { "app/javascript/app.js": "" } });
  const style = fx(t, table, { files: { "app/assets/stylesheets/app.css": "" } });
  const [a, b] = await Promise.all([script.run({ scope: changed(["app/javascript/app.js"]) }), style.run({ scope: changed(["app/assets/stylesheets/app.css"]) })]);
  assert.equal(a.code, 2, a.output);
  assert.ok(a.output.includes("ruby: tests (rspec): skip (scope: no changed file maps to a test)\n"), a.output);
  assert.equal(b.code, 2, b.output);
  assert.ok(b.output.includes("ruby: tests (rspec): skip (scope: no changed file maps to a test)\n"), b.output);
  assert.ok(b.output.includes("ruby: lint (rubocop): skip (scope: no changed .rb or .rake files)\n"), b.output);
  assert.deepEqual([...calls(script, "rspec", "rubocop"), ...calls(style, "rspec", "rubocop")], []);
});

test("what builds the assets runs the full tests, and says which path forces them: the build files, a built asset, a front-end fixture under spec/", async (t) => {
  const table = stockTable(t);
  const cases: Array<[string, string]> = [
    ["package.json", "package.json changes the asset build, which browser tests load"],
    // vite.config.ts also matches the front-end extension list: the build list is checked first.
    ["vite.config.ts", "vite.config.ts changes the asset build, which browser tests load"],
    ["public/packs/js/app.js", "the profile cannot map public/packs/js/app.js to tests"],
    ["spec/fixtures/sample.js", "the profile cannot map spec/fixtures/sample.js to tests"],
  ];
  const ps = cases.map(([file]) => fx(t, table, { files: { [file]: "" } }));
  const rs = await Promise.all(ps.map((p, i) => p.run({ scope: changed([(cases[i] as [string, string])[0]]) })));
  for (const [i, r] of rs.entries()) {
    assert.equal(r.code, 0, r.output);
    assert.ok(r.output.includes(`scope: ${(cases[i] as [string, string])[1]}, ran full set`), r.output);
  }
});

test("a front-end source beside a Ruby file runs only the test named after the Ruby file", async (t) => {
  const p = fx(t, stockTable(t), { files: { "app/models/foo.rb": RB, "spec/models/foo_spec.rb": SPEC, "app/javascript/app.js": "" } });
  const r = await p.run({ scope: changed(["app/javascript/app.js", "app/models/foo.rb"]) });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: 1 test files)\n"), r.output);
  assert.deepEqual(calls(p, "rspec"), ["rspec spec/models/foo_spec.rb"]);
});

// --- the plan says why, not just what ---------------------------------------------------------------------------------------

test("the plan names a front-end change as mapping to no test, and the path that forces the full set; it starts no tool", async (t) => {
  const table = stockTable(t);
  const front = fx(t, table, { files: { "app/javascript/app.js": "" } });
  const build = fx(t, table, { files: { "package.json": "{}\n" } });
  const [a, b] = await Promise.all([front.explain({ scope: changed(["app/javascript/app.js"]) }), build.explain({ scope: changed(["package.json"]) })]);
  assert.equal(a.code, 0, a.output);
  assert.ok(a.output.includes("PLAN ruby: tests (rspec): skip (no changed file maps to this check)\n"), a.output);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("PLAN ruby: tests (rspec): full (package.json changes the asset build, which browser tests load)\n"), b.output);
  assert.deepEqual([...front.calls(), ...build.calls()], []);
});

// --- verify.full_run: ci ---------------------------------------------------------------------------------------------------

test("under full_run ci a lockfile, minitest through rake and a rubocop config each leave their full set to CI; the spec named beside the lockfile still runs", async (t) => {
  const table = stockTable(t);
  const lock = fx(t, table);
  const beside = fx(t, table, { files: { "spec/other_spec.rb": SPEC } });
  const rake = fx(t, table, { gems: ["minitest", "rake"], files: { Rakefile: "", "test/foo_test.rb": "" } });
  const yml = fx(t, table, { files: { ".rubocop.yml": "" } });
  const [a, b, c, d] = await Promise.all([
    lock.run({ scope: changed(["Gemfile.lock"], "ci") }),
    beside.run({ scope: changed(["Gemfile.lock", "spec/other_spec.rb"], "ci") }),
    rake.run({ scope: changed(["test/foo_test.rb"], "ci") }),
    yml.run({ scope: changed([".rubocop.yml"], "ci") }),
  ]);
  assert.equal(a.code, 2, a.output);
  assert.ok(a.output.includes("ruby: tests (rspec): skip (scope: Gemfile.lock can affect any test, full set left to CI)\n"), a.output);
  assert.deepEqual(calls(lock, "rspec"), []);
  assert.equal(b.code, 0, b.output);
  assert.ok(b.output.includes("ruby: tests (rspec): pass (rspec stub-version, scope: 1 test files, full set left to CI)\n"), b.output);
  assert.deepEqual(calls(beside, "rspec"), ["rspec spec/other_spec.rb"]);
  assert.equal(c.code, 2, c.output);
  assert.ok(c.output.includes("ruby: tests (minitest): skip (scope: not narrowable, full set left to CI)\n"), c.output);
  assert.deepEqual(calls(rake, "rake"), []);
  assert.ok(d.output.includes("ruby: lint (rubocop): skip (scope: .rubocop.yml changed, full set left to CI)\n"), d.output);
});

// --- the check table --------------------------------------------------------------------------------------------------------

test("the check table keeps every command line: a full run, a narrowed run and a lockfile change widening the tests, for rspec and for minitest through bin/rails", async (t) => {
  const table = stockTable(t);
  const files = { "app/models/foo.rb": RB, "spec/models/foo_spec.rb": 'require "rails_helper"\n', "test/models/foo_test.rb": 'require "test_helper"\n' };
  const full = fx(t, table, { files });
  const narrowed = fx(t, table, { files });
  const widened = fx(t, table, { files });
  const railsNarrowed = fx(t, table, { gems: [], rails: true, files });
  const railsWidened = fx(t, table, { gems: [], rails: true, files });
  const rs = await Promise.all([
    full.run(),
    narrowed.run({ scope: changed(["app/models/foo.rb"]) }),
    widened.run({ scope: changed(["Gemfile.lock"]) }),
    railsNarrowed.run({ scope: changed(["app/models/foo.rb"]) }),
    railsWidened.run({ scope: changed(["Gemfile"]) }),
  ]);
  for (const r of rs) assert.equal(r.code, 0, r.output);
  assert.deepEqual(calls(full, "rubocop", "rspec"), ["rubocop", "rspec"]);
  assert.deepEqual(calls(narrowed, "rubocop", "rspec"), ["rubocop app/models/foo.rb", "rspec spec/models/foo_spec.rb"]);
  assert.deepEqual(calls(widened, "rspec"), ["rspec"], "Gemfile.lock widens the tests to the full set");
  assert.deepEqual(calls(railsNarrowed, "rails"), ["rails test test/models/foo_test.rb"]);
  assert.deepEqual(calls(railsWidened, "rails"), ["rails test"]);
});

test("the table is what runs: a changed row changes the command line, the selection landing where {selection} stands", async (t) => {
  const table = stockTable(t).map((r) => (r.role === "lint" && r.field === "narrowed" ? { ...r, value: "--parallel {selection}" } : r));
  const p = fx(t, table, { files: { "app/models/foo.rb": RB } });
  const r = await p.run({ scope: changed(["app/models/foo.rb"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(calls(p, "rubocop"), ["rubocop --parallel app/models/foo.rb"]);
});

test("a table that names no check fails each check it would run, loudly and without starting a tool; the plan skips them with the same words", async (t) => {
  const p = fx(t, [], { files: { "app/models/foo.rb": RB } });
  const r = await p.run();
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes(`ruby: lint (rubocop): fail (${GAP("lint")})`), r.output);
  assert.ok(r.output.includes(`ruby: tests (rspec): fail (${GAP("tests")})`), r.output);
  assert.deepEqual(calls(p, "rubocop", "rspec"), []);
  const plan = await p.explain({ scope: changed(["app/models/foo.rb"]) });
  assert.equal(plan.code, 0, plan.output);
  assert.ok(plan.output.includes(`PLAN ruby: lint (rubocop): skip (${GAP("lint")})`), plan.output);
  assert.ok(plan.output.includes(`PLAN ruby: tests (rspec): skip (${GAP("tests")})`), plan.output);
});

test("every role can be covered by another profile: the check says so and starts no tool, in a run and in a plan", async (t) => {
  const p = fx(t, stockTable(t), { files: { "app/models/foo.rb": RB } });
  const covered = "lint=other tests=other";
  const r = await p.run({ covered });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "ruby: lint (rubocop): skip (scope: covered by other, ruby:lint)\nruby: tests (rspec): skip (scope: covered by other, ruby:tests)\n");
  const plan = await p.explain({ covered, scope: changed(["app/models/foo.rb"]) });
  assert.equal(plan.code, 0, plan.output);
  assert.equal(plan.output, "PLAN ruby: lint (rubocop): skip (scope: covered by other, ruby:lint)\nPLAN ruby: tests (rspec): skip (scope: covered by other, ruby:tests)\n");
  assert.deepEqual(calls(p, "rubocop", "rspec"), [], "no tool ran");
});
