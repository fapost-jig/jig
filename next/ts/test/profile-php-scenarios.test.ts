// The php module (core/verify/profiles/php.ts) and `jig verify --profile php`, scenario by scenario: how phpunit, phpstan and pint
// narrow to the changed files and the project's map decisions, which paths run the full test set and what each says, the plan,
// `verify.full_run: ci`, a covered check and the check table; and the full run's verdict lines through `jig verify`.
// The tools are answered by a fake environment (the module's `host.exec` prefix, the seam `run.exec` gives it): a node program that
// logs the command it is handed and answers a version flag, so no stub script is written and the scenarios run on every platform.
// Moved from tests/profile-php.t.sh (task bash-tests-to-ts-6).
// Rests on adr-20260918-profiles-narrow-per-check-with-project-tools, adr-20261117-a-profile-declares-its-checks-in-a-table,
// adr-20261001-checks-run-where-the-project-runs and adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput } from "../src/core/verify/profile-run.ts";
import { php } from "../src/core/verify/profiles/php.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

// --- the fake environment ----------------------------------------------------------------------------------------------------------

interface ToolSpec {
  readonly version: string;
  readonly rc?: number;
}

// The prefix's program: appends `[tool, ...args]` to the log for every call but a version question, answers `<tool> --version` with
// the version the state names, `sh -c 'command -v <tool>'` with whether the environment has the tool, and exits with the tool's rc.
const PROGRAM = `
const fs = require("node:fs");
const [stateFile, logFile, ...words] = process.argv.slice(2);
const tools = JSON.parse(fs.readFileSync(stateFile, "utf8"));
let cmd = words;
if (cmd[0] === "env" && /^JIG_VERIFY_RUN=/.test(cmd[1] || "")) cmd = cmd.slice(2);
if (cmd[0] === "sh" && cmd[1] === "-c") process.exit(Object.prototype.hasOwnProperty.call(tools, cmd[4]) ? 0 : 1);
const name = String(cmd[0]).split("/").pop();
const tool = tools[name];
if (tool === undefined) process.exit(127);
if (cmd.length === 2 && cmd[1] === "--version") { process.stdout.write(tool.version + "\\n"); process.exit(0); }
fs.appendFileSync(logFile, JSON.stringify([name, ...cmd.slice(1)]) + "\\n");
process.exit(tool.rc || 0);
`;

class FakeEnv {
  readonly prefix: string[];
  private readonly state: string;
  private readonly log: string;
  constructor(dir: string, tools: Record<string, ToolSpec>) {
    const program = path.join(dir, "php-env.cjs");
    this.state = path.join(dir, "php-env.json");
    this.log = path.join(dir, "php-env.log");
    fs.writeFileSync(program, PROGRAM);
    this.prefix = [process.execPath, program, this.state, this.log];
    this.tools(tools);
  }
  /** Replace what the environment holds; the log stays. */
  tools(tools: Record<string, ToolSpec>): void {
    fs.writeFileSync(this.state, JSON.stringify(tools));
  }
  /** The calls of tools, one line each (`<tool> <args>`, the tool alone when it was handed none); a version question is not one. */
  calls(): string[] {
    if (!fs.existsSync(this.log)) return [];
    return fs.readFileSync(this.log, "utf8").split("\n").filter((l) => l !== "").map((l) => (JSON.parse(l) as string[]).join(" "));
  }
  clear(): void {
    fs.rmSync(this.log, { force: true });
  }
}

// --- the module, scenario by scenario ------------------------------------------------------------------------------------------------

// The table of profiles/php/profile.yaml, as `jig verify` hands it down.
const TABLE: MergedRow[] = [
  { role: "tests", field: "narrowed", value: "{selection}" },
  { role: "static", field: "full", value: "analyse --no-progress" },
  { role: "static", field: "narrowed", value: "analyse --no-progress {selection}" },
  { role: "style", field: "full", value: "--test" },
  { role: "style", field: "narrowed", value: "--test {selection}" },
  { role: "manifest", field: "command", value: "composer" },
  { role: "manifest", field: "full", value: "validate --no-check-publish" },
];

const PHPUNIT = { phpunit: { version: "9.9.9" } };
const PHPSTAN = { phpstan: { version: "1.10.0" } };
const PINT = { pint: { version: "1.0.0" } };
const COMPOSER = { composer: { version: "2.7.0" } };

interface Scenario {
  /** The files of the project (empty), besides a composer.json. */
  readonly files?: readonly string[];
  /** The tools: the vendor/bin ones (phpunit, pest, phpstan, pint) exist in the project, composer in the environment. */
  readonly tools?: Record<string, ToolSpec>;
  /** The changed files of a narrowed run; none for a full run. */
  readonly changed?: readonly string[];
  readonly fullRun?: string;
  /** The project map's decisions for the changed files, `<path><TAB><decision>`. */
  readonly mapped?: readonly string[];
  readonly explain?: boolean;
  readonly covered?: string;
  readonly checks?: MergedRow[];
}

interface Outcome {
  readonly code: number;
  readonly output: string;
  readonly calls: string[];
  readonly env: FakeEnv;
  readonly root: string;
}

async function scenario(t: T, s: Scenario = {}): Promise<Outcome> {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  fs.mkdirSync(root);
  const tools = s.tools ?? {};
  const own = [...(s.files ?? []), "composer.json", ...Object.keys(tools).filter((n) => n !== "composer").map((n) => `vendor/bin/${n}`)];
  for (const rel of own) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), "");
  }
  const env = new FakeEnv(base, tools);
  const input: ProfileInput = {
    name: "php",
    dir: "",
    explain: s.explain ?? false,
    scope: s.changed === undefined ? undefined : { files: s.changed, base: "", fullRun: s.fullRun ?? "" },
    mapped: s.mapped === undefined ? undefined : { changed: s.mapped, all: [] },
    covered: s.covered ?? "",
    checks: s.checks ?? TABLE,
    streams: "merged",
  };
  const r = await php(input, { root, env: { PATH: path.join(base, "no-tools"), HOME: root }, tmpDir: base, exec: { prefix: env.prefix, token: "" } });
  return { code: r.code, output: r.output, calls: env.calls(), env, root };
}

const has = (o: Outcome, line: string): void => assert.ok(o.output.split("\n").includes(line), `missing "${line}" in:\n${o.output}`);
const hasPart = (o: Outcome, part: string): void => assert.ok(o.output.includes(part), `missing "${part}" in:\n${o.output}`);

test("a scoped run analyses and style-checks only the changed .php files, and skips both when none changed", async (t) => {
  const some = await scenario(t, { files: ["src/Foo.php", "src/Bar.txt"], tools: { ...PHPSTAN, ...PINT }, changed: ["src/Foo.php", "src/Bar.txt"] });
  assert.equal(some.code, 0, some.output);
  has(some, "php: static (phpstan): pass (1.10.0, scope: 1 files)");
  has(some, "php: style (pint): pass (1.0.0, scope: 1 files)");
  assert.deepEqual(some.calls, ["phpstan analyse --no-progress src/Foo.php", "pint --test src/Foo.php"]);

  const none = await scenario(t, { files: ["README.md"], tools: { ...PHPSTAN, ...PINT }, changed: ["README.md"] });
  assert.equal(none.code, 2, none.output);
  has(none, "php: static (phpstan): skip (scope: no changed .php files)");
  has(none, "php: style (pint): skip (scope: no changed .php files)");
  assert.deepEqual(none.calls, []);
});

test("a changed phpstan.neon runs phpstan over the whole project, and phpunit.xml.dist the full test set even with phpunit.xml on disk", async (t) => {
  const stan = await scenario(t, { tools: PHPSTAN, changed: ["phpstan.neon"] });
  assert.equal(stan.code, 0, stan.output);
  has(stan, "php: static (phpstan): pass (1.10.0, scope: phpstan configuration changed, whole project)");
  assert.deepEqual(stan.calls, ["phpstan analyse --no-progress"]);

  // phpunit.xml sits on disk and phpunit.xml.dist is the change: the glob `phpunit.xml*` stays a pattern.
  const xml = await scenario(t, { files: ["phpunit.xml"], tools: PHPUNIT, changed: ["phpunit.xml.dist"] });
  assert.equal(xml.code, 0, xml.output);
  has(xml, "php: tests (phpunit): pass (9.9.9, scope: phpunit.xml.dist can affect any test, ran full set)");
  assert.deepEqual(xml.calls, ["phpunit"]);
});

test("composer.json is the trigger of composer validate and of the full test set, not of phpstan or pint; unchanged, validate is skipped", async (t) => {
  const changed = await scenario(t, { tools: { ...COMPOSER, ...PHPUNIT, ...PHPSTAN, ...PINT }, changed: ["composer.json"] });
  assert.equal(changed.code, 0, changed.output);
  has(changed, "php: manifest (composer validate): pass (2.7.0)");
  has(changed, "php: tests (phpunit): pass (9.9.9, scope: composer.json can affect any test, ran full set)");
  has(changed, "php: static (phpstan): skip (scope: no changed .php files)");
  has(changed, "php: style (pint): skip (scope: no changed .php files)");
  assert.deepEqual(changed.calls.sort(), ["composer validate --no-check-publish", "phpunit"]);

  const unchanged = await scenario(t, { files: ["src/Foo.php"], tools: COMPOSER, changed: ["src/Foo.php"] });
  assert.equal(unchanged.code, 2, unchanged.output);
  has(unchanged, "php: manifest (composer validate): skip (scope: composer.json/composer.lock not changed)");
  assert.deepEqual(unchanged.calls, []);
});

test("tests: a test file maps to itself, a source to the test named after it, an unmapped source or template to the full set, documentation to none", async (t) => {
  const own = await scenario(t, { files: ["tests/FooTest.php"], tools: PHPUNIT, changed: ["tests/FooTest.php"] });
  assert.equal(own.code, 0, own.output);
  has(own, "php: tests (phpunit): pass (9.9.9, scope: 1 test files)");
  assert.deepEqual(own.calls, ["phpunit tests/FooTest.php"]);

  const named = await scenario(t, { files: ["src/Foo.php", "tests/FooTest.php"], tools: PHPUNIT, changed: ["src/Foo.php"] });
  has(named, "php: tests (phpunit): pass (9.9.9, scope: 1 test files)");
  assert.deepEqual(named.calls, ["phpunit tests/FooTest.php"]);

  const orphan = await scenario(t, { files: ["src/Orphan.php"], tools: PHPUNIT, changed: ["src/Orphan.php"] });
  assert.equal(orphan.code, 0, orphan.output);
  has(orphan, "php: tests (phpunit): pass (9.9.9, scope: no test is named after src/Orphan.php, ran full set)");
  assert.deepEqual(orphan.calls, ["phpunit"]);

  const blade = await scenario(t, { files: ["resources/views/dashboard.blade.php"], tools: PHPUNIT, changed: ["resources/views/dashboard.blade.php"] });
  hasPart(blade, "scope: no test is named after resources/views/dashboard.blade.php, ran full set");

  const doc = await scenario(t, { files: ["README.md"], tools: PHPUNIT, changed: ["README.md"] });
  assert.equal(doc.code, 2, doc.output);
  has(doc, "php: tests (phpunit): skip (scope: no changed file maps to a test)");
  assert.deepEqual(doc.calls, []);
});

test("a project map decides the tests: a filter overrides the built-in rule, two filters are two arguments, `-` is no test, `?` is the built-in rule, a missing filter runs the full set", async (t) => {
  const files = ["src/Foo.php", "tests/FooTest.php", "tests/CustomTest.php", "tests/FooATest.php", "tests/FooBTest.php"];
  const over = await scenario(t, { files, tools: PHPUNIT, changed: ["src/Foo.php"], mapped: ["src/Foo.php\ttests/CustomTest.php"] });
  assert.equal(over.code, 0, over.output);
  assert.deepEqual(over.calls, ["phpunit tests/CustomTest.php"]);

  const two = await scenario(t, { files, tools: PHPUNIT, changed: ["src/Foo.php"], mapped: ["src/Foo.php\ttests/FooATest.php tests/FooBTest.php"] });
  assert.equal(two.code, 0, two.output);
  has(two, "php: tests (phpunit): pass (9.9.9, scope: 2 test files)");
  assert.deepEqual(two.calls, ["phpunit tests/FooATest.php tests/FooBTest.php"]);

  const dash = await scenario(t, { files: ["docs/change.md"], tools: PHPUNIT, changed: ["docs/change.md"], mapped: ["docs/change.md\t-"] });
  assert.equal(dash.code, 2, dash.output);
  has(dash, "php: tests (phpunit): skip (scope: no changed file maps to a test)");

  const question = await scenario(t, { files, tools: PHPUNIT, changed: ["src/Foo.php"], mapped: ["src/Foo.php\t?"] });
  assert.equal(question.code, 0, question.output);
  assert.deepEqual(question.calls, ["phpunit tests/FooTest.php"]);

  const gone = await scenario(t, { files: ["src/Foo.php"], tools: PHPUNIT, changed: ["src/Foo.php"], mapped: ["src/Foo.php\ttests/GoneTest.php"] });
  assert.equal(gone.code, 0, gone.output);
  has(gone, "php: tests (phpunit): pass (9.9.9, scope: filter 'tests/GoneTest.php' selects no tests, ran full set)");
  assert.deepEqual(gone.calls, ["phpunit"]);
});

test("front end: a script, component or style maps to no test and reaches no other check, and beside a .php file only the named test runs", async (t) => {
  const script = await scenario(t, { files: ["resources/js/app.js"], tools: PHPUNIT, changed: ["resources/js/app.js"] });
  assert.equal(script.code, 2, script.output);
  has(script, "php: tests (phpunit): skip (scope: no changed file maps to a test)");
  assert.deepEqual(script.calls, []);

  const style = await scenario(t, { files: ["resources/css/app.css"], tools: { ...PHPUNIT, phpstan: { version: "1.1.1" }, pint: { version: "1.2.3" } }, changed: ["resources/css/app.css"] });
  assert.equal(style.code, 2, style.output);
  has(style, "php: tests (phpunit): skip (scope: no changed file maps to a test)");
  has(style, "php: static (phpstan): skip (scope: no changed .php files)");
  has(style, "php: style (pint): skip (scope: no changed .php files)");
  assert.deepEqual(style.calls, []);

  const component = await scenario(t, { files: ["resources/js/Pages/Dashboard.vue", "resources/css/app.css"], tools: PHPUNIT, changed: ["resources/js/Pages/Dashboard.vue", "resources/css/app.css"] });
  assert.equal(component.code, 2, component.output);
  has(component, "php: tests (phpunit): skip (scope: no changed file maps to a test)");

  const beside = await scenario(t, { files: ["src/Foo.php", "tests/FooTest.php", "resources/js/app.js"], tools: PHPUNIT, changed: ["resources/js/app.js", "src/Foo.php"] });
  assert.equal(beside.code, 0, beside.output);
  has(beside, "php: tests (phpunit): pass (9.9.9, scope: 1 test files)");
  assert.deepEqual(beside.calls, ["phpunit tests/FooTest.php"]);
});

test("the asset build runs the full set and is named: package.json, package-lock.json and vite.config.ts; a built asset under public/ and a fixture under tests/ are not front-end sources", async (t) => {
  const why = (file: string, text: string) => async (): Promise<void> => {
    const o = await scenario(t, { files: [file], tools: PHPUNIT, changed: [file] });
    assert.equal(o.code, 0, o.output);
    hasPart(o, `php: tests (phpunit): pass (9.9.9, scope: ${text}, ran full set)`);
    assert.deepEqual(o.calls, ["phpunit"], file);
  };
  await why("package.json", "package.json changes the asset build, which browser tests load")();
  await why("package-lock.json", "package-lock.json changes the asset build, which browser tests load")();
  // vite.config.ts also matches the front-end extension list: the build list is read first, and that order is pinned.
  await why("vite.config.ts", "vite.config.ts changes the asset build, which browser tests load")();
  await why("public/build/app.js", "the profile cannot map public/build/app.js to tests")();
  await why("tests/fixtures/sample.js", "the profile cannot map tests/fixtures/sample.js to tests")();
});

test("a path a framework loads on every request runs the full set and names itself: routes/, config/, database/, bootstrap/, a deleted config file and a nested one beside siblings", async (t) => {
  for (const file of ["routes/web.php", "config/app.php", "database/migrations/2024_01_01_create_foo_table.php", "bootstrap/providers.php"]) {
    const o = await scenario(t, { files: [file], tools: PHPUNIT, changed: [file] });
    assert.equal(o.code, 0, `${file}: ${o.output}`);
    has(o, `php: tests (phpunit): pass (9.9.9, scope: ${file} can affect any test, ran full set)`);
    assert.deepEqual(o.calls, ["phpunit"], file);
  }
  // config/app.php is never created: the change deleted it, and config/database.php beside it must not turn the glob into a path.
  const deleted = await scenario(t, { files: ["config/database.php", "tests/appTest.php"], tools: PHPUNIT, changed: ["config/app.php"] });
  assert.equal(deleted.code, 0, deleted.output);
  has(deleted, "php: tests (phpunit): pass (9.9.9, scope: config/app.php can affect any test, ran full set)");
  assert.deepEqual(deleted.calls, ["phpunit"]);

  const nested = await scenario(t, { files: ["config/app.php", "tests/extraTest.php"], tools: PHPUNIT, changed: ["config/nested/extra.php"] });
  assert.equal(nested.code, 0, nested.output);
  has(nested, "php: tests (phpunit): pass (9.9.9, scope: config/nested/extra.php can affect any test, ran full set)");
  assert.deepEqual(nested.calls, ["phpunit"]);
});

test("a plan says why a test set is empty or full, and runs no tool", async (t) => {
  const plan = async (file: string): Promise<string[]> => {
    const o = await scenario(t, { files: [file], tools: PHPUNIT, changed: [file], explain: true });
    assert.equal(o.code, 0, o.output);
    assert.deepEqual(o.calls, [], file);
    return o.output.split("\n");
  };
  assert.ok((await plan("resources/js/app.js")).includes("PLAN php: tests (phpunit): skip (no changed file maps to this check)"));
  assert.ok((await plan("package.json")).includes("PLAN php: tests (phpunit): full (package.json changes the asset build, which browser tests load)"));
  assert.ok((await plan("src/Orphan.php")).includes("PLAN php: tests (phpunit): full (no test is named after src/Orphan.php)"));
  assert.ok((await plan("routes/web.php")).includes("PLAN php: tests (phpunit): full (routes/web.php can affect any test)"));
});

test("verify.full_run: ci leaves the full test set to CI, and still runs the named tests beside the change that widens it", async (t) => {
  const ci = (over: Scenario): Promise<Outcome> => scenario(t, { tools: PHPUNIT, fullRun: "ci", ...over });

  const xml = await ci({ files: ["phpunit.xml.dist"], changed: ["phpunit.xml.dist"] });
  assert.equal(xml.code, 2, xml.output);
  has(xml, "php: tests (phpunit): skip (scope: phpunit.xml.dist can affect any test, full set left to CI)");
  assert.deepEqual(xml.calls, []);

  const beside = await ci({ files: ["tests/FooTest.php", "phpunit.xml.dist"], changed: ["tests/FooTest.php", "phpunit.xml.dist"] });
  assert.equal(beside.code, 0, beside.output);
  has(beside, "php: tests (phpunit): pass (9.9.9, scope: 1 test files, full set left to CI)");
  assert.deepEqual(beside.calls, ["phpunit tests/FooTest.php"]);

  const orphan = await ci({ files: ["src/Orphan.php"], changed: ["src/Orphan.php"] });
  assert.equal(orphan.code, 2, orphan.output);
  has(orphan, "php: tests (phpunit): skip (scope: no test is named after src/Orphan.php, full set left to CI)");
  assert.deepEqual(orphan.calls, []);

  const gone = await ci({ files: ["src/Foo.php"], changed: ["src/Foo.php"], mapped: ["src/Foo.php\ttests/GoneTest.php"] });
  assert.equal(gone.code, 2, gone.output);
  has(gone, "php: tests (phpunit): skip (scope: filter 'tests/GoneTest.php' selects no tests, full set left to CI)");
  assert.deepEqual(gone.calls, []);

  const routes = await ci({ files: ["routes/web.php"], changed: ["routes/web.php"] });
  assert.equal(routes.code, 2, routes.output);
  has(routes, "php: tests (phpunit): skip (scope: routes/web.php can affect any test, full set left to CI)");
  assert.deepEqual(routes.calls, []);
  const routesPlan = await ci({ files: ["routes/web.php"], changed: ["routes/web.php"], explain: true });
  assert.equal(routesPlan.code, 0, routesPlan.output);
  has(routesPlan, "PLAN php: tests (phpunit): skip (scope: routes/web.php can affect any test, full set left to CI)");
  assert.deepEqual(routesPlan.calls, []);

  const migration = await ci({ files: ["src/Foo.php", "tests/FooTest.php", "database/migrations/2024_01_01_create_foo_table.php"], changed: ["src/Foo.php", "database/migrations/2024_01_01_create_foo_table.php"] });
  has(migration, "php: tests (phpunit): pass (9.9.9, scope: 1 test files, full set left to CI)");
  assert.deepEqual(migration.calls, ["phpunit tests/FooTest.php"]);
});

test("verify.full_run: ci leaves a whole-project phpstan to CI, in the run and in the plan, and still runs phpstan and pint on the changed files; without it the plan keeps phpstan full", async (t) => {
  const config = await scenario(t, { tools: PHPSTAN, fullRun: "ci", changed: ["phpstan.neon"] });
  has(config, "php: static (phpstan): skip (scope: phpstan configuration changed, full set left to CI)");
  assert.deepEqual(config.calls, []);
  const plan = await scenario(t, { tools: PHPSTAN, fullRun: "ci", changed: ["phpstan.neon"], explain: true });
  has(plan, "PLAN php: static (phpstan): skip (scope: phpstan configuration changed, full set left to CI)");
  assert.deepEqual(plan.calls, []);

  const files = await scenario(t, { files: ["src/Foo.php"], tools: { ...PHPSTAN, ...PINT }, fullRun: "ci", changed: ["src/Foo.php"] });
  has(files, "php: static (phpstan): pass (1.10.0, scope: 1 files)");
  has(files, "php: style (pint): pass (1.0.0, scope: 1 files)");
  assert.deepEqual(files.calls, ["phpstan analyse --no-progress src/Foo.php", "pint --test src/Foo.php"]);

  const keep = await scenario(t, { tools: PHPSTAN, changed: ["phpstan.neon"], explain: true });
  has(keep, "PLAN php: static (phpstan): full (phpstan configuration changed)");
});

test("a check another profile covers is a skip naming it, run or plan, and its tool never runs, even for tests without a runner; the others still run", async (t) => {
  const pest = await scenario(t, { tools: { pest: { version: "3.1.0" } }, covered: "tests=upper" });
  has(pest, "php: tests (pest): skip (scope: covered by upper, php:tests)");
  assert.deepEqual(pest.calls, []);
  const pestPlan = await scenario(t, { tools: { pest: { version: "3.1.0" } }, covered: "tests=upper", explain: true });
  has(pestPlan, "PLAN php: tests (pest): skip (scope: covered by upper, php:tests)");

  // The suite is the covering profile's: no runner here is not a gap of php's.
  const bare = await scenario(t, { covered: "tests=upper" });
  has(bare, "php: tests (phpunit): skip (scope: covered by upper, php:tests)");
  assert.ok(!bare.output.includes("php: tests (phpunit): skip (not found"), bare.output);

  const other = await scenario(t, { tools: PHPUNIT, covered: "style=upper" });
  has(other, "php: tests (phpunit): pass (9.9.9)");
  assert.deepEqual(other.calls, ["phpunit"]);

  const all = { tools: { ...PHPUNIT, ...PHPSTAN, ...PINT, ...COMPOSER }, covered: "tests=other static=other style=other manifest=other" };
  const lines = [
    "skip (scope: covered by other, php:tests)",
    "skip (scope: covered by other, php:static)",
    "skip (scope: covered by other, php:style)",
    "skip (scope: covered by other, php:manifest)",
  ];
  const labels = ["tests (phpunit)", "static (phpstan)", "style (pint)", "manifest (composer validate)"];
  const run = await scenario(t, all);
  assert.equal(run.code, 2, run.output);
  const plan = await scenario(t, { ...all, explain: true });
  assert.equal(plan.code, 0, plan.output);
  labels.forEach((label, i) => {
    has(run, `php: ${label}: ${lines[i]}`);
    has(plan, `PLAN php: ${label}: ${lines[i]}`);
  });
  assert.deepEqual(run.calls, []);
  assert.deepEqual(plan.calls, []);
});

test("the check table is what runs: each command line as written in a full and a narrowed run, a changed row shapes it, a missing table fails loudly", async (t) => {
  const tools = { ...PHPUNIT, ...PHPSTAN, ...PINT, ...COMPOSER };
  const files = ["src/Foo.php", "tests/FooTest.php"];
  const full = await scenario(t, { files, tools });
  assert.equal(full.code, 0, full.output);
  assert.deepEqual(full.calls, ["phpunit", "phpstan analyse --no-progress", "pint --test", "composer validate --no-check-publish"]);

  full.env.clear();
  const wide = await scenario(t, { files, tools, changed: ["src/Foo.php", "tests/FooTest.php", "composer.json"] });
  assert.equal(wide.code, 0, wide.output);
  // composer.json widens the tests to the full set.
  assert.deepEqual(wide.calls, ["phpunit", "phpstan analyse --no-progress src/Foo.php tests/FooTest.php", "pint --test src/Foo.php tests/FooTest.php", "composer validate --no-check-publish"]);

  const narrow = await scenario(t, { files, tools, changed: ["src/Foo.php"] });
  assert.deepEqual(narrow.calls.filter((c) => c.startsWith("phpunit")), ["phpunit tests/FooTest.php"]);

  const rows = TABLE.map((r) => (r.role === "static" && r.field === "narrowed" ? { ...r, value: "analyse {selection} --level 9" } : r));
  const shaped = await scenario(t, { files: ["src/Foo.php"], tools: PHPSTAN, changed: ["src/Foo.php"], checks: rows });
  assert.equal(shaped.code, 0, shaped.output);
  assert.deepEqual(shaped.calls, ["phpstan analyse src/Foo.php --level 9"]);

  // A profile.yaml from before the table: each check it would run fails, naming what to do, and no tool runs.
  const gap = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
  const missing = await scenario(t, { tools: { ...PHPUNIT, ...PHPSTAN }, checks: [] });
  assert.equal(missing.code, 1, missing.output);
  has(missing, `php: tests (phpunit): fail (${gap("tests")})`);
  has(missing, `php: static (phpstan): fail (${gap("static")})`);
  assert.deepEqual(missing.calls, []);
  const plan = await scenario(t, { tools: { ...PHPUNIT, ...PHPSTAN }, checks: [], explain: true });
  assert.equal(plan.code, 0, plan.output);
  has(plan, `PLAN php: tests (phpunit): skip (${gap("tests")})`);
  has(plan, `PLAN php: static (phpstan): skip (${gap("static")})`);
  assert.deepEqual(plan.calls, []);
});

test("the php module names no profile above it: no laravel or artisan in its source", () => {
  // php names its own check; the profile that covers it is declared in that profile's `covers`, never here.
  const source = fs.readFileSync(path.join(packageRoot, "src", "core", "verify", "profiles", "php.ts"), "utf8");
  assert.doesNotMatch(source, /laravel|artisan/i);
});

test("detect: a composer.json detects php; a project without one does not", (t) => {
  const detect = (manifest: string | undefined): string[] => {
    const root = tmpDir(t);
    fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
    if (manifest !== undefined) fs.writeFileSync(path.join(root, manifest), "{}\n");
    const ctx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
    return new Profiles(ctx, () => {}).detect(path.join(repoRoot, "profiles"));
  };
  assert.ok(detect("composer.json").includes("php"));
  assert.ok(!detect(undefined).includes("php"));
});

// --- `jig verify --profile php`: the full run's verdict lines ----------------------------------------------------------------------

const skipOnWindows = { skip: process.platform === "win32" ? "run.exec is written as words in a config file, and a Windows path does not survive that" : false };
const nothingPending = (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] });
const noDocker: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.reject(new Error("no environment here")) };
const answering: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) };

/** `jig verify <args>` in-process on `root`, the caller's PATH holding only node: no composer, no docker. */
async function verify(root: string, args: readonly string[], io: RunEnvIo): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await cmdVerify({
    ctx: { root, exec, clock: systemClock({}), env: { HOME: root, PATH: path.dirname(process.execPath) }, keys: KEY_LISTS, lib: undefined },
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: io,
    pending: nothingPending,
  });
  return { code, out };
}

/** A repository with `jig init --profiles php` from this checkout and a composer.json, built once and copied. */
async function phpProject(t: T): Promise<string> {
  return copyProject(
    t,
    await prototype("php-verify", async (p) => {
      const root = path.join(tmpDir(p), "proj");
      fs.mkdirSync(root);
      const env = cleanEnv({ HOME: root });
      proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
      proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
      let out = "";
      const code = await run({ argv: ["init", "--from", repoRoot, "--unreleased", "--profiles", "php"], env: { ...env, PWD: root }, cwd: root, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (x) => (out += x), err: (x) => (out += x) } });
      assert.equal(code, 0, out);
      fs.writeFileSync(path.join(root, "composer.json"), "{}\n");
      return root;
    }),
  );
}

function install(root: string, names: readonly string[]): void {
  for (const name of names) {
    fs.mkdirSync(path.join(root, "vendor", "bin"), { recursive: true });
    fs.writeFileSync(path.join(root, "vendor", "bin", name), "");
  }
}

test("jig verify --profile php with no toolchain skips every check and ends 3: nothing was checked", async (t) => {
  const root = await phpProject(t);
  const r = await verify(root, ["--profile", "php"], noDocker);
  // Every check skipped, so the run checked nothing and says so (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
  assert.equal(r.code, 3, r.out);
  for (const line of [
    "php: tests (phpunit): skip (not found in vendor/bin)",
    "php: static (phpstan): skip (not found in vendor/bin)",
    "php: style (pint): skip (not found in vendor/bin)",
    "php: manifest (composer validate): skip (composer not found in PATH)",
    "RESULT php: skip",
  ]) {
    assert.ok(r.out.includes(line), `missing "${line}" in:\n${r.out}`);
  }
});

test("jig verify --profile php: each tool's verdict carries its version, pass or fail, and composer validate always runs in a full run", skipOnWindows, async (t) => {
  const root = await phpProject(t);
  install(root, ["phpunit", "phpstan", "pint"]);
  const env = new FakeEnv(tmpDir(t), { phpunit: { version: "9.9.9" }, phpstan: { version: "1.10.0" }, pint: { version: "1.0.0" }, composer: { version: "2.7.0" } });
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), `run.exec: ${env.prefix.join(" ")}\n`);

  const pass = await verify(root, ["--profile", "php"], answering);
  assert.equal(pass.code, 0, pass.out);
  for (const line of ["php: tests (phpunit): pass (9.9.9)", "php: static (phpstan): pass (1.10.0)", "php: style (pint): pass (1.0.0)", "php: manifest (composer validate): pass (2.7.0)"]) {
    assert.ok(pass.out.includes(line), `missing "${line}" in:\n${pass.out}`);
  }
  // The manifest did not "change" (a full run has no scope) and validate runs: narrowing is only for a scoped run.
  assert.ok(env.calls().includes("composer validate --no-check-publish"), env.calls().join("\n"));

  env.tools({ phpunit: { version: "9.9.9", rc: 1 }, phpstan: { version: "1.10.0", rc: 1 }, pint: { version: "1.0.0", rc: 1 }, composer: { version: "2.7.0", rc: 1 } });
  const fail = await verify(root, ["--profile", "php", "--rerun"], answering);
  assert.equal(fail.code, 1, fail.out);
  for (const line of ["php: tests (phpunit): fail (9.9.9)", "php: static (phpstan): fail (1.10.0)", "php: style (pint): fail (1.0.0)", "php: manifest (composer validate): fail (2.7.0)"]) {
    assert.ok(fail.out.includes(line), `missing "${line}" in:\n${fail.out}`);
  }
});

test("jig verify --profile php runs pest when the project has no phpunit", skipOnWindows, async (t) => {
  const root = await phpProject(t);
  install(root, ["pest"]);
  const env = new FakeEnv(tmpDir(t), { pest: { version: "3.1.0" } });
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), `run.exec: ${env.prefix.join(" ")}\n`);
  const r = await verify(root, ["--profile", "php"], answering);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (pest): pass (3.1.0)"), r.out);
  assert.ok(!r.out.includes("php: tests (phpunit):"), r.out);
  assert.deepEqual(env.calls(), ["pest"]);
});
