// A change no check reads (core/verify/inert.ts, verify.ts `inertLine`, adr-20261213-verify-passes-a-change-no-check-reads): the classifier of
// the two explain plans, and `jig verify` end to end in-process on a project `jig init --profiles php` installed, with a stub
// phpunit that logs its calls. An inert change is passed with one line and no check started; everything the probe cannot prove is a
// full run, as before.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { classifyInert, parsePlan } from "../src/core/verify/inert.ts";
import type { PlanPass } from "../src/core/verify/inert.ts";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { git, readFile } from "./task-helpers.ts";
import { commitAll, installProject, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";
import type { RunOpts, Verdict } from "./verify-gate-helpers.ts";

type T = { after(fn: () => void): void };

// --- the classifier --------------------------------------------------------------------------------------------------------------

const ok = (output: string): PlanPass => ({ code: 0, output });

test("a plan line is read with a check label that holds colons and parentheses", () => {
  const lines = parsePlan(
    [
      "PLAN php: tests (phpunit): skip (no changed file maps to this check)",
      "PLAN php: static (phpstan): skip (scope: no changed .php files: none)",
      "verify: 1 profiles explained, 0 unknown, 0 error; no checks ran",
      "PLAN broken line",
      "PLAN go: lint: vet: full (every package)",
    ].join("\n"),
  );
  assert.deepEqual(
    lines.map((l) => [l.profile, l.check, l.state, l.reason]),
    [
      ["php", "tests (phpunit)", "skip", "no changed file maps to this check"],
      ["php", "static (phpstan)", "skip", "scope: no changed .php files: none"],
      ["go", "lint: vet", "full", "every package"],
    ],
  );
});

test("skipped by the scope in the narrowed plan, and run by the full one, is inert; skipped in both is neutral", () => {
  const narrowed = ok("PLAN php: tests (phpunit): skip (scope: no changed file maps to a test)\nPLAN php: static (phpstan): skip (not found in vendor/bin)\n");
  const whole = ok("PLAN php: tests (phpunit): full (the whole suite)\nPLAN php: static (phpstan): skip (not found in vendor/bin)\n");
  const v = classifyInert(narrowed, whole);
  assert.ok(v.inert, v.why);
  assert.deepEqual(v.scoped, ["php: tests (phpunit)"]);
});

test("a narrowed check that would run, in any of its states, is not inert", () => {
  const whole = ok("PLAN php: tests: full (all)\n");
  for (const state of ["full", "filtered", "conditional"]) {
    const v = classifyInert(ok(`PLAN php: tests: ${state} (x)\nPLAN php: lint: skip (y)\n`), ok("PLAN php: tests: full (all)\nPLAN php: lint: full (all)\n"));
    assert.ok(!v.inert, state);
  }
  assert.ok(!classifyInert(ok("PLAN php: tests: filtered (a.php)\n"), whole).inert);
});

test("a skip that leaves the full set to another run is not inert, and neither is one the full plan does not know", () => {
  const whole = ok("PLAN php: tests: full (all)\n");
  assert.ok(!classifyInert(ok("PLAN php: tests: skip (scope: shared.php, full set left to CI)\n"), whole).inert);
  assert.ok(!classifyInert(ok("PLAN php: other: skip (scope: nothing)\n"), whole).inert);
  assert.ok(!classifyInert(ok("PLAN php: tests: skip (scope: nothing)\n"), ok("")).inert);
  // A check the full plan names and the narrowed one leaves out: the narrowed plan said less than a run would do.
  assert.ok(!classifyInert(ok("PLAN php: tests: skip (scope: nothing)\n"), ok("PLAN php: tests: full (all)\nPLAN php: lint: full (all)\n")).inert);
});

test("when every check is skipped in both plans, or a plan failed, or no plan line came, it is not inert", () => {
  const skipped = ok("PLAN php: tests: skip (no tool)\n");
  assert.ok(!classifyInert(skipped, skipped).inert);
  const narrowed = "PLAN php: tests: skip (scope: nothing)\n";
  const whole = "PLAN php: tests: full (all)\n";
  assert.ok(classifyInert(ok(narrowed), ok(whole)).inert);
  assert.ok(!classifyInert({ code: 2, output: narrowed }, ok(whole)).inert);
  assert.ok(!classifyInert({ code: 1, output: narrowed }, ok(whole)).inert);
  assert.ok(!classifyInert(ok(narrowed), { code: 2, output: whole }).inert);
  assert.ok(!classifyInert(ok(""), ok("")).inert);
  // Another profile's unknown check among skipped ones: the plan's own exit code says it.
  assert.ok(!classifyInert({ code: 2, output: `${narrowed}PLAN mine: unknown (no verify.sh)\n` }, ok(whole)).inert);
});

// --- jig verify ------------------------------------------------------------------------------------------------------------------

const PHPUNIT_STUB = '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf \'PHPUnit 11.0.0\\n\'\n  exit 0\nfi\nprintf \'%s\\n\' "$*" >> phpunit.log\nexit 0\n';
const COMPOSER_STUB = '#!/bin/sh\n[ "$1" = --version ] && echo "Composer 2.8.0"\nexit 0\n';

interface Php {
  readonly root: string;
  readonly opts: RunOpts;
  run(args?: readonly string[], env?: Record<string, string>): Promise<Verdict>;
  ran(): boolean;
}

/** A PHP project `jig init` installed, on `main`, with a stub phpunit and composer, committed; a copy for each call. */
async function php(t: T, config = ""): Promise<Php> {
  const root = copyProject(
    t,
    await prototype("verify-inert-php", async (p) => {
      const dir = await installProject(p, "php");
      write(dir, "composer.json", "{}\n");
      write(dir, "stub-bin/composer", COMPOSER_STUB, 0o755);
      write(dir, "vendor/bin/phpunit", PHPUNIT_STUB, 0o755);
      fs.appendFileSync(path.join(dir, ".gitignore"), "vendor/\nphpunit.log\nstub-bin/\n");
      write(dir, "app/Foo.php", "<?php\n");
      commitAll(dir, "a PHP project");
      return dir;
    }),
  );
  if (config !== "") {
    fs.appendFileSync(path.join(root, ".ai", "config.yaml"), config);
    commitAll(root, "config");
  }
  const opts: RunOpts = { bin: [path.join(root, "stub-bin")] };
  return {
    root,
    opts,
    run: (args = [], env = {}) => verify(root, args, { ...opts, env }),
    ran: () => fs.existsSync(path.join(root, "phpunit.log")),
  };
}

const LINE = /^verify: no check reads what changed since main@[0-9a-f]+: (.*) \(jig verify --full runs the checks\)\n$/;

/** What a run of a project with this change printed is one line saying so, and no check ran. */
function assertInert(a: Php, r: Verdict, paths: string): void {
  assert.equal(r.code, 0, r.out);
  const m = LINE.exec(r.out);
  assert.ok(m !== null, r.out);
  assert.equal(m[1], paths);
  assert.ok(!a.ran(), "phpunit ran");
}

test("a change to markdown and knowledge only is passed with one line, and phpunit never runs", skipOnWindows, async (t) => {
  const a = await php(t);
  write(a.root, "README.md", "notes\n");
  write(a.root, ".ai/knowledge/x.md", "# x\n");
  const r = await a.run();
  assertInert(a, r, ".ai/knowledge/x.md, README.md");
});

test("the same change committed on a branch is passed too, and no record of a green run is written", skipOnWindows, async (t) => {
  const a = await php(t);
  git(a.root, "checkout", "-q", "-b", "task/docs");
  write(a.root, "README.md", "notes\n");
  commitAll(a.root, "docs");
  const r = await a.run();
  assertInert(a, r, "README.md");
  assert.ok(!fs.existsSync(path.join(a.root, ".ai", "runtime", "verify", "green")), "a record was written");
  // Run again: still the one line, not a carried run.
  assertInert(a, await a.run(), "README.md");
});

test("a PHP file, --full, CI, no change and no merge base run the checks", skipOnWindows, async (t) => {
  let a = await php(t);
  write(a.root, "app/Foo.php", "<?php\n// changed\nfunction f() {}\n");
  let r = await a.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran() || r.out.includes("php: tests (phpunit)"), r.out);

  a = await php(t);
  write(a.root, "README.md", "notes\n");
  r = await a.run(["--full"]);
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);

  a = await php(t);
  write(a.root, "README.md", "notes\n");
  r = await a.run([], { CI: "1" });
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);

  // Nothing changed: the plans would skip everything, and a pass on nothing proves nothing.
  a = await php(t);
  r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);

  // No branch to measure from: the working tree alone would lose what was committed.
  a = await php(t, "git.base_branch: nowhere\n");
  git(a.root, "branch", "-m", "other");
  write(a.root, "README.md", "notes\n");
  r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);
});

test("--changed, --files, --profile and --explain keep the run theirs", skipOnWindows, async (t) => {
  const a = await php(t);
  write(a.root, "README.md", "notes\n");
  for (const args of [["--changed"], ["--files", "README.md"], ["--profile", "php"], ["--explain"]]) {
    const r = await a.run(args);
    assert.ok(!r.out.includes("no check reads"), `${args.join(" ")}: ${r.out}`);
  }
});

test("a project profile that cannot explain or narrow makes it a full run", skipOnWindows, async (t) => {
  for (const scope of ["scope: [changed]", "scope: [explain]", ""]) {
    const a = await php(t);
    write(a.root, ".ai/profiles/mine/profile.yaml", `name: mine\ndescription: a project profile.\ndetect: always\n${scope}\n`);
    write(a.root, ".ai/profiles/mine/verify.sh", "#!/usr/bin/env bash\ntouch mine.ran\nexit 0\n", 0o755);
    write(a.root, ".ai/config.yaml", "profiles: [php, mine]\nadapters: [claude, codex]\n");
    commitAll(a.root, "a project profile");
    write(a.root, "README.md", "notes\n");
    const r = await a.run();
    assert.ok(!r.out.includes("no check reads"), `${scope}: ${r.out}`);
    assert.ok(fs.existsSync(path.join(a.root, "mine.ran")), `${scope}: mine did not run: ${r.out}`);
  }
});

test("under verify.full_run: ci, shared code is a narrowed run as today and a markdown change is one line without the header", skipOnWindows, async (t) => {
  let a = await php(t, "verify.full_run: ci\n");
  write(a.root, "routes/web.php", "<?php\n");
  let r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(r.out.includes("verify: scope changed since main@"), r.out);
  assert.ok(r.out.includes("full set left to CI"), r.out);

  a = await php(t, "verify.full_run: ci\n");
  write(a.root, "README.md", "notes\n");
  r = await a.run();
  assertInert(a, r, "README.md");
  assert.ok(!r.out.includes("scope changed since"), r.out);
});

test("a map that names a test for knowledge makes a knowledge change a run of that test", skipOnWindows, async (t) => {
  const a = await php(t);
  write(a.root, "tests/KnowledgeTest.php", "<?php\n");
  write(a.root, ".ai/verify/php.map", ".ai/knowledge/** tests/KnowledgeTest.php\n");
  commitAll(a.root, "a map");
  write(a.root, ".ai/knowledge/x.md", "# x\n");
  const r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);
  // Under verify.full_run: local the run is the full set; the map only keeps the probe from calling the change inert.
  assert.equal(readFile(a.root, "phpunit.log"), "\n");
});

test("a change to the config, an installed profile or a project map is never inert, though no check reads it", skipOnWindows, async (t) => {
  const changes: Array<[string, string]> = [
    [".ai/config.yaml", "profiles: [php]\nadapters: [claude, codex]\n# edited\n"],
    [".ai/profiles/php/profile.yaml", "name: php\n"],
    [".ai/verify/php.map", "docs/** -\n"],
  ];
  for (const [file, body] of changes) {
    const a = await php(t);
    if (file === ".ai/profiles/php/profile.yaml") {
      fs.appendFileSync(path.join(a.root, file), "# edited\n");
    } else {
      write(a.root, file, body);
    }
    write(a.root, "README.md", "notes\n");
    const r = await a.run();
    assert.ok(!r.out.includes("no check reads"), `${file}: ${r.out}`);
    assert.ok(a.ran(), `${file}: ${r.out}`);
  }
});

test("a rename is both its paths: a PHP file moved under docs/, committed or staged, is a run, not one line", skipOnWindows, async (t) => {
  let a = await php(t);
  git(a.root, "checkout", "-q", "-b", "task/move");
  fs.mkdirSync(path.join(a.root, "docs", "examples"), { recursive: true });
  git(a.root, "mv", "app/Foo.php", "docs/examples/Foo.php");
  commitAll(a.root, "move");
  let r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);

  a = await php(t);
  fs.mkdirSync(path.join(a.root, ".ai", "knowledge", "old"), { recursive: true });
  git(a.root, "mv", "app/Foo.php", ".ai/knowledge/old/Foo.php");
  r = await a.run();
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(a.ran(), r.out);
});

test("--rerun alone keeps the probe, and --base under ci keeps the run its own", skipOnWindows, async (t) => {
  let a = await php(t);
  write(a.root, "README.md", "notes\n");
  assertInert(a, await a.run(["--rerun"]), "README.md");

  a = await php(t, "verify.full_run: ci\n");
  write(a.root, "README.md", "notes\n");
  const r = await a.run(["--base", "main"]);
  assert.ok(!r.out.includes("no check reads"), r.out);
  assert.ok(r.out.includes("verify: scope changed since main (--base)"), r.out);
});
