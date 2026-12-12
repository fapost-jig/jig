// `jig verify` on a project `jig init` installed from this checkout, so the stock profiles run as their modules: with no
// toolchain on PATH at all, with a project map that narrows or skips a check, and with an installed profile.yaml that a stock
// profile turned layer left behind. What tests/verify-bash.t.sh held with `run_no_tools`, a stub outside the project, and the
// project's own copy of jig run without a source.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

interface Result {
  code: number;
  out: string;
}

const skipOnWindows = { skip: process.platform === "win32" };

async function jig(cwd: string, argv: readonly string[], env: NodeJS.ProcessEnv): Promise<Result> {
  let out = "";
  const code = await run({
    argv: [...argv],
    env,
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (t) => (out += t), err: (t) => (out += t) },
  });
  return { code, out };
}

/** A repository with one commit and `jig init --profiles <profiles>` from this checkout. */
async function installed(t: { after(fn: () => void): void }, profiles: string): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  const env = cleanEnv({ HOME: root });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  const r = await jig(root, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", profiles], { ...env, PWD: root });
  assert.equal(r.code, 0, r.out);
  return { root, env };
}

/**
 * A PATH of one directory beside the project that holds `git` alone: no development tool is reachable, wherever the machine
 * keeps them (a Linux runner has php and go in /usr/bin, so cutting PATH down to the system directories would not do).
 */
function gitOnly(root: string): string {
  const bin = `${root}-bin`;
  fs.mkdirSync(bin);
  fs.symlinkSync(proc("sh", ["-c", "command -v git"]).stdout.trim(), path.join(bin, "git"));
  return bin;
}

function commitAll(root: string, env: NodeJS.ProcessEnv, message: string): void {
  proc("git", ["add", "-A"], { cwd: root, env });
  proc("git", ["commit", "-q", "-m", message], { cwd: root, env });
}

test("with no toolchain at all every check of a stock profile skips, and a run that checked nothing ends 3", skipOnWindows, async (t) => {
  const cases: ReadonlyArray<readonly [string, readonly string[], readonly string[], ((root: string) => void)?, string?]> = [
    [
      "php",
      ["--profile", "php"],
      [
        "php: tests (phpunit): skip",
        "php: static (phpstan): skip",
        "php: style (pint): skip",
        "php: manifest (composer validate): skip",
        "RESULT php: skip",
        "verify: 1 profiles, 0 pass, 0 fail, 1 skip",
      ],
    ],
    ["go", ["--profile", "go"], ["go: static (go vet): skip", "go: tests (go test): skip", "RESULT go: skip", "verify: 1 profiles, 0 pass, 0 fail, 1 skip"]],
    [
      "node",
      ["--profile", "node"],
      ["node: tests (npm test): skip", "node: lint (npm run lint): skip", "RESULT node: skip", "verify: 1 profiles, 0 pass, 0 fail, 1 skip"],
      (root) => fs.writeFileSync(path.join(root, "package.json"), '{"scripts": {"test": "echo ok", "lint": "echo ok"}}\n'),
    ],
    // laravel is a layer over php: the suite is php's, and it skips as php's does.
    ["laravel", ["--profile", "laravel"], ["php: tests (phpunit): skip (not found in vendor/bin)", "RESULT php: skip"]],
    // The shell profile with no linter and no tests/run.sh, beside generic: before the rule, this answered 0.
    ["generic,shell", ["--profile", "generic,shell"], ["RESULT generic: skip", "RESULT shell: skip"]],
    [
      "dotnet",
      ["--profile", "dotnet"],
      ["dotnet: style (dotnet format): skip (not found on PATH)", "dotnet: tests (dotnet test): skip (not found on PATH)", "RESULT dotnet: skip"],
      (root) => fs.writeFileSync(path.join(root, "App.sln"), ""),
    ],
    // jvm names the check of each build system by the build file the project holds: Gradle's, Maven's, or both when it holds neither.
    [
      "jvm",
      ["--profile", "jvm"],
      ["jvm: tests (gradle check): skip (no build.gradle(.kts) or settings.gradle(.kts) at the repository root)", "jvm: tests (mvn test): skip (no pom.xml at the repository root)"],
      undefined,
      "jvm, no build file",
    ],
    ["jvm", ["--profile", "jvm"], ["jvm: tests (gradle check): skip (gradlew not found and gradle not found on PATH)"], (root) => fs.writeFileSync(path.join(root, "build.gradle.kts"), ""), "jvm, a Gradle build"],
    ["jvm", ["--profile", "jvm"], ["jvm: tests (mvn test): skip (mvnw not found and mvn not found on PATH)"], (root) => fs.writeFileSync(path.join(root, "pom.xml"), ""), "jvm, a Maven reactor"],
  ];
  for (const [profiles, args, lines, prepare, label = profiles] of cases) {
    const { root, env } = await installed(t, profiles);
    prepare?.(root);
    const bin = gitOnly(root);
    const r = await jig(root, ["verify", ...args], { ...env, PATH: bin });
    assert.equal(r.code, 3, `${label}: ${r.out}`);
    for (const line of lines) assert.ok(r.out.includes(line), `${label}: no "${line}" in:\n${r.out}`);
    assert.ok(r.out.includes("verify: nothing was checked, so this is not a pass"), `${label}: ${r.out}`);
  }
});

test("with no toolchain but the project's own vendor/bin/phpunit, php's tests run and pass", skipOnWindows, async (t) => {
  const { root, env } = await installed(t, "php");
  fs.mkdirSync(path.join(root, "vendor", "bin"), { recursive: true });
  // sh, not `env bash`: the PATH below holds no bash.
  fs.writeFileSync(path.join(root, "vendor", "bin", "phpunit"), '#!/bin/sh\necho "OK (0 tests)"\nexit 0\n', { mode: 0o755 });
  const r = await jig(root, ["verify", "--profile", "php"], { ...env, PATH: gitOnly(root) });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("php: tests (phpunit): pass"), r.out);
  assert.ok(r.out.includes("RESULT php: pass"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 1 pass, 0 fail, 0 skip"), r.out);
});

test("--changed reads the project's map: rust narrows to the crate the map names", skipOnWindows, async (t) => {
  const { root, env } = await installed(t, "rust");
  const files: Record<string, string> = {
    "Cargo.toml": '[workspace]\nmembers = ["crates/a", "crates/b"]\n',
    "crates/a/Cargo.toml": '[package]\nname = "crate-a"\nversion = "0.1.0"\n',
    "crates/a/src/lib.rs": "pub fn a() {}\n",
    "crates/b/Cargo.toml": '[package]\nname = "crate-b"\nversion = "0.1.0"\n',
    "crates/b/src/lib.rs": "pub fn b() {}\n",
    ".ai/verify/rust.map": "crates/a/src/lib.rs crate-b\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  commitAll(root, env, "workspace");
  fs.appendFileSync(path.join(root, "crates/a/src/lib.rs"), "pub fn a2() {}\n");
  // The stub lives outside the repository, so it is never one of the changed files.
  const bin = `${root}-stub`;
  const log = path.join(root, "cargo.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "cargo"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$1 $2" in "fmt --version") echo "rustfmt 1.7.0-stable"; exit 0 ;; "clippy --version") echo "clippy 0.1.77"; exit 0 ;; esac\n[ "$1" = --version ] && echo "cargo 1.77.0"\nexit 0\n`,
    { mode: 0o755 },
  );
  const r = await jig(root, ["verify", "--changed", "--profile", "rust"], { ...env, PATH: `${bin}${path.delimiter}${env["PATH"] ?? ""}` });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT rust: pass"), r.out);
  assert.ok(r.out.includes("map .ai/verify/rust.map"), r.out);
  assert.ok(r.out.includes("scope: crates crate-b"), r.out);
  assert.ok(fs.readFileSync(log, "utf8").includes("test -p crate-b"), fs.readFileSync(log, "utf8"));
});

test("--changed reads the project's map: swift skips both checks when the map says only documentation changed", skipOnWindows, async (t) => {
  const { root, env } = await installed(t, "swift");
  const files: Record<string, string> = {
    "Package.swift": "// swift-tools-version:5.9\n",
    "Sources/App/main.swift": 'print("hi")\n',
    ".ai/verify/swift.map": "docs/*.md -\n",
    "docs/guide.md": "# guide\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  commitAll(root, env, "package");
  fs.appendFileSync(path.join(root, "docs/guide.md"), "# guide, updated\n");
  const bin = `${root}-stub`;
  const log = path.join(root, "swift.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "swift"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n[ "$1" = --version ] && echo "Swift version 5.9"\nexit 0\n`, { mode: 0o755 });
  const r = await jig(root, ["verify", "--changed", "--profile", "swift"], { ...env, PATH: `${bin}${path.delimiter}${env["PATH"] ?? ""}` });
  // Every check skipped for a scope reason: the third state, not the "install the project's tools" refusal.
  assert.equal(r.code, 0, r.out);
  for (const line of [
    "map .ai/verify/swift.map",
    "swift: build (swift build): skip (scope: only documentation changed)",
    "swift: tests (swift test): skip (scope: only documentation changed)",
    "RESULT swift: skip",
    "verify: every check in scope skipped",
  ]) {
    assert.ok(r.out.includes(line), `no "${line}" in:\n${r.out}`);
  }
  assert.ok(!r.out.includes("install the project's tools"), r.out);
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  assert.ok(!calls.includes("build") && !calls.includes("test"), calls);
});

test("run without a framework source, a placed profile with neither a verify.sh nor an extends fails loudly", async (t) => {
  const { root } = await installed(t, "laravel");
  // An edited profile.yaml kept from before laravel became a layer over php.
  fs.rmSync(path.join(root, ".ai", "profiles", "laravel", "verify.sh"), { force: true });
  fs.writeFileSync(
    path.join(root, ".ai", "profiles", "laravel", "profile.yaml"),
    "name: laravel\ndescription: edited.\ndetect: [artisan]\nrequires: [php]\nscope: [changed]\n",
  );
  fs.writeFileSync(path.join(root, "artisan"), "");
  const noDocker: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.reject(new Error("no environment here")) };
  let out = "";
  // No `lib` and no JIG_SOURCE: the project's own copy of jig, with no source at hand to read the stock profile from.
  const code = await cmdVerify({
    ctx: { root, exec, clock: systemClock({}), env: { HOME: root, PATH: process.env["PATH"] }, keys: KEY_LISTS, lib: undefined },
    args: [],
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: noDocker,
    pending: (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] }),
  });
  assert.equal(code, 1, out);
  assert.ok(out.includes("FAIL laravel: a profile jig installed, with neither a verify.sh nor an extends, so its checks run nowhere"), out);
  assert.ok(!out.includes("SKIP laravel: no verify.sh"), out);
});
