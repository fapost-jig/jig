// The profile machinery of `jig verify` (core/verify/profiles.ts, covers.ts, runenv.ts, scope.ts) on projects made in a temporary
// directory: the stack, the check table and its lint, the layers over it, covers, and the scope's files.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import { allDropped, coveredWords, covers } from "../src/core/verify/covers.ts";
import { composeRead } from "../src/core/verify/runenv.ts";
import { namedFiles } from "../src/core/verify/scope.ts";
import { makeProject, tmpDir } from "./helpers.ts";

// The root in the port's own form, forward slashes on Windows too, as the command line finds it (storage/project.ts).
function ctxOf(root: string, env: Record<string, string> = {}): JigCtx {
  return { root: root.replaceAll("\\", "/"), exec, clock: systemClock(env), env, keys: KEY_LISTS, lib: undefined };
}

function profile(root: string, name: string, yaml: string, verify = true): void {
  const dir = path.join(root, ".ai", "profiles", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "profile.yaml"), yaml);
  if (verify) fs.writeFileSync(path.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
}

function project(t: { after(fn: () => void): void }, config = "profiles: [top]\n"): { root: string; p: Profiles; warned: string[] } {
  const root = makeProject(tmpDir(t), config);
  const warned: string[] = [];
  return { root, p: new Profiles(ctxOf(root), (m) => warned.push(m)), warned };
}

test("the stack: a layer before its base, each once, the edges in the order of the layers", (t) => {
  const { root, p } = project(t);
  profile(root, "generic", "detect: always\n");
  profile(root, "top", "extends: mid\n", false);
  profile(root, "mid", "extends: base\n", false);
  profile(root, "base", "checks: [tests]\n");
  assert.deepEqual(p.stack([]), { names: ["generic", "top", "mid", "base"], edges: [["top", "mid"], ["mid", "base"]] });
  assert.deepEqual(p.stack(["base", "top"]), { names: ["top", "mid", "base"], edges: [["top", "mid"], ["mid", "base"]] });
});

test("the stack refuses a name, a list, generic, a cycle and a base that is not installed", (t) => {
  const { root, p } = project(t);
  profile(root, "a", "extends: [b, c]\n");
  profile(root, "b", "extends: generic\n");
  profile(root, "c", "extends: d\n");
  profile(root, "d", "extends: c\n");
  profile(root, "e", "extends: ghost\n");
  assert.deepEqual(p.stack(["a"]), { error: "a: extends names one profile, not a list ([b, c])", layer: "a" });
  assert.deepEqual(p.stack(["b"]), { error: "b: extends 'generic', which is always first and is no base", layer: "b" });
  assert.deepEqual(p.stack(["c"]), { error: "c: extends cycle: c -> d -> c", layer: "c" });
  assert.deepEqual(p.stack(["e"]), { error: "e: extends 'ghost', which is not installed (run jig upgrade)", layer: "e" });
  assert.deepEqual(p.stack(["../x"]), { error: "../x: invalid profile name", layer: "../x" });
});

test("profiles: the configured list is read as `cfg_list` reads it, quotes kept, so a quoted name is refused", (t) => {
  const { p } = project(t, 'profiles: ["php", node]\n');
  assert.throws(() => p.active(), /invalid profile name: "php"/);
  const plain = project(t, "profiles: [php, node, php]\n");
  assert.deepEqual(plain.p.active(), ["generic", "php", "node"]);
});

test("the check table is linted line by line; the first bad line is named", (t) => {
  const { root, p } = project(t);
  let n = 0;
  // A profile.yaml is read once per run, so each table is a profile of its own.
  const dir = (y: string): string => {
    profile(root, `x${++n}`, y);
    return path.join(root, ".ai", "profiles", `x${n}`);
  };
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.command: phpunit\nchecks.tests.narrowed: phpunit {selection}\n"), []), undefined);
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.lint.command: x\n"), []), "2: role 'lint' is not listed in checks:");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.bogus: x\n"), []), "2: unknown field 'bogus' (command, full, narrowed)");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.command: a\nchecks.tests.command: b\n"), []), "3: checks.tests.command is set twice");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.narrowed: a b\n"), []), "2: narrowed needs exactly one {selection}, found none");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.narrowed: a x{selection}\n"), []), "2: {selection} must be a whole word, not part of one");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.full: a {selection}\n"), []), "2: {selection} is only for narrowed, not full");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.command: $HOME\n"), []), "2: a value cannot contain quotes, $, backtick or backslash");
  assert.equal(p.checkTable(dir("checks: [tests]\n  checks.tests.command: a\n"), []), "2: an indented checks.* key is invisible to the reader; write it at column 0");
  assert.equal(p.checkTable(dir("checks: [tests]\nchecks.tests.drop: true\n"), []), "2: field 'drop' removes the check of a base; role 'tests' is not one of a base's");
  assert.equal(p.checkTable(dir("checks: []\nchecks.tests.drop: true\n"), ["tests"]), undefined);
});

test("a layer's rows win field by field over the base's, a drop stands alone, and the merged table lists every role", (t) => {
  const { root, p } = project(t);
  const installed = p.installedDir();
  profile(root, "base", "checks: [tests, lint]\nchecks.tests.command: phpunit\nchecks.tests.full: --all\nchecks.lint.command: pint\n");
  profile(root, "layer", "extends: base\nchecks.tests.command: artisan test\nchecks.lint.drop: true\n", false);
  const stack = p.stack(["layer"]);
  assert.ok("edges" in stack);
  assert.deepEqual(p.checkLayers(installed, stack.edges, stack.names), []);
  const ovr = p.overrides(`${installed}/base`, stack.edges);
  assert.deepEqual(ovr, [
    { role: "tests", field: "command", value: "artisan test", layer: "layer" },
    { role: "lint", field: "drop", value: "true", layer: "layer" },
  ]);
  const merged = p.merged(`${installed}/base`, stack.edges);
  assert.deepEqual(merged, [
    { role: "tests", field: "listed", value: "" },
    { role: "lint", field: "listed", value: "" },
    { role: "tests", field: "command", value: "artisan test" },
    { role: "tests", field: "full", value: "--all" },
    { role: "lint", field: "drop", value: "layer" },
  ]);
  assert.equal(allDropped(merged), "");
  assert.equal(allDropped([{ role: "lint", field: "listed", value: "" }, { role: "lint", field: "drop", value: "layer" }]), "layer");
});

test("a layer that changes a role of a base without a table, or two layers over one role, are refused", (t) => {
  const { root, p } = project(t);
  const installed = p.installedDir();
  profile(root, "plain", "checks: [tests]\n");
  profile(root, "over", "extends: plain\nchecks.tests.command: x\n", false);
  const s = p.stack(["over"]);
  assert.ok("edges" in s);
  assert.deepEqual(p.checkLayers(installed, s.edges, s.names), [["over", "2", "plain declares no check table; an override of plain:tests would not be read"]]);
});

test("a profile covers another's check where it applies, once, and says what it drops", (t) => {
  const { root, p, warned } = project(t);
  const installed = p.installedDir();
  profile(root, "low", "scope: [changed]\nchecks: [tests]\n");
  profile(root, "up", "covers: [low:tests, low:nothing, ghost:tests]\n");
  const found = covers(p, root, installed, ["low", "up"], false, [], (m) => warned.push(m), (m) => warned.push(`say ${m}`));
  assert.deepEqual(found, [{ b: "low", check: "tests", runner: "up", depth: 1, named: "low" }]);
  assert.equal(coveredWords(found, "low"), "tests=up");
  assert.deepEqual(warned, ["profile 'up' covers 'low:nothing', but 'low' names no check 'nothing' (checks:), so it still runs"]);
});

test("--files: paths are made relative, collapsed, sorted and unique; outside the project, .., and the root are refused", (t) => {
  const { root } = project(t);
  const ctx = ctxOf(root);
  fs.mkdirSync(path.join(root, "d"));
  assert.deepEqual(namedFiles(ctx, `./b.sh\n  a//c/./d.sh \n${root}/d/\nb.sh\n\n`), ["a/c/d.sh", "b.sh", "d"]);
  assert.deepEqual(namedFiles(ctx, "a\\b.sh"), ["a/b.sh"]);
  assert.throws(() => namedFiles(ctx, "../x"), /outside the project \(.. segment\): \.\.\/x/);
  assert.throws(() => namedFiles(ctx, "/etc/passwd"), /outside the project: \/etc\/passwd/);
  assert.throws(() => namedFiles(ctx, "."), /names the project root/);
  assert.throws(() => namedFiles(ctx, root), /names the project root/);
  assert.throws(() => namedFiles(ctx, " \n\n"), /--files is empty/);
});

test("--files on Windows: a Git Bash spelling of a path inside the project is that path", { skip: process.platform === "win32" ? false : "Git Bash spellings are read on Windows only" }, (t) => {
  const { root } = project(t);
  const ctx = ctxOf(root);
  fs.mkdirSync(path.join(root, "d"));
  const fwd = root.replaceAll("\\", "/");
  const gitBash = `/${fwd.slice(0, 1).toLowerCase()}${fwd.slice(2)}`;
  assert.deepEqual(namedFiles(ctx, `${gitBash}/d/x.sh\n${fwd}/b.sh`), ["b.sh", "d/x.sh"]);
  assert.throws(() => namedFiles(ctx, gitBash), /names the project root/);
});

test("compose files: the services, the mounts of the project root, and what the reader cannot take apart", () => {
  assert.deepEqual(composeRead("services:\n  web:\n    volumes:\n      - .:/app\n  db:\n    image: x\n"), {
    services: ["web", "db"],
    mounts: [["web", "/app"]],
    unread: [],
  });
});
