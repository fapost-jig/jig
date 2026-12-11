// The library of the profile modules (core/verify/profile-lib.ts) held to the contract tests/profile-lib.t.sh held
// scripts/lib/profile.sh to, one function at a time: the scope, the changed files, the map's decisions and their cause, the
// plan lines, the check table's command lines, a dropped or covered check, the version and the end code; and `jig init` of a
// copy and a link install followed by a run of the python profile.
// Moved from tests/profile-lib.t.sh (task bash-tests-to-ts-6). The behaviour rests on
// adr-20260918-profiles-narrow-per-check-with-project-tools, adr-20261117-a-profile-declares-its-checks-in-a-table and
// adr-20261118-a-layer-overrides-its-bases-checks-by-role. The module reads a structured `ProfileInput`, never the
// `JIG_VERIFY_*` environment, so what bash read from files and variables is given here as input fields.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { ProfileRun } from "../src/core/verify/profile-lib.ts";
import type { ProfileHost, ProfileInput } from "../src/core/verify/profile-run.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { strippedSource } from "./verify-stock-helpers.ts";

function input(over: Partial<ProfileInput> = {}): ProfileInput {
  return { name: "test", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged", ...over };
}

function host(root: string, extra: Partial<ProfileHost> = {}): ProfileHost {
  return { root, env: { PATH: process.env["PATH"] }, tmpDir: root, ...extra };
}

const scope = (files: string[], fullRun = "") => ({ files, base: "", fullRun });
const rows = (...r: Array<[string, string, string]>) => r.map(([role, field, value]) => ({ role, field, value }));
const touch = (root: string, ...files: string[]) => {
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), "");
  }
};

test("scoped: only an input that carries a scope is narrowed; changed lists the existing changed files, by extension, none unscoped", (t) => {
  const root = tmpDir(t);
  touch(root, "a.py", "b.txt");
  assert.equal(new ProfileRun("test", input(), host(root)).scoped(), false);
  const p = new ProfileRun("test", input({ scope: scope(["a.py", "b.txt", "missing.py", "gone.py"]) }), host(root));
  assert.equal(p.scoped(), true);
  assert.deepEqual(p.changed(), ["a.py", "b.txt"]);
  assert.deepEqual(p.changed(["py"]), ["a.py"]);
  assert.deepEqual(new ProfileRun("test", input(), host(root)).changed(), []);
});

test("changedAny: a deleted path matches a glob, a miss is false, an unscoped run is false", (t) => {
  const root = tmpDir(t);
  const hit = new ProfileRun("test", input({ scope: scope(["deleted.py"]) }), host(root));
  assert.equal(hit.changedAny(["*.py"]), true);
  assert.equal(new ProfileRun("test", input({ scope: scope(["a.txt"]) }), host(root)).changedAny(["*.py"]), false);
  assert.equal(new ProfileRun("test", input(), host(root)).changedAny(["*"]), false);
});

test("decide: the builtin answers every path with no map; the map's filter wins, ? falls back, - excludes; ALL wins; filters are deduplicated", (t) => {
  const root = tmpDir(t);
  const builtin = (f: string): string[] => [`seen-${f}`];
  const noMap = new ProfileRun("test", input({ scope: scope(["a.py", "b.py"]) }), host(root));
  assert.deepEqual(noMap.decide(builtin), ["seen-a.py", "seen-b.py"]);
  assert.deepEqual(new ProfileRun("test", input(), host(root)).decide(builtin), []);

  const mapped = (...changed: string[]) => new ProfileRun("test", input({ scope: scope(["a.py"]), mapped: { changed, all: [] } }), host(root));
  assert.deepEqual(mapped("a.py\tfilterA", "b.py\t?", "c.py\t-").decide((f) => [`builtin-${f}`]), ["builtin-b.py", "filterA"]);
  assert.deepEqual(mapped("a.py\t-", "b.py\tALL").decide(builtin), ["ALL"]);
  assert.deepEqual(mapped("a.py\tsame::", "b.py\tsame::").decide(() => []), ["same::"]);
});

test("decide and pathMatches never expand a glob word against the files on disk", (t) => {
  const root = tmpDir(t);
  touch(root, "a1", "a2", "config/database.php");
  const p = new ProfileRun("test", input({ scope: scope(["trigger.py"]), mapped: { changed: ["trigger.py\ta*"], all: [] } }), host(root));
  assert.deepEqual(p.decide(() => []), ["a*"]);
  // `config/*` matched against a path that was deleted, and against one nested deeper than a pathname expansion reaches.
  assert.equal(p.pathMatches("config/app.php", "composer.json config/*"), true);
  assert.equal(p.pathMatches("config/nested/extra.php", "config/*"), true);
  assert.equal(p.pathMatches("src/App.php", "config/*"), false);
});

test("decideCause: the first path the builtin answers ALL for, over a long list; empty when nothing forces ALL, when the map said ALL, unscoped; a ? path names the builtin", (t) => {
  const root = tmpDir(t);
  const some = (f: string): string[] => (["b.py", "c.py", "d.py"].includes(f) ? ["ALL"] : [`t-${f}`]);
  assert.equal(new ProfileRun("test", input({ scope: scope(["a.py", "b.py", "c.py", "d.py"]) }), host(root)).decideCause(some), "b.py");
  assert.equal(new ProfileRun("test", input({ scope: scope(["a.py", "b.py"]) }), host(root)).decideCause((f) => [`t-${f}`]), "");
  assert.equal(new ProfileRun("test", input({ scope: scope(["a.py"]), mapped: { changed: ["a.py\tALL"], all: [] } }), host(root)).decideCause((f) => [`t-${f}`]), "");
  const q = new ProfileRun("test", input({ scope: scope(["a.py", "b.py"]), mapped: { changed: ["a.py\t-", "b.py\t?"], all: [] } }), host(root));
  assert.equal(q.decideCause((f) => (f === "b.py" ? ["ALL"] : [`t-${f}`])), "b.py");
  assert.equal(new ProfileRun("test", input(), host(root)).decideCause(() => ["ALL"]), "");
  // More paths than a pipe buffer holds: the answer is still the first one and the run goes on.
  const long = Array.from({ length: 1200 }, (_, i) => `src/a/deliberately/long/directory/path/that/pads/each/line/well/past/a/few/bytes/module_${String(i).padStart(4, "0")}.py`);
  const big = new ProfileRun("test", input({ scope: scope(long) }), host(root));
  assert.equal(big.decideCause(() => ["ALL"]), long[0]);
  assert.equal(big.end().code, 2);
});

test("planSelection: ALL says the reason it is given, and without one keeps the wording the profiles had", (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("test", input({ explain: true, scope: scope(["a.py"]) }), host(root));
  p.planSelection("mycheck", ["ALL"], "test files", "a.py can affect any test");
  p.planSelection("mycheck", ["ALL"], "test files");
  assert.equal(p.exit(0).output, "PLAN test: mycheck: full (a.py can affect any test)\nPLAN test: mycheck: full (changed paths require the full set)\n");
});

test("version: unknown when the tool fails silently or does not exist, the first line when it prints several", async (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("test", input(), host(root));
  const node = process.execPath;
  assert.equal(await p.version(node, "-e", "process.exit(1)"), "unknown");
  assert.equal(await p.version(path.join(root, "does-not-exist"), "--version"), "unknown");
  assert.equal(await p.version(node, "-e", "process.stdout.write('mytool 1.2.3\\nextra line\\n')"), "mytool 1.2.3");
  assert.equal(p.end().output, "");
});

test("end: 2 when nothing ran, 0 after only passes, 1 after a failure", (t) => {
  const root = tmpDir(t);
  const code = (f: (p: ProfileRun) => void): number => {
    const p = new ProfileRun("test", input(), host(root));
    f(p);
    return p.end().code;
  };
  assert.equal(code(() => {}), 2);
  assert.equal(code((p) => p.pass("foo")), 0);
  assert.equal(code((p) => (p.pass("foo"), p.fail("bar"))), 1);
});

// --- checkCmd ---------------------------------------------------------------------------------------------

test("checkCmd: the default command with no arguments, the table's command replacing it, `[]` as no words", (t) => {
  const root = tmpDir(t);
  const cmd = (table: Array<[string, string, string]>, role: string, defaults: string[]) => new ProfileRun("test", input({ checks: rows(...table) }), host(root)).checkCmd(role, "x", "full", defaults);
  assert.deepEqual(cmd([["tests", "listed", ""]], "tests", ["phpunit", "--colors"]), ["phpunit", "--colors"]);
  assert.deepEqual(cmd([["tests", "command", "composer"], ["tests", "full", "validate --strict"]], "tests", ["phpunit"]), ["composer", "validate", "--strict"]);
  assert.deepEqual(cmd([["tests", "full", "[]"]], "tests", ["phpunit"]), ["phpunit"]);
});

test("checkCmd: the selection goes where {selection} stands: at the end, in the middle, before the goal, in place of the full target, nowhere when empty", (t) => {
  const root = tmpDir(t);
  const narrowed = (table: Array<[string, string, string]>, role: string, tool: string, selection: string[]) =>
    new ProfileRun("test", input({ checks: rows(...table) }), host(root)).checkCmd(role, "x", "narrowed", [tool], selection);
  assert.deepEqual(narrowed([["static", "listed", ""], ["static", "narrowed", "analyse --no-progress {selection}"]], "static", "phpstan", ["a.php", "b.php"]), ["phpstan", "analyse", "--no-progress", "a.php", "b.php"]);
  assert.deepEqual(narrowed([["lint", "narrowed", "clippy --all-targets {selection} -- -D warnings"]], "lint", "cargo", ["-p", "one", "-p", "two"]), ["cargo", "clippy", "--all-targets", "-p", "one", "-p", "two", "--", "-D", "warnings"]);
  assert.deepEqual(narrowed([["tests", "narrowed", "{selection} test"]], "tests", "mvn", ["-pl", "a,b", "-am"]), ["mvn", "-pl", "a,b", "-am", "test"]);
  const replace: Array<[string, string, string]> = [["static", "full", "vet ./..."], ["static", "narrowed", "vet {selection}"]];
  assert.deepEqual(narrowed(replace, "static", "go", ["./a", "./b"]), ["go", "vet", "./a", "./b"]);
  assert.deepEqual(new ProfileRun("test", input({ checks: rows(...replace) }), host(root)).checkCmd("static", "x", "full", ["go"]), ["go", "vet", "./..."]);
  // A selection item with blanks stays one argument; an empty selection drops the token.
  assert.deepEqual(narrowed([["tests", "narrowed", "{selection}"]], "tests", "runner", ["dir with space/a test.php", "b.php"]), ["runner", "dir with space/a test.php", "b.php"]);
  assert.deepEqual(narrowed([["tests", "narrowed", "run {selection}"]], "tests", "runner", []), ["runner", "run"]);
});

test("checkCmd: table words are never globbed against the disk, and a blank-bearing tool stays one word", (t) => {
  const root = tmpDir(t);
  touch(root, "globdir/a.php");
  const p = new ProfileRun("test", input({ checks: rows(["tests", "full", "--filter=*.php **/*.sh [ab]?"], ["u", "narrowed", "a {selection}"]) }), host(path.join(root, "globdir")));
  assert.deepEqual(p.checkCmd("tests", "x", "full", ["runner"]), ["runner", "--filter=*.php", "**/*.sh", "[ab]?"]);
  assert.deepEqual(p.checkCmd("u", "x", "narrowed", ["my tool"], ["p q"]), ["my tool", "a", "p q"]);
});

test("checkCmd: no table at all fails loudly like a role the table lacks, and a PLAN skip under explain", (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("demo", input(), host(root));
  assert.equal(p.checkCmd("tests", "phpunit", "full", ["phpunit"]), undefined);
  const r = p.end();
  assert.equal(r.output, "demo: phpunit: fail (profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml)\n");
  assert.equal(r.code, 1);
  const e = new ProfileRun("demo", input({ explain: true, checks: rows(["other", "listed", ""]) }), host(root));
  assert.equal(e.checkCmd("tests", "phpunit", "full", ["phpunit"]), undefined);
  assert.match(e.exit(0).output, /^PLAN demo: phpunit: skip \(profile\.yaml names no check 'tests'/);
});

test("checkCmd: the command line it builds runs through run, the selection words as arguments", async (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("demo", input({ checks: rows(["tests", "narrowed", "--only {selection}"]) }), host(root));
  const cmd = p.checkCmd("tests", "echoer", "narrowed", [process.execPath, "-e", "console.log(process.argv.slice(1).join(' '))", "--"], ["a b", "c"]);
  assert.ok(cmd);
  await p.run("echoer", "n", cmd);
  assert.equal(p.end().output, "--only a b c\ndemo: echoer: pass (n)\n");
});

test("a dropped role: covered and checkCmd print the scoped skip (a PLAN skip when explaining), a cover wins, no table drops nothing, other roles are untouched", (t) => {
  const root = tmpDir(t);
  const table = rows(["tests", "listed", ""], ["lint", "listed", ""], ["lint", "drop", "warehouse"]);
  const p = new ProfileRun("php", input({ checks: table }), host(root));
  assert.equal(p.covered("lint", "lint (phpcs)"), true);
  assert.equal(p.covered("tests", "tests (phpunit)"), false);
  assert.equal(p.exit(0).output, "php: lint (phpcs): skip (scope: dropped by warehouse, php:lint)\n");

  const e = new ProfileRun("php", input({ explain: true, checks: table }), host(root));
  assert.equal(e.covered("lint", "lint (phpcs)"), true);
  assert.equal(e.checkCmd("lint", "lint (phpcs)", "full", ["phpcs"]), undefined);
  assert.equal(e.exit(0).output, "PLAN php: lint (phpcs): skip (scope: dropped by warehouse, php:lint)\nPLAN php: lint (phpcs): skip (scope: dropped by warehouse, php:lint)\n");

  const c = new ProfileRun("php", input({ covered: "lint=laravel", checks: table }), host(root));
  assert.equal(c.covered("lint", "lint (phpcs)"), true);
  assert.equal(c.exit(0).output, "php: lint (phpcs): skip (scope: covered by laravel, php:lint)\n");
  assert.equal(new ProfileRun("php", input(), host(root)).covered("lint", "lint (phpcs)"), false);

  const d = new ProfileRun("php", input({ checks: rows(...[["tests", "listed", ""], ["tests", "full", "--x"], ["tests", "drop", "warehouse"]] as Array<[string, string, string]>) }), host(root));
  assert.equal(d.checkCmd("tests", "tests (phpunit)", "full", ["phpunit"]), undefined);
  assert.equal(d.end().output, "php: tests (phpunit): skip (scope: dropped by warehouse, php:tests)\n");
  const other = new ProfileRun("php", input({ checks: rows(["tests", "listed", ""], ["lint", "listed", ""], ["lint", "drop", "warehouse"], ["tests", "full", "--x"]) }), host(root));
  assert.deepEqual(other.checkCmd("tests", "x", "full", ["phpunit"]), ["phpunit", "--x"]);
});

// --- the library from an installed project ---------------------------------------------------------------------

function freshRepo(t: { after(fn: () => void): void }): string {
  const dir = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  return dir;
}

async function jig(cwd: string, argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run({
    argv,
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    stdin: () => Promise.resolve(""),
    io: { out: (x) => (out += x), err: (x) => (err += x) },
  });
  return { code, out, err };
}

async function installAndVerify(t: TestCtx, link: boolean): Promise<void> {
  const root = freshRepo(t);
  // A source with no profile script, as the release ships it: the module is the profile, in link mode as in copy mode.
  const init = await jig(root, ["init", "--from", strippedSource(t), "--unreleased", ...(link ? ["--link"] : []), "--profiles", "python"]);
  assert.equal(init.code, 0, init.err);
  const r = await jig(root, ["verify", "--profile", "python"]);
  // adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass: nothing ran, so the run says so.
  assert.equal(r.code, 3, r.out + r.err);
  for (const line of ["python: lint (ruff): skip", "python: typecheck (mypy): skip", "python: tests (pytest): skip", "RESULT python: skip"]) assert.ok(r.out.includes(line), r.out);
  assert.ok(!/No such file|syntax error/.test(r.out + r.err), r.out + r.err);
}

test("a copy install of the python profile runs it: every check skips, the run checked nothing (exit 3)", async (t) => {
  await installAndVerify(t, false);
});

test("a link install of the python profile runs it: every check skips, the run checked nothing (exit 3)", { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false }, async (t) => {
  await installAndVerify(t, true);
});
