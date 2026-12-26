// The library of the profile modules (core/verify/profile-lib.ts) held to the contract tests/profile-lib.t.sh held
// scripts/lib/profile.sh to, one function at a time: the cause of the map's decisions, glob words, the version of a
// tool and the check table's command lines. The scope, the decisions, a dropped or covered check and the end code are
// profile-lib.test.ts's.
// Moved from tests/profile-lib.t.sh (task bash-tests-to-ts-6). The behaviour rests on
// adr-20260918-profiles-narrow-per-check-with-project-tools, adr-20261117-a-profile-declares-its-checks-in-a-table and
// adr-20261118-a-layer-overrides-its-bases-checks-by-role. The module reads a structured `ProfileInput`, never the
// `JIG_VERIFY_*` environment, so what bash read from files and variables is given here as input fields.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ProfileRun } from "../src/core/verify/profile-lib.ts";
import type { ProfileHost, ProfileInput } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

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

test("version: unknown when the tool fails silently or does not exist, the first line when it prints several", async (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("test", input(), host(root));
  const node = process.execPath;
  assert.equal(await p.version(node, "-e", "process.exit(1)"), "unknown");
  assert.equal(await p.version(path.join(root, "does-not-exist"), "--version"), "unknown");
  assert.equal(await p.version(node, "-e", "process.stdout.write('mytool 1.2.3\\nextra line\\n')"), "mytool 1.2.3");
  assert.equal(p.end().output, "");
  // A check starts its tool the same way, on every system: a word with a blank stays one argument.
  const q = new ProfileRun("test", input(), host(root));
  await q.run("echoer", "n", [node, "-e", "console.log(process.argv.slice(1).join('|'))", "--", "a b", "c"]);
  assert.equal(q.end().output, "a b|c\ntest: echoer: pass (n)\n");
});

// --- checkCmd ---------------------------------------------------------------------------------------------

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
