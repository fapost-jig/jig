// The plan (`--explain`) of the stock profile modules: it never starts a project's tools, and the go and node plans name a
// possible full run unless CI runs the full set. The modules are run as `jig verify` runs them: the real check table of the
// shipped profile.yaml, a project directory of the test's own, and a PATH of stubs that record any call and fail.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): test_verify_explain_* — they ran each profile's verify.sh.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table (the tables) and adr-20261210-parity-is-retired-after-its-last-run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import type { ProfileHost, ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import { profileModules } from "../src/core/verify/profiles/index.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const skipOnWindows = { skip: process.platform === "win32" ? "the stub tools are POSIX scripts" : false };

type T = { after(fn: () => void): void };

function write(root: string, rel: string, text: string, mode?: number): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text, mode === undefined ? {} : { mode });
}

interface World {
  readonly root: string;
  readonly bin: string;
  readonly called: string;
}

/** A project directory and a `fake-bin` whose every program records its name in `called` and exits 98. */
function world(t: T, tools: readonly string[], projectTools: readonly string[] = []): World {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "fake-bin");
  const called = path.join(base, "tool-called");
  const stub = (name: string): string => `#!/bin/sh\nprintf '%s\\n' '${name}' >> '${called}'\nexit 98\n`;
  fs.mkdirSync(root);
  for (const tool of tools) write(bin, tool, stub(tool), 0o755);
  for (const rel of projectTools) write(root, rel, stub(path.basename(rel)), 0o755);
  return { root, bin, called };
}

/** The table of the shipped profile `name`, as `jig verify` hands it to the module. */
function table(name: string): ProfileInput["checks"] {
  const ctx = { root: repoRoot, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {}).merged(path.join(repoRoot, "profiles", name), []);
}

function plan(w: World, name: string, files: readonly string[], fullRun = ""): Promise<ProfileResult> {
  const mod = profileModules(name);
  assert.ok(mod !== undefined, `no module for ${name}`);
  const input: ProfileInput = { name, dir: "", explain: true, scope: { files, base: "", fullRun }, mapped: undefined, covered: "", checks: table(name), streams: "merged" };
  const host: ProfileHost = { root: w.root, env: { PATH: `${w.bin}:/usr/bin:/bin`, HOME: w.root }, tmpDir: w.root };
  return mod(input, host);
}

test("the plan of every shipped profile starts no tool of the project", skipOnWindows, async (t) => {
  const w = world(
    t,
    ["go", "cargo", "swift", "dart", "flutter", "dotnet", "gradle", "mvn", "php", "composer", "bundle", "npm", "pnpm", "yarn", "bun", "shellcheck", "poetry"],
    ["vendor/bin/phpunit", "vendor/bin/phpstan", "vendor/bin/pint", ".venv/bin/ruff", ".venv/bin/mypy", ".venv/bin/pytest", "node_modules/.bin/jest", "node_modules/.bin/eslint", "tests/run.sh"],
  );
  write(w.root, "package.json", '{"scripts":{"test":"jest","lint":"eslint .","typecheck":"tsc"},"devDependencies":{"jest":"*"}}\n');
  write(w.root, "Gemfile.lock", "    rubocop (1.0)\n    rspec-core (1.0)\n");
  write(w.root, "pom.xml", "<project/>\n");
  write(w.root, "build.gradle", "plugins {}\n");
  write(w.root, "Cargo.toml", '[package]\nname = "sample"\n');
  write(w.root, "go.mod", "module example.com/sample\n");
  write(w.root, "pubspec.yaml", "name: sample\n");
  write(w.root, "artisan", "<?php\n");
  write(w.root, "sample.go", "package sample\n");
  for (const name of ["dart", "dotnet", "generic", "go", "jvm", "node", "php", "python", "ruby", "rust", "shell", "swift"]) {
    const r = await plan(w, name, ["sample.go"]);
    assert.equal(r.code, 0, `${name}: ${r.output}`);
    assert.ok(r.output.includes(`PLAN ${name}:`), `${name}: ${r.output}`);
    assert.ok(!fs.existsSync(w.called), `${name} started a tool: ${fs.existsSync(w.called) ? fs.readFileSync(w.called, "utf8") : ""}`);
  }
});

test("go's and jest's plans name a possible full run, and say nothing of it when CI runs the full set", skipOnWindows, async (t) => {
  const w = world(t, ["go", "npm"], ["node_modules/.bin/jest"]);
  write(w.root, "go.mod", "module example.com/sample\n");
  write(w.root, "pkg/sample.go", "package pkg\n");
  write(w.root, "package.json", '{"scripts":{"test":"jest"},"devDependencies":{"jest":"*"}}\n');
  write(w.root, "source.js", "export const answer = 42;\n");

  let r = await plan(w, "go", ["pkg/sample.go"]);
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("PLAN go: static (go vet): filtered"), r.output);
  assert.ok(r.output.includes("PLAN go: tests (go test): conditional"), r.output);
  assert.ok(r.output.includes("full set possible"), r.output);
  r = await plan(w, "node", ["source.js"]);
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("PLAN node: tests (npm test): conditional"), r.output);
  assert.ok(r.output.includes("full set possible"), r.output);

  r = await plan(w, "go", ["pkg/sample.go"], "ci");
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("PLAN go: static (go vet): filtered"), r.output);
  assert.ok(r.output.includes("PLAN go: tests (go test): conditional"), r.output);
  assert.ok(!r.output.includes("full set possible"), r.output);
  r = await plan(w, "node", ["source.js"], "ci");
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("PLAN node: tests (npm test): conditional"), r.output);
  assert.ok(!r.output.includes("full set possible"), r.output);
  assert.ok(!fs.existsSync(w.called), "a plan started a tool");
});
