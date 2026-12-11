// `jig verify` on a Laravel project, end to end in-process on a project `jig init --profiles laravel` installed: laravel is a layer over
// php (no verify.sh, one `checks.tests.command: php artisan test` row), so php's tests run through artisan, once, narrowed to the test files
// php selects; the maps of the layers are read topmost first; a project profile can cover the layer's tests; a project layer over laravel
// shapes the artisan command; a stock profile.yaml kept from before laravel became a layer fails loudly. `php` and `composer` are stubs on the
// PATH of the run (a stub `php` logs what `artisan test` is handed to artisan.log), `vendor/bin/phpunit` logs to phpunit.log.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): the test_verify_laravel_* and project-layer tests.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack and
// adr-20261118-a-layer-overrides-its-bases-checks-by-role.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { readFile } from "./task-helpers.ts";
import { commitAll, installProject, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";
import type { RunOpts, Verdict } from "./verify-gate-helpers.ts";

type T = { after(fn: () => void): void };

const PHP_STUB = '#!/bin/sh\nif [ "$1" = "artisan" ] && [ "$2" = "test" ]; then\n  shift 2\n  printf \'%s\\n\' "$*" >> artisan.log\n  exit 0\nfi\nexit 127\n';
const PHPUNIT_STUB = '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf \'PHPUnit 11.0.0\\n\'\n  exit 0\nfi\nprintf \'%s\\n\' "$*" >> phpunit.log\nexit 0\n';

interface Lv {
  readonly root: string;
  readonly opts: RunOpts;
  run(args?: readonly string[]): Promise<Verdict>;
  has(rel: string): boolean;
  read(rel: string): string;
}

/** `_lv_install`: a Laravel project as `jig init` activates it (laravel alone; php comes in as its base), with the stubs, committed; a copy for each call. */
async function lv(t: T): Promise<Lv> {
  const root = copyProject(
    t,
    await prototype("verify-laravel", async (p) => {
      const dir = await installProject(p, "laravel");
      write(dir, "artisan", "");
      write(dir, "stub-bin/php", PHP_STUB, 0o755);
      write(dir, "stub-bin/composer", '#!/bin/sh\n[ "$1" = --version ] && echo "Composer 2.8.0"\nexit 0\n', 0o755);
      write(dir, "vendor/bin/phpunit", PHPUNIT_STUB, 0o755);
      commitAll(dir, "a Laravel project");
      return dir;
    }),
  );
  const opts: RunOpts = { bin: [path.join(root, "stub-bin")] };
  return { root, opts, run: (args = []) => verify(root, args, opts), has: (rel) => fs.existsSync(path.join(root, rel)), read: (rel) => readFile(root, rel) };
}

/** `_lv_myapp`: a project profile with a suite of its own that replaces laravel's tests with `covers: [laravel:tests]`. */
function myapp(root: string, covers = "laravel:tests"): void {
  write(root, ".ai/profiles/myapp/profile.yaml", `name: myapp\ndescription: the project runs its own suite.\nscope: [changed, map]\ncovers: [${covers}]\n`);
  write(
    root,
    ".ai/profiles/myapp/verify.sh",
    '#!/usr/bin/env bash\nout="myapp: ran mapped=$(cat "${JIG_VERIFY_MAPPED:-/dev/null}" | tr "\\t\\n" ":;")"\necho "$out"\necho "$out" > myapp.out\nexit 0\n',
    0o755,
  );
  write(root, ".ai/config.yaml", "profiles: [laravel, myapp]\nadapters: [claude, codex]\n");
}

const setProfiles = (root: string, list: string): void => write(root, ".ai/config.yaml", `profiles: [${list}]\nadapters: [claude, codex]\n`);

test("laravel's tests run once, through artisan, whichever way the stack names php; the plan says the same and php alone keeps phpunit", skipOnWindows, async (t) => {
  const a = await lv(t);
  let r = await a.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: laravel is a layer over php; its checks run in its bases"), r.out);
  assert.ok(r.out.includes("verify: php:tests: command from laravel"), r.out);
  assert.ok(r.out.includes("php: tests (phpunit): pass (PHPUnit 11.0.0)"), r.out);
  assert.ok(!r.out.includes("laravel: tests") && !r.out.includes("RESULT laravel"), r.out);
  assert.equal(a.read("artisan.log"), "\n", "artisan was handed no arguments");
  assert.ok(!a.has("phpunit.log"));

  for (const stack of ["laravel, php", "php, laravel", "laravel"]) {
    fs.rmSync(path.join(a.root, "artisan.log"), { force: true });
    fs.rmSync(path.join(a.root, "phpunit.log"), { force: true });
    setProfiles(a.root, stack);
    r = await a.run();
    assert.equal(r.code, 0, `${stack}: ${r.out}`);
    assert.equal(a.read("artisan.log").split("\n").filter((l, i, all) => i < all.length - 1).length, 1, `${stack}: artisan.log`);
    assert.ok(!a.has("phpunit.log"), stack);
  }

  const plan = await lv(t);
  r = await plan.run(["--explain"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: php:tests: command from laravel"), r.out);
  assert.ok(r.out.includes("PLAN php: tests (phpunit): full"), r.out);
  assert.ok(!r.out.includes("PLAN laravel"), r.out);
  assert.ok(!plan.has("artisan.log") && !plan.has("phpunit.log"));

  const alone = await lv(t);
  r = await alone.run(["--profile", "php"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(alone.has("phpunit.log"));
  assert.ok(!alone.has("artisan.log"));
  assert.ok(!r.out.includes("command from laravel"), r.out);
});

test("a narrowed laravel run hands artisan the selected test files, the full set for a path every request loads, and nothing for a doc", skipOnWindows, async (t) => {
  let a = await lv(t);
  write(a.root, "tests/FooTest.php", "");
  commitAll(a.root, "a test");
  write(a.root, "app/Foo.php", "<?php\n");
  let r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): pass (PHPUnit 11.0.0, scope: 1 test files)"), r.out);
  assert.equal(a.read("artisan.log"), "tests/FooTest.php\n");
  assert.ok(!a.has("phpunit.log"));

  a = await lv(t);
  write(a.root, "routes/web.php", "<?php\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("scope: routes/web.php can affect any test, ran full set"), r.out);
  assert.equal(a.read("artisan.log"), "\n");

  // phpstan and pint present, so every skip is about this change and none about a missing tool.
  a = await lv(t);
  fs.copyFileSync(path.join(a.root, "vendor/bin/phpunit"), path.join(a.root, "vendor/bin/phpstan"));
  fs.copyFileSync(path.join(a.root, "vendor/bin/phpunit"), path.join(a.root, "vendor/bin/pint"));
  commitAll(a.root, "phpstan and pint");
  write(a.root, "README.md", "notes\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): skip (scope: no changed file maps to a test)"), r.out);
  assert.ok(!a.has("artisan.log") && !a.has("phpunit.log"));
});

test("the maps are read topmost layer first: laravel's before php's, php's alone for a plan, a broken laravel map fails the run", skipOnWindows, async (t) => {
  // No final newline in the first map: the two maps must not run into each other.
  let a = await lv(t);
  write(a.root, "tests/Feature/AppTest.php", "");
  write(a.root, ".ai/verify/laravel.map", "resources/js/app.js tests/Feature/AppTest.php");
  write(a.root, ".ai/verify/php.map", "resources/js/** ALL\n");
  commitAll(a.root, "maps");
  write(a.root, "resources/js/app.js", "x\n");
  let r = await a.run(["--changed"]);
  // Both maps match app.js; laravel's own line comes first and wins, so one test file runs rather than php.map's full set.
  assert.equal(r.code, 0, r.out);
  assert.ok(!a.has("phpunit.log"));
  assert.equal(a.read("artisan.log"), "tests/Feature/AppTest.php\n");
  assert.ok(r.out.includes("map .ai/verify/laravel.map, .ai/verify/php.map)"), r.out);

  a = await lv(t);
  write(a.root, "tests/Feature/AppTest.php", "");
  write(a.root, ".ai/verify/laravel.map", "resources/js/app.js tests/Feature/AppTest.php\n");
  commitAll(a.root, "map");
  write(a.root, "resources/js/app.js", "x\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(a.read("artisan.log"), "tests/Feature/AppTest.php\n");
  assert.ok(r.out.includes("map .ai/verify/laravel.map)"), r.out);

  a = await lv(t);
  write(a.root, ".ai/verify/php.map", "resources/js/** ALL\n");
  commitAll(a.root, "php map");
  write(a.root, "resources/js/app.js", "x\n");
  r = await a.run(["--changed", "--explain"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN php: tests (phpunit): full"), r.out);
  assert.ok(!a.has("artisan.log"));

  a = await lv(t);
  write(a.root, ".ai/verify/laravel.map", "resources/js/**\n");
  commitAll(a.root, "broken map");
  write(a.root, "resources/js/app.js", "x\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("RESULT php: fail (map .ai/verify/laravel.map:1: no decision for resources/js/**)"), r.out);
  assert.ok(!a.has("artisan.log"));
});

test("a project profile that covers laravel:tests replaces the suite, gets the maps of the layers with the tests, and only the layers above it are warned", skipOnWindows, async (t) => {
  let a = await lv(t);
  myapp(a.root);
  let r = await a.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): skip (scope: covered by myapp, php:tests)"), r.out);
  assert.ok(a.has("myapp.out"), "myapp did not run");
  assert.ok(!a.has("artisan.log") && !a.has("phpunit.log"));
  assert.ok(!r.out.includes("warning") && !r.out.includes("no effect"), r.out);

  // The cover names laravel, so the layers from laravel down are replaced with the tests; a layer above laravel is told its row does nothing.
  a = await lv(t);
  myapp(a.root);
  write(a.root, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\ndescription: a layer over laravel.\nextends: laravel\nchecks.tests.full: --parallel\n");
  setProfiles(a.root, "warehouse, myapp");
  r = await a.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: warning: warehouse overrides php:tests, but myapp runs it in this run (covers), so the override has no effect"), r.out);
  assert.ok(!r.out.includes("warning: laravel overrides"), r.out);
  assert.ok(!a.has("artisan.log"));

  a = await lv(t);
  myapp(a.root);
  write(a.root, ".ai/verify/laravel.map", "resources/js/app.js tests/Feature/AppTest.php\n");
  write(a.root, ".ai/verify/php.map", "resources/css/** ALL\n");
  commitAll(a.root, "maps");
  write(a.root, "resources/js/app.js", "x\n");
  write(a.root, "resources/css/app.css", "x\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): skip (scope: covered by myapp, php:tests)"), r.out);
  assert.ok(r.out.includes("myapp: ran mapped=resources/css/app.css:ALL;resources/js/app.js:tests/Feature/AppTest.php;"), r.out);
  assert.ok(r.out.includes("map .ai/verify/laravel.map, .ai/verify/php.map)"), r.out);
  assert.ok(!a.has("artisan.log"));

  a = await lv(t);
  myapp(a.root, "laravel:nothing");
  r = await a.run();
  assert.ok(r.out.includes("profile 'myapp' covers 'laravel:nothing', but no profile of laravel's chain names a check 'nothing' (checks:), so nothing is covered"), r.out);
  assert.ok(a.has("artisan.log"));
});

test("a project layer over laravel shapes the artisan command, and its map is read before laravel's", skipOnWindows, async (t) => {
  let a = await lv(t);
  write(a.root, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\ndescription: a layer over laravel.\nextends: laravel\nchecks.tests.full: --parallel --functional\n");
  setProfiles(a.root, "warehouse");
  let r = await a.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: php:tests: command from laravel; full from warehouse"), r.out);
  assert.equal(a.read("artisan.log"), "--parallel --functional\n");
  assert.ok(!a.has("phpunit.log"));

  a = await lv(t);
  write(a.root, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\ndescription: a layer over laravel.\nextends: laravel\n");
  setProfiles(a.root, "warehouse");
  write(a.root, "tests/Feature/AppTest.php", "");
  write(a.root, "tests/Feature/OtherTest.php", "");
  write(a.root, ".ai/verify/warehouse.map", "resources/js/app.js tests/Feature/AppTest.php\n");
  write(a.root, ".ai/verify/laravel.map", "resources/js/app.js tests/Feature/OtherTest.php\n");
  commitAll(a.root, "maps");
  write(a.root, "resources/js/app.js", "x\n");
  r = await a.run(["--changed"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(a.read("artisan.log"), "tests/Feature/AppTest.php\n");
  assert.ok(r.out.includes("map .ai/verify/warehouse.map, .ai/verify/laravel.map)"), r.out);
});

test("a laravel.yaml kept from before laravel became a layer fails loudly, in a run and in a plan; a failing artisan fails the run; no artisan fails loudly", skipOnWindows, async (t) => {
  // `jig upgrade` keeps a profile.yaml the person edited and deletes the verify.sh the stock laravel no longer ships.
  let a = await lv(t);
  fs.rmSync(path.join(a.root, ".ai/profiles/laravel/verify.sh"), { force: true });
  write(a.root, ".ai/profiles/laravel/profile.yaml", "name: laravel\ndescription: edited.\ndetect: [artisan]\nrequires: [php]\nscope: [changed]\n");
  const reason = "profile.yaml has no extends, but the stock laravel now extends php and ships no verify.sh; jig upgrade kept your edited profile.yaml — carry your edits onto the new one";
  let r = await a.run();
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`FAIL laravel: ${reason}`), r.out);
  assert.ok(!a.has("phpunit.log"));
  r = await a.run(["--explain"]);
  assert.ok(r.out.includes(`PLAN laravel: error (${reason})`), r.out);

  a = await lv(t);
  write(a.root, "stub-bin/php", "#!/bin/sh\n[ \"$1\" = artisan ] && [ \"$2\" = test ] && exit 1\nexit 127\n", 0o755);
  r = await a.run();
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): fail"), r.out);
  assert.ok(r.out.includes("verify: php:tests: command from laravel"), r.out);

  // laravel named by hand where there is no artisan: `php artisan test` cannot open the file, so the run fails rather than running phpunit.
  a = await lv(t);
  fs.rmSync(path.join(a.root, "artisan"));
  write(a.root, "stub-bin/php", '#!/bin/sh\nif [ "$1" = artisan ] && [ ! -f artisan ]; then\n  echo "Could not open input file: artisan" >&2\n  exit 1\nfi\nexit 0\n', 0o755);
  r = await a.run();
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): fail"), r.out);
  assert.ok(!a.has("phpunit.log"));
});
