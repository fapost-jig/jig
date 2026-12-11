// The python module (core/verify/profiles/python.ts) and python's detection, scenario by scenario: which tool is taken from which
// environment, how ruff, mypy and pytest narrow to the changed files and the project's map decisions, the notes and plan lines, the
// skips and failures, `verify.full_run: ci`, a covered check and the check table. The tools are the fake of profile-fake-tools.ts, the
// project's own `.venv/bin/<tool>` registered under its path and answered through the module's environment prefix (the seam `run.exec`
// gives it), so no stub script is written and these scenarios run on every platform. Only the scenarios about where the module looks
// for a tool on the host ($VIRTUAL_ENV, Scripts/, the poetry environment) start a real file, and only those run on Unix alone.
// Moved from tests/profile-python.t.sh (task bash-tests-to-ts-6). Rests on adr-20260918-profiles-narrow-per-check-with-project-tools,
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
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { python } from "../src/core/verify/profiles/python.ts";
import { FakeProject, changed } from "./profile-fake-tools.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

// The table of profiles/python/profile.yaml, as `jig verify` hands it down.
const TABLE: MergedRow[] = [
  { role: "lint", field: "full", value: "check ." },
  { role: "lint", field: "narrowed", value: "check {selection}" },
  { role: "typecheck", field: "full", value: "." },
  { role: "typecheck", field: "narrowed", value: "{selection}" },
  { role: "tests", field: "full", value: "[]" },
  { role: "tests", field: "narrowed", value: "{selection}" },
];

// The scenarios that start a real file: the module finds a tool by looking in $VIRTUAL_ENV, Scripts/ and the poetry environment on the
// host and starts it by path, and a Windows environment holds .exe files, which no script of ours can be.
const unixOnly = { skip: process.platform === "win32" ? "the host lookup starts the tool file it finds; the stub here is a POSIX shell script and a Windows environment holds .exe files" : false };

/** A python project whose tools are answered by the fake: `stub` puts the tool at `rel` in the project, under that path. */
class Proj extends FakeProject {
  constructor(t: T) {
    super(t, python, "python", TABLE);
  }
  /** The tool at `rel` (inside the project), its version line and exit code; each call is logged with its arguments. */
  stub(rel: string, version: string, rc = 0): this {
    return this.tool(rel, { version, rc }, rel);
  }
}

/** A project for the host lookup: real stub scripts, and the module run without an environment prefix. */
class HostProj {
  readonly root: string;
  readonly base: string;
  constructor(t: T) {
    this.base = tmpDir(t);
    this.root = path.join(this.base, "proj");
    fs.mkdirSync(this.root, { recursive: true });
  }
  file(rel: string, text = ""): this {
    fs.mkdirSync(path.dirname(path.join(this.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(this.root, rel), text);
    return this;
  }
  /** `_py_stub`: the tool at `rel`, a script that answers `--version` with `version`. */
  stub(rel: string, version: string, where = this.root): this {
    const p = path.join(where, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' "${version}"; exit 0; fi\nexit 0\n`, { mode: 0o755 });
    return this;
  }
  /** `_py_poetry_stub`: a `poetry` answering `env info -p` with `envdir`, on a PATH directory of its own. */
  poetry(envdir: string): string {
    const bin = path.join(this.base, "poetry-bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "poetry"), `#!/bin/sh\nif [ "$1" = env ] && [ "$2" = info ] && [ "$3" = -p ]; then printf '%s\\n' "${envdir}"; exit 0; fi\nexit 1\n`, { mode: 0o755 });
    return bin;
  }
  run(over: Partial<ProfileInput> = {}, env: Record<string, string | undefined> = {}): Promise<ProfileResult> {
    const input: ProfileInput = { name: "python", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
    return python(input, { root: this.root, env: { PATH: "/usr/bin:/bin", HOME: this.root, ...env }, tmpDir: this.base });
  }
}

const WHERE = "not found in $VIRTUAL_ENV, .venv, venv or the poetry environment";
const NO_PYTEST = "python: tests (pytest): skip (scope: no changed file maps to a test)";

// --- detect ---------------------------------------------------------------------------------------------------------

test("detect: pyproject.toml, requirements.txt, setup.py, setup.cfg or a Pipfile each detect python; a project with none of them does not", (t) => {
  const detect = (manifest: string | undefined): string[] => {
    const root = tmpDir(t);
    fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
    if (manifest !== undefined) fs.writeFileSync(path.join(root, manifest), "x\n");
    const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
    return new Profiles(ctx, () => {}).detect(path.join(repoRoot, "profiles"));
  };
  for (const manifest of ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile"]) {
    assert.ok(detect(manifest).includes("python"), manifest);
  }
  assert.deepEqual(detect(undefined), ["generic"]);
});

// --- tool resolution --------------------------------------------------------------------------------------------------

test("the tool comes from $VIRTUAL_ENV, else .venv, else venv, else the poetry environment", unixOnly, async (t) => {
  const p = new HostProj(t).file("poetry.lock", "x\n");
  const poetryEnv = path.join(p.root, "poetryenv");
  p.stub("customenv/bin/ruff", "ruff 9.9.9-virtualenv").stub(".venv/bin/ruff", "ruff 1.1.1-dotvenv").stub("venv/bin/ruff", "ruff 2.2.2-venv").stub("bin/ruff", "ruff 3.3.3-poetry", poetryEnv);
  const env = { PATH: `${p.poetry(poetryEnv)}:/usr/bin:/bin` };
  const lint = async (extra: Record<string, string | undefined> = {}) => (await p.run({}, { ...env, ...extra })).output;
  assert.match(await lint({ VIRTUAL_ENV: path.join(p.root, "customenv") }), /python: lint \(ruff\): pass \(ruff 9\.9\.9-virtualenv\)/);
  assert.match(await lint(), /python: lint \(ruff\): pass \(ruff 1\.1\.1-dotvenv\)/);
  fs.rmSync(path.join(p.root, ".venv"), { recursive: true });
  assert.match(await lint(), /python: lint \(ruff\): pass \(ruff 2\.2\.2-venv\)/);
  fs.rmSync(path.join(p.root, "venv"), { recursive: true });
  assert.match(await lint(), /python: lint \(ruff\): pass \(ruff 3\.3\.3-poetry\)/);
});

test("a Scripts/ layout is read too, under the plain name and under .exe", unixOnly, async (t) => {
  const plain = new HostProj(t).stub(".venv/Scripts/ruff", "ruff 4.4.4-scripts");
  assert.match((await plain.run()).output, /python: lint \(ruff\): pass \(ruff 4\.4\.4-scripts\)/);
  const exe = new HostProj(t).stub(".venv/Scripts/ruff.exe", "ruff 5.5.5-exe");
  assert.match((await exe.run()).output, /python: lint \(ruff\): pass \(ruff 5\.5\.5-exe\)/);
});

test("no tool in any environment is three skips with the reason and exit 2; a pytest on the PATH is never used", async (t) => {
  // The host lookup: no environment prefix, and a `pytest` on the PATH that must stay unfound (it is never started either way).
  const p = new HostProj(t);
  const decoy = path.join(p.root, "decoy-bin");
  fs.mkdirSync(decoy);
  fs.writeFileSync(path.join(decoy, "pytest"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(decoy, "pytest.cmd"), "@exit 0\r\n");
  const r = await p.run({}, { PATH: decoy });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, `python: lint (ruff): skip (${WHERE})\npython: typecheck (mypy): skip (${WHERE})\npython: tests (pytest): skip (${WHERE})\n`);
});

// --- ruff -------------------------------------------------------------------------------------------------------------

test("ruff: an unscoped run checks the whole project; a failure fails the profile with exit 1", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0");
  const r = await p.run();
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0\)/);
  assert.deepEqual(p.argv(".venv/bin/ruff"), [["check", "."]]);
  const bad = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0", 1);
  const f = await bad.run();
  assert.equal(f.code, 1, f.output);
  assert.match(f.output, /python: lint \(ruff\): fail \(ruff 1\.0\.0\)/);
});

test("ruff: a scoped run lints only the changed .py files that exist, a path with a space stays one argument", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").file("foo.py", "a=1\n").file("bar.py", "b=2\n").file("notes.txt", "x\n");
  const r = await p.run({ scope: changed(["foo.py", "bar.py", "notes.txt"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0, scope: 2 files\)/);
  assert.deepEqual(p.argv(".venv/bin/ruff"), [["check", "foo.py", "bar.py"]]);
  const sp = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").file("my file.py", "a=1\n");
  const s = await sp.run({ scope: changed(["my file.py"]) });
  assert.match(s.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0, scope: 1 files\)/);
  assert.deepEqual(sp.argv(".venv/bin/ruff"), [["check", "my file.py"]]);
});

test("ruff: a changed configuration file runs the whole project; no changed .py file skips and exits 2 without running ruff", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0");
  const r = await p.run({ scope: changed(["pyproject.toml"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0, scope: ruff configuration changed, whole project\)/);
  assert.deepEqual(p.argv(".venv/bin/ruff"), [["check", "."]]);
  const q = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").file("notes.md", "x\n");
  const s = await q.run({ scope: changed(["notes.md"]) });
  // ruff is the only tool and it skips too: nothing ran, so the profile ends 2.
  assert.equal(s.code, 2, s.output);
  assert.match(s.output, /python: lint \(ruff\): skip \(scope: no changed \.py files\)/);
  assert.deepEqual(q.argv(".venv/bin/ruff"), []);
});

// --- mypy -------------------------------------------------------------------------------------------------------------

test("mypy runs only where the project configured it: mypy.ini, .mypy.ini, [tool.mypy] in pyproject.toml or [mypy] in setup.cfg", async (t) => {
  const none = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0");
  assert.match((await none.run()).output, /python: typecheck \(mypy\): skip \(not configured: no mypy\.ini, \.mypy\.ini, \[tool\.mypy\] or \[mypy\] in setup\.cfg\)/);
  assert.deepEqual(none.argv(".venv/bin/mypy"), []);
  for (const [file, text] of [["mypy.ini", "[mypy]\n"], [".mypy.ini", "[mypy]\n"], ["pyproject.toml", "[tool.mypy]\nstrict = true\n"], ["setup.cfg", "[mypy]\nignore_missing_imports = True\n"]]) {
    const p = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0").file(file as string, text);
    const r = await p.run();
    assert.equal(r.code, 0, `${file}: ${r.output}`);
    assert.match(r.output, /python: typecheck \(mypy\): pass \(mypy 1\.0\.0\)/, file);
  }
});

test("mypy always runs the whole project, even in a scoped run, and excludes the virtualenv directories", async (t) => {
  const p = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0").file("mypy.ini", "[mypy]\n").file("foo.py", "a=1\n");
  const full = await p.run();
  assert.equal(full.code, 0, full.output);
  assert.deepEqual(p.argv(".venv/bin/mypy"), [[".", "--exclude", "(^|/)(\\.venv|venv)/"]]);
  const r = await p.run({ scope: changed(["foo.py"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: typecheck \(mypy\): pass \(mypy 1\.0\.0, scope: not narrowable, ran full set\)/);
  assert.deepEqual(p.argv(".venv/bin/mypy"), [[".", "--exclude", "(^|/)(\\.venv|venv)/"], [".", "--exclude", "(^|/)(\\.venv|venv)/"]]);
});

// --- pytest -----------------------------------------------------------------------------------------------------------

test("pytest: an unscoped run is the whole suite; exit 5 is a skip (no tests collected, exit 2); another failure fails with exit 1", async (t) => {
  const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0");
  const r = await p.run();
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0\)/);
  assert.deepEqual(p.argv(".venv/bin/pytest"), [[]]);
  const five = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0", 5);
  const s = await five.run();
  assert.equal(s.code, 2, s.output);
  assert.match(s.output, /python: tests \(pytest\): skip \(no tests collected; pytest 7\.0\.0\)/);
  const bad = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0", 1);
  const f = await bad.run();
  assert.equal(f.code, 1, f.output);
  assert.match(f.output, /python: tests \(pytest\): fail \(pytest 7\.0\.0\)/);
});

test("pytest narrowing: a test file maps to itself, a module to the tests named after it (test_<m>.py and <m>_test.py), an unmapped module to the whole suite", async (t) => {
  const own = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("tests/test_foo.py", "def test_a(): pass\n");
  const r = await own.run({ scope: changed(["tests/test_foo.py"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 1 test files\)/);
  assert.deepEqual(own.argv(".venv/bin/pytest"), [["tests/test_foo.py"]]);

  const mod = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("foo.py", "a=1\n").file("tests/test_foo.py").file("tests/foo_test.py");
  const m = await mod.run({ scope: changed(["foo.py"]) });
  assert.match(m.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 2 test files\)/);
  assert.deepEqual(mod.argv(".venv/bin/pytest")?.[0]?.slice().sort(), ["tests/foo_test.py", "tests/test_foo.py"]);

  const lone = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("lonely.py", "a=1\n");
  const l = await lone.run({ scope: changed(["lonely.py"]) });
  assert.equal(l.code, 0, l.output);
  assert.match(l.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: no test is named after lonely\.py, ran full set\)/);
  assert.deepEqual(lone.argv(".venv/bin/pytest"), [[]]);
});

test("pytest: documentation alone maps to no test, so the check skips and nothing ran (exit 2)", async (t) => {
  const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("docs/readme.md", "# hi\n").file("CHANGES.rst", "# hi\n");
  const r = await p.run({ scope: changed(["docs/readme.md", "CHANGES.rst"]) });
  assert.equal(r.code, 2, r.output);
  assert.match(r.output, /python: tests \(pytest\): skip \(scope: no changed file maps to a test\)/);
  assert.deepEqual(p.argv(".venv/bin/pytest"), []);
});

test("pytest: pyproject.toml, requirements-dev.txt (also while requirements.txt sits on disk), a conftest.py at any depth and poetry.lock each run the whole suite and name themselves", async (t) => {
  for (const f of ["pyproject.toml", "requirements-dev.txt", "tests/sub/conftest.py", "poetry.lock"]) {
    // requirements-dev.txt is deleted, never created; the glob `requirements*.txt` must stay a pattern, not expand to the sibling.
    const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("requirements.txt");
    const r = await p.run({ scope: changed([f]) });
    assert.equal(r.code, 0, `${f}: ${r.output}`);
    assert.match(r.output, new RegExp(`python: tests \\(pytest\\): pass \\(pytest 7\\.0\\.0, scope: ${f.replace(/\./g, "\\.")} can affect any test, ran full set\\)`), f);
    assert.deepEqual(p.argv(".venv/bin/pytest"), [[]], f);
  }
});

// --- pytest: the project's map decisions -------------------------------------------------------------------------------

test("a map filter wins over the built-in rule; `?` falls back to it; `-` excludes the file (nothing maps, exit 2)", async (t) => {
  const win = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("foo.py", "a=1\n").file("tests/custom_test.py").file("tests/test_foo.py");
  const w = await win.run({ scope: changed(["foo.py"]), mapped: { changed: ["foo.py\ttests/custom_test.py"], all: [] } });
  assert.equal(w.code, 0, w.output);
  assert.match(w.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 1 test files\)/);
  assert.deepEqual(win.argv(".venv/bin/pytest"), [["tests/custom_test.py"]]);

  const q = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("tests/test_foo.py");
  const r = await q.run({ scope: changed(["tests/test_foo.py"]), mapped: { changed: ["tests/test_foo.py\t?"], all: [] } });
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 1 test files\)/);
  assert.deepEqual(q.argv(".venv/bin/pytest"), [["tests/test_foo.py"]]);

  const dash = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("foo.py", "a=1\n");
  const d = await dash.run({ scope: changed(["foo.py"]), mapped: { changed: ["foo.py\t-"], all: [] } });
  assert.equal(d.code, 2, d.output);
  assert.match(d.output, /python: tests \(pytest\): skip \(scope: no changed file maps to a test\)/);
  assert.deepEqual(dash.argv(".venv/bin/pytest"), []);
});

test("a map decision of ALL forces the whole suite; a filter naming a missing file voids the narrowing and runs the whole suite with the reason", async (t) => {
  const all = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("tests/test_foo.py");
  const a = await all.run({ scope: changed(["tests/test_foo.py"]), mapped: { changed: ["tests/test_foo.py\tALL"], all: [] } });
  assert.equal(a.code, 0, a.output);
  assert.match(a.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: not narrowable, ran full set\)/);
  assert.deepEqual(all.argv(".venv/bin/pytest"), [[]]);

  const miss = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("foo.py", "a=1\n");
  const m = await miss.run({ scope: changed(["foo.py"]), mapped: { changed: ["foo.py\ttests/does_not_exist_test.py"], all: [] } });
  assert.equal(m.code, 0, m.output);
  assert.match(m.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: filter 'tests\/does_not_exist_test\.py' selects no tests, ran full set\)/);
  assert.deepEqual(miss.argv(".venv/bin/pytest"), [[]]);
});

test("after ruff narrowed to a file list, pytest still reads a map decision naming two filters and a conftest.py still forces the whole suite", async (t) => {
  const two = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").stub(".venv/bin/pytest", "pytest 7.0.0").file("pkg/foo.py", "a=1\n").file("tests/test_a.py").file("tests/test_b.py");
  const r = await two.run({ scope: changed(["pkg/foo.py"]), mapped: { changed: ["pkg/foo.py\ttests/test_a.py tests/test_b.py"], all: [] } });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0, scope: 1 files\)/);
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 2 test files\)/);
  assert.deepEqual(two.argv(".venv/bin/pytest"), [["tests/test_a.py", "tests/test_b.py"]]);

  const conf = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").stub(".venv/bin/pytest", "pytest 7.0.0").file("pkg/foo.py", "a=1\n").file("conftest.py");
  const c = await conf.run({ scope: changed(["pkg/foo.py", "conftest.py"]) });
  assert.equal(c.code, 0, c.output);
  assert.match(c.output, /python: lint \(ruff\): pass \(ruff 1\.0\.0, scope: 2 files\)/);
  assert.match(c.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: no test is named after pkg\/foo\.py, ran full set\)/);
});

// --- versions and exits ------------------------------------------------------------------------------------------------

test("every verdict names the version its tool reported", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.2.3").stub(".venv/bin/pytest", "pytest 4.5.6").stub(".venv/bin/mypy", "mypy 7.8.9").file("mypy.ini", "[mypy]\n");
  const r = await p.run();
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "python: lint (ruff): pass (ruff 1.2.3)\npython: typecheck (mypy): pass (mypy 7.8.9)\npython: tests (pytest): pass (pytest 4.5.6)\n");
});

// --- front end ---------------------------------------------------------------------------------------------------------

test("a front-end source runs no test and no lint; the build files, a built asset under static/ or staticfiles/ at any depth and a fixture under tests/ run the whole suite and name why", async (t) => {
  const asset = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").stub(".venv/bin/ruff", "ruff 1.0.0").file("assets/js/app.js").file("assets/css/app.css");
  const a = await asset.run({ scope: changed(["assets/js/app.js", "assets/css/app.css"]) });
  assert.equal(a.code, 2, a.output);
  assert.match(a.output, new RegExp(NO_PYTEST.replace(/[()]/g, "\\$&")));
  assert.match(a.output, /python: lint \(ruff\): skip \(scope: no changed \.py files\)/);
  assert.deepEqual(asset.argv(".venv/bin/pytest"), []);
  assert.deepEqual(asset.argv(".venv/bin/ruff"), []);

  const forced: Array<[string, string]> = [
    ["package.json", "package.json changes the asset build, which browser tests load"],
    // vite.config.ts also matches the front-end extensions; the build list is read first.
    ["vite.config.ts", "vite.config.ts changes the asset build, which browser tests load"],
    ["staticfiles/js/app.js", "the profile cannot map staticfiles/js/app.js to tests"],
    ["tests/fixtures/sample.js", "the profile cannot map tests/fixtures/sample.js to tests"],
    ["myapp/static/myapp/app.js", "the profile cannot map myapp/static/myapp/app.js to tests"],
  ];
  for (const [f, why] of forced) {
    const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file(f, "{}\n");
    const r = await p.run({ scope: changed([f]) });
    assert.equal(r.code, 0, `${f}: ${r.output}`);
    assert.ok(r.output.includes(`python: tests (pytest): pass (pytest 7.0.0, scope: ${why}, ran full set)\n`), `${f}: ${r.output}`);
    assert.deepEqual(p.argv(".venv/bin/pytest"), [[]], f);
  }
});

test("a front-end change beside a python change runs only the test named after the python file", async (t) => {
  const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("assets/js/app.js").file("foo.py", "a=1\n").file("tests/test_foo.py");
  const r = await p.run({ scope: changed(["assets/js/app.js", "foo.py"]) });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 1 test files\)/);
  assert.deepEqual(p.argv(".venv/bin/pytest"), [["tests/test_foo.py"]]);
});

// --- the plan ---------------------------------------------------------------------------------------------------------

test("a plan says why: a front-end change maps to no test, a build file names itself as what forces the whole suite; no tool runs", async (t) => {
  const fe = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("assets/js/app.js");
  const a = await fe.run({ explain: true, scope: changed(["assets/js/app.js"]) });
  assert.equal(a.code, 0, a.output);
  assert.match(a.output, /PLAN python: tests \(pytest\): skip \(no changed file maps to this check\)/);
  assert.deepEqual(fe.argv(".venv/bin/pytest"), []);

  const pj = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("package.json", "{}\n");
  const b = await pj.run({ explain: true, scope: changed(["package.json"]) });
  assert.equal(b.code, 0, b.output);
  assert.match(b.output, /PLAN python: tests \(pytest\): full \(package\.json changes the asset build, which browser tests load\)/);
  assert.deepEqual(pj.argv(".venv/bin/pytest"), []);
});

// --- verify.full_run: ci -----------------------------------------------------------------------------------------------

test("full_run ci: a path that forces the whole suite is left to CI (skip, exit 2), and the tests named beside it still run", async (t) => {
  const p = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("package.json", "{}\n");
  const r = await p.run({ scope: changed(["package.json"], "ci") });
  assert.equal(r.code, 2, r.output);
  assert.match(r.output, /python: tests \(pytest\): skip \(scope: package\.json changes the asset build, which browser tests load, full set left to CI\)/);
  assert.deepEqual(p.argv(".venv/bin/pytest"), []);

  const q = new Proj(t).stub(".venv/bin/pytest", "pytest 7.0.0").file("foo.py", "a=1\n").file("tests/test_foo.py").file("package.json", "{}\n");
  const s = await q.run({ scope: changed(["package.json", "foo.py"], "ci") });
  assert.equal(s.code, 0, s.output);
  assert.match(s.output, /python: tests \(pytest\): pass \(pytest 7\.0\.0, scope: 1 test files, full set left to CI\)/);
  assert.deepEqual(q.argv(".venv/bin/pytest"), [["tests/test_foo.py"]]);
});

test("full_run ci: a ruff configuration change and a mypy configuration change are left to CI and run nothing", async (t) => {
  const ruff = new Proj(t).stub(".venv/bin/ruff", "ruff 0.1.0");
  const r = await ruff.run({ scope: changed(["ruff.toml"], "ci") });
  assert.match(r.output, /python: lint \(ruff\): skip \(scope: ruff configuration changed, full set left to CI\)/);
  assert.deepEqual(ruff.argv(".venv/bin/ruff"), []);

  const mypy = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0").file("mypy.ini", "[mypy]\n").file("foo.py", "a=1\n");
  const m = await mypy.run({ scope: changed(["mypy.ini", "foo.py"], "ci") });
  assert.match(m.output, /python: typecheck \(mypy\): skip \(scope: mypy configuration changed, full set left to CI\)/);
  assert.deepEqual(mypy.argv(".venv/bin/mypy"), []);
});

test("full_run ci: mypy checks the changed .py files only (no exclude), skips when none changed, and the plan names them", async (t) => {
  const p = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0").file("mypy.ini", "[mypy]\n").file("foo.py", "a=1\n");
  const r = await p.run({ scope: changed(["foo.py"], "ci") });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: typecheck \(mypy\): pass \(mypy 1\.0\.0, scope: 1 files, full set left to CI\)/);
  assert.deepEqual(p.argv(".venv/bin/mypy"), [["foo.py"]]);

  const plan = await p.run({ explain: true, scope: changed(["foo.py"], "ci") });
  assert.match(plan.output, /PLAN python: typecheck \(mypy\): filtered \(changed \.py files: foo\.py, full set left to CI\)/);
  assert.equal(p.argv(".venv/bin/mypy")?.length, 1, "the plan ran nothing");

  const none = new Proj(t).stub(".venv/bin/mypy", "mypy 1.0.0").file("mypy.ini", "[mypy]\n").file("README.md", "x\n");
  const s = await none.run({ scope: changed(["README.md"], "ci") });
  assert.match(s.output, /python: typecheck \(mypy\): skip \(scope: no changed \.py files\)/);
  assert.deepEqual(none.argv(".venv/bin/mypy"), []);
});

test("full_run ci: with a poetry environment unqueried, the plan does not promise a full set", async (t) => {
  // The plan only asks whether poetry is on the PATH of the host, and never starts it: a file of that name is all it needs.
  const p = new HostProj(t).file("poetry.lock", "x\n");
  const bin = path.join(p.base, "poetry-bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "poetry"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "poetry.cmd"), "@exit 1\r\n");
  const env = { PATH: bin };
  const ci = await p.run({ explain: true, scope: changed(["foo.py"], "ci") }, env);
  assert.match(ci.output, /PLAN python: lint \(ruff\): conditional \(poetry environment needs a tool query\)/);
  assert.doesNotMatch(ci.output, /full set possible/);
  const local = await p.run({ explain: true, scope: changed(["foo.py"]) }, env);
  assert.match(local.output, /PLAN python: lint \(ruff\): conditional \(poetry environment needs a tool query; full set possible\)/);
});

// --- a covered check ---------------------------------------------------------------------------------------------------

test("a check another profile covers is a skip naming it, run or plan, and its tool never runs; every role can be covered", async (t) => {
  const p = new Proj(t).stub(".venv/bin/pytest", "pytest 8.0.0").file("pyproject.toml");
  const r = await p.run({ covered: "tests=upper" });
  assert.match(r.output, /python: tests \(pytest\): skip \(scope: covered by upper, python:tests\)/);
  assert.deepEqual(p.argv(".venv/bin/pytest"), []);
  const plan = await p.run({ covered: "tests=upper", explain: true });
  assert.match(plan.output, /PLAN python: tests \(pytest\): skip \(scope: covered by upper, python:tests\)/);
  assert.doesNotMatch(plan.output, /PLAN python: tests \(pytest\): full/);

  const all = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").stub(".venv/bin/mypy", "mypy 1.0.0").stub(".venv/bin/pytest", "pytest 7.0.0").file("mypy.ini", "[mypy]\n");
  const covered = "lint=other typecheck=other tests=other";
  const a = await all.run({ covered });
  assert.equal(a.code, 2, a.output);
  for (const [role, label] of [["lint", "ruff"], ["typecheck", "mypy"], ["tests", "pytest"]]) {
    assert.ok(a.output.includes(`python: ${role} (${label}): skip (scope: covered by other, python:${role})`), a.output);
  }
  const b = await all.run({ covered, explain: true });
  assert.equal(b.code, 0, b.output);
  for (const [role, label] of [["lint", "ruff"], ["typecheck", "mypy"], ["tests", "pytest"]]) {
    assert.ok(b.output.includes(`PLAN python: ${role} (${label}): skip (scope: covered by other, python:${role})`), b.output);
  }
  for (const tool of ["ruff", "mypy", "pytest"]) assert.deepEqual(all.argv(`.venv/bin/${tool}`), [], tool);
});

// --- the check table ---------------------------------------------------------------------------------------------------

test("the table carries every command line: full, narrowed, ci-narrowed mypy and the fallback to the whole suite", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").stub(".venv/bin/mypy", "mypy 1.0.0").stub(".venv/bin/pytest", "pytest 7.0.0").file("mypy.ini", "[mypy]\n").file("pkg/foo.py").file("tests/foo_test.py");
  const log = () => ({ ruff: p.argv(".venv/bin/ruff"), mypy: p.argv(".venv/bin/mypy"), pytest: p.argv(".venv/bin/pytest") });
  const clear = () => p.clear();
  const exclude = [".", "--exclude", "(^|/)(\\.venv|venv)/"];

  assert.equal((await p.run()).code, 0);
  assert.deepEqual(log(), { ruff: [["check", "."]], mypy: [exclude], pytest: [[]] });

  clear();
  assert.equal((await p.run({ scope: changed(["pkg/foo.py", "tests/foo_test.py"]) })).code, 0);
  assert.deepEqual(log(), { ruff: [["check", "pkg/foo.py", "tests/foo_test.py"]], mypy: [exclude], pytest: [["tests/foo_test.py"]] });

  // Under `verify.full_run: ci` mypy checks the changed files only.
  clear();
  assert.equal((await p.run({ scope: changed(["pkg/foo.py"], "ci") })).code, 0);
  assert.deepEqual(log().mypy, [["pkg/foo.py"]]);

  // A project-wide file widens ruff and pytest to the full set.
  clear();
  p.file("pyproject.toml");
  assert.equal((await p.run({ scope: changed(["pyproject.toml"]) })).code, 0);
  assert.deepEqual({ ruff: log().ruff, pytest: log().pytest }, { ruff: [["check", "."]], pytest: [[]] });
});

test("the table is what runs: a changed row changes the command line, and the selection lands where {selection} stands", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").file("foo.py");
  const table = TABLE.map((r) => (r.role === "lint" && r.field === "narrowed" ? { ...r, value: "check --fix {selection}" } : r));
  const r = await p.run({ checks: table, scope: changed(["foo.py"]) });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(p.argv(".venv/bin/ruff"), [["check", "--fix", "foo.py"]]);
});

test("a profile.yaml with no table fails each check it would run, loudly, and the plan names the gap without a verdict", async (t) => {
  const p = new Proj(t).stub(".venv/bin/ruff", "ruff 1.0.0").stub(".venv/bin/mypy", "mypy 1.0.0").stub(".venv/bin/pytest", "pytest 7.0.0").file("mypy.ini", "[mypy]\n");
  const gap = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;
  const r = await p.run({ checks: [] });
  assert.equal(r.code, 1, r.output);
  for (const [role, label] of [["lint", "ruff"], ["typecheck", "mypy"], ["tests", "pytest"]] as const) {
    assert.ok(r.output.includes(`python: ${role} (${label}): fail (${gap(role)})`), r.output);
  }
  for (const tool of ["ruff", "mypy", "pytest"]) assert.deepEqual(p.argv(`.venv/bin/${tool}`), [], tool);
  const plan = await p.run({ checks: [], explain: true });
  assert.equal(plan.code, 0, plan.output);
  for (const [role, label] of [["lint", "ruff"], ["typecheck", "mypy"], ["tests", "pytest"]] as const) {
    assert.ok(plan.output.includes(`PLAN python: ${role} (${label}): skip (${gap(role)})`), plan.output);
  }
});
