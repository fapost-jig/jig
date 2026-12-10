// The laravel profile is a pure layer over php (profiles/laravel: an `extends: php` and a `checks.tests.command` row, no verify.sh):
// `jig verify` runs php with laravel's rows on php's table, so the php module (core/verify/profiles/php.ts) is what runs a Laravel
// project's checks. These tests hand the module the table a Laravel project's run hands it and look at what it starts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { profileModule } from "../src/core/verify/profile-run.ts";
import type { ProfileInput } from "../src/core/verify/profile-run.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import { php } from "../src/core/verify/profiles/php.ts";
import { tmpDir } from "./helpers.ts";

// php's table with laravel's one override on it: `checks.tests.command: php artisan test`.
const TABLE: MergedRow[] = [
  { role: "tests", field: "command", value: "php artisan test" },
  { role: "tests", field: "narrowed", value: "{selection}" },
  { role: "static", field: "full", value: "analyse --no-progress" },
  { role: "static", field: "narrowed", value: "analyse --no-progress {selection}" },
  { role: "style", field: "full", value: "--test" },
  { role: "style", field: "narrowed", value: "--test {selection}" },
  { role: "manifest", field: "command", value: "composer" },
  { role: "manifest", field: "full", value: "validate --no-check-publish" },
];

function input(over: Partial<ProfileInput> = {}): ProfileInput {
  return { name: "php", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
}

/** A Laravel project: an artisan, a vendor/bin/phpunit that answers its version, and a `php` on a PATH of its own that logs. */
function project(t: { after(fn: () => void): void }): { root: string; log: string; env: Record<string, string | undefined> } {
  const base = tmpDir(t);
  const root = path.join(base, "app");
  const bin = path.join(base, "bin");
  const log = path.join(base, "php.log");
  fs.mkdirSync(path.join(root, "vendor", "bin"), { recursive: true });
  fs.mkdirSync(path.join(root, "tests", "Unit"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, "artisan"), "");
  fs.writeFileSync(path.join(root, "tests", "Unit", "FooTest.php"), "");
  fs.writeFileSync(path.join(root, "vendor", "bin", "phpunit"), '#!/bin/sh\n[ "$1" = --version ] && echo "PHPUnit 11.0.0"\nexit 0\n', { mode: 0o755 });
  // A composer of the machine's (/usr/bin/composer on GitHub's Linux runners) is a php script, so it would run through this
  // php too: its calls are not the tests' and stay out of the log.
  fs.writeFileSync(path.join(bin, "php"), `#!/bin/sh\ncase "$1" in */composer) exit 0 ;; esac\necho "$*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return { root, log, env: { PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin` } };
}

test("laravel runs as php: the registry has no module of its own for the layer", () => {
  assert.equal(profileModule("laravel"), undefined);
  assert.equal(profileModule("php"), php);
});

test("laravel's tests run through artisan, over php's own selection of test files", { skip: process.platform === "win32" }, async (t) => {
  const { root, log, env } = project(t);
  const r = await php(input({ scope: { files: ["tests/Unit/FooTest.php"], base: "", fullRun: "" } }), { root, env, tmpDir: root });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /^php: tests \(phpunit\): pass \(PHPUnit 11\.0\.0, scope: 1 test files\)$/m);
  assert.equal(fs.readFileSync(log, "utf8"), "artisan test tests/Unit/FooTest.php\n");
});

test("an unscoped laravel run hands artisan the whole suite", { skip: process.platform === "win32" }, async (t) => {
  const { root, log, env } = project(t);
  const r = await php(input(), { root, env, tmpDir: root });
  assert.match(r.output, /^php: tests \(phpunit\): pass \(PHPUnit 11\.0\.0\)$/m);
  assert.equal(fs.readFileSync(log, "utf8"), "artisan test\n");
});
