// The php module (core/verify/profiles/php.ts) against stub phpunit, phpstan and pint in vendor/bin and a `composer` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { php } from "../src/core/verify/profiles/php.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "tests", field: "narrowed", value: "{selection}" },
  { role: "static", field: "full", value: "analyse --no-progress" },
  { role: "static", field: "narrowed", value: "analyse --no-progress {selection}" },
  { role: "style", field: "full", value: "--test" },
  { role: "style", field: "narrowed", value: "--test {selection}" },
  { role: "manifest", field: "command", value: "composer" },
  { role: "manifest", field: "full", value: "validate --no-check-publish" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

/** A project with files, vendor/bin tools and a `bin/composer` that answer `--version` and log every other call; `tools` false leaves vendor/bin out. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>, tools = true): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(path.join(root, "vendor/bin"), { recursive: true });
  fs.mkdirSync(bin);
  const stub = (dir: string, name: string, version: string, logged: string): void =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\ncase "$*" in *--version) echo "${version}"; exit 0 ;; esac\necho "${logged} $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  stub(bin, "composer", "Composer 2.7.0", "composer");
  if (tools) {
    stub(path.join(root, "vendor/bin"), "phpunit", "PHPUnit 11.0", "phpunit");
    stub(path.join(root, "vendor/bin"), "phpstan", "PHPStan 1.10", "phpstan");
    stub(path.join(root, "vendor/bin"), "pint", "Pint 1.13", "pint");
  }
  for (const [rel, text] of Object.entries({ "composer.json": "{}\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withComposer = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "php", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return php(input, { root: p.root, env: { PATH: withComposer ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a narrowed run tests the file named after the module, analyses and style-checks the changed file", skipOnWindows, async (t) => {
  const p = project(t, { "src/User.php": "", "tests/Unit/UserTest.php": "" });
  const r = await run(p, { scope: changed("src/User.php") });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    "php: tests (phpunit): pass (PHPUnit 11.0, scope: 1 test files)\n" +
      "php: static (phpstan): pass (PHPStan 1.10, scope: 1 files)\n" +
      "php: style (pint): pass (Pint 1.13, scope: 1 files)\n" +
      "php: manifest (composer validate): skip (scope: composer.json/composer.lock not changed)\n",
  );
  assert.deepEqual(calls(p), ["phpunit tests/Unit/UserTest.php", "phpstan analyse --no-progress src/User.php", "pint --test src/User.php"]);
});

test("a module with no test named after it runs the full set, and says why", skipOnWindows, async (t) => {
  const p = project(t, { "src/Mailer.php": "" });
  const r = await run(p, { scope: changed("src/Mailer.php") });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /^php: tests \(phpunit\): pass \(PHPUnit 11\.0, scope: no test is named after src\/Mailer\.php, ran full set\)\n/);
  assert.equal(calls(p)[0], "phpunit "); // the stub logs its (empty) argument list after the name
});

test("without vendor/bin tools and composer every check skips and the run ends 2", skipOnWindows, async (t) => {
  const p = project(t, {}, false);
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(
    r.output,
    "php: tests (phpunit): skip (not found in vendor/bin)\nphp: static (phpstan): skip (not found in vendor/bin)\nphp: style (pint): skip (not found in vendor/bin)\nphp: manifest (composer validate): skip (composer not found in PATH)\n",
  );
});

test("a plan names the test files, the .php files to analyse and that composer.json did not change", skipOnWindows, async (t) => {
  const p = project(t, { "src/User.php": "", "tests/Unit/UserTest.php": "" });
  const r = await run(p, { explain: true, scope: changed("src/User.php") });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    "PLAN php: tests (phpunit): filtered (test files: tests/Unit/UserTest.php)\n" +
      "PLAN php: static (phpstan): filtered (changed .php files: src/User.php)\n" +
      "PLAN php: style (pint): filtered (changed .php files: src/User.php)\n" +
      "PLAN php: manifest (composer validate): skip (composer.json/composer.lock not changed)\n",
  );
});
