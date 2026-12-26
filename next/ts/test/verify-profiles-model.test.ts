// The profile model of `jig verify` (core/verify/profiles.ts) on profiles written in a temporary directory: how a profile.yaml
// is read, the stack `extends` makes and the refusals of it, the stock-or-project clash, the check table and its lint, the
// layers over it (lint, overrides, merged rows, pure layers whose tests run in a profile), detection, `requires`, valid names.
// Moved from tests/profiles.t.sh (task bash-tests-to-ts-6); the bash functions it tested are in scripts/lib/profiles.sh.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table, adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack,
// adr-20261118-a-layer-overrides-its-bases-checks-by-role.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { Profiles, validName } from "../src/core/verify/profiles.ts";
import type { Edge } from "../src/core/verify/profiles.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { makeProject, repoRoot, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

function ctxOf(root: string, lib?: string): JigCtx {
  return { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib };
}

/** A project directory (no git: nothing here reads it) with its `.ai/config.yaml`, and a Profiles that collects warnings. */
function scene(t: T, config = ""): { root: string; warned: string[]; mk: () => Profiles } {
  const root = paths.fromOs(tmpDir(t));
  fs.mkdirSync(paths.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(paths.join(root, ".ai", "config.yaml"), config);
  const warned: string[] = [];
  // A Profiles reads a profile.yaml once; a scenario that rewrites one asks for a new reader.
  return { root, warned, mk: () => new Profiles(ctxOf(root, paths.join(repoRoot, "scripts", "lib")), (m) => warned.push(m)) };
}

/** `_stack_profile` / `_lp`: `<root>/<name>/profile.yaml` of `name: <name>` and the lines; `verify` gives it a verify.sh. */
function prof(root: string, name: string, lines: readonly string[] = [], verify = false): string {
  const dir = paths.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(paths.join(dir, "profile.yaml"), [`name: ${name}`, ...lines].map((l) => `${l}\n`).join(""));
  if (verify) fs.writeFileSync(paths.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
  return dir;
}

const installedOf = (root: string): string => paths.join(root, ".ai", "profiles");
const tab = (rows: ReadonlyArray<{ role: string; field: string; value: string }>): string[][] => rows.map((r) => [r.role, r.field, r.value]);
const e = (...pairs: Array<[string, string]>): Edge[] => pairs;

// --- profile.yaml and its lists -------------------------------------------------------------------------------------

test("getV reads a scalar, a comment is cut, the first line wins, an absent key and a missing profile.yaml answer nothing", (t) => {
  const { root, mk } = scene(t);
  const p = mk();
  const fx = paths.join(root, "fx");
  fs.mkdirSync(fx);
  fs.writeFileSync(
    paths.join(fx, "profile.yaml"),
    "name: fixture   # a comment\nspaced:    two words   \nhash: a#b\nempty:\ntwice: first\ntwice: second\ncrlf: value\r\ndetect: [composer.json, \"src/**/*.php\"]\n indented: no\nlast: no newline",
  );
  const now: Record<string, string> = {};
  for (const key of ["name", "spaced", "hash", "empty", "twice", "crlf", "detect", "indented", "last", "absent"]) now[key] = p.get(fx, key);
  assert.deepEqual(now, {
    name: "fixture",
    spaced: "two words",
    hash: "a",
    empty: "",
    twice: "first",
    crlf: "value",
    detect: '[composer.json, "src/**/*.php"]',
    indented: "",
    last: "no newline",
    absent: "",
  });
  assert.equal(p.getV(fx, "name"), "fixture");
  assert.equal(p.getV(fx, "absent"), "", "an absent key in a profile that exists is empty");
  assert.equal(p.getV(paths.join(root, "none"), "name"), undefined, "no profile.yaml is not an empty key");
  assert.equal(p.get(paths.join(root, "does-not-exist"), "name"), "");
  // the real generic profile, as shipped
  assert.equal(p.get(paths.join(repoRoot, "profiles", "generic"), "detect"), "always");
  prof(root, "described", ["description: A test fixture profile.", "detect: always"]);
  assert.equal(p.get(paths.join(root, "described"), "description"), "A test fixture profile.");
});

test("listLines: the items of an inline list, trimmed, one pair of quotes off, empty ones dropped; a scalar has none", (t) => {
  const { root, mk } = scene(t);
  const fx = paths.join(root, "fx");
  fs.mkdirSync(fx);
  fs.writeFileSync(
    paths.join(fx, "profile.yaml"),
    'plain: [a, b, c]\ntight: [a,b]\nquoted: ["src/**/*.php", "a b" , c]   # globs\nholes: [a,, b, ]\nnone: []\nscalar: always\nhalf: "a, b"\nlone: ["]\n',
  );
  const p = mk();
  const now: Record<string, string[]> = {};
  for (const key of ["plain", "tight", "quoted", "holes", "none", "scalar", "half", "lone", "absent"]) now[key] = p.listLines(fx, key);
  assert.deepEqual(now, {
    plain: ["a", "b", "c"],
    tight: ["a", "b"],
    quoted: ["src/**/*.php", "a b", "c"],
    holes: ["a", "b"],
    none: [],
    scalar: [],
    half: [],
    lone: ['"'],
    absent: [],
  });
  assert.deepEqual(p.listLines(paths.join(root, "none"), "plain"), []);
});

test("a detect glob: ** collapses to one *, so a glob names a path at any depth; nothing in .ai, node_modules or vendor counts", (t) => {
  const { root, mk } = scene(t);
  for (const f of ["src/deep/x.php", "scripts/x.sh", "a/b/c", "plain.json", "a/xb", "node_modules/pkg/y.js", ".ai/profiles/z.txt"]) {
    fs.mkdirSync(path.dirname(paths.join(root, f)), { recursive: true });
    fs.writeFileSync(paths.join(root, f), "");
  }
  const p = mk();
  assert.equal(p.globMatches("src/**/*.php"), true);
  assert.equal(p.globMatches("**/*.sh"), true);
  assert.equal(p.globMatches("a/**"), true);
  assert.equal(p.globMatches("plain.json"), true);
  assert.equal(p.globMatches("a/***/b"), true, "a/***/b is a/*b: a/xb");
  assert.equal(p.globMatches("src/**/*.rb"), false);
  assert.equal(p.globMatches("**/*.js"), false, "node_modules is not looked into");
  assert.equal(p.globMatches("**/z.txt"), false, ".ai is not looked into");
});

// --- the configured list, detection, requires, names ---------------------------------------------------------------------

test("active: generic first, the configured profiles after it, duplicates dropped; an empty list is generic alone", (t) => {
  assert.deepEqual(scene(t, "profiles: []\n").mk().active(), ["generic"]);
  assert.deepEqual(scene(t, "profiles: [php, generic, php, laravel]\n").mk().active(), ["generic", "php", "laravel"]);
  assert.throws(() => scene(t, "profiles: [.., generic]\n").mk().active(), /invalid profile name: \.\./);
});

test("the stack of the configured list, with nothing that extends, is the list; a base reached through extends is in it", (t) => {
  assert.deepEqual(scene(t, "profiles: [php, generic, laravel]\n").mk().stack([]), { names: ["generic", "php", "laravel"], edges: [] });
  const w = scene(t, "profiles: [warehouse]\n");
  prof(installedOf(w.root), "generic");
  prof(installedOf(w.root), "base");
  prof(installedOf(w.root), "warehouse", ["extends: base"]);
  assert.deepEqual(w.mk().stack([]), { names: ["generic", "warehouse", "base"], edges: [["warehouse", "base"]] });
  const broken = scene(t, "profiles: [warehouse]\n");
  prof(installedOf(broken.root), "warehouse", ["extends: missing"]);
  assert.ok("error" in broken.mk().stack([]), "a stack that does not resolve reaches nothing knowable");
});

test("detect: generic alone in an empty project; composer.json is php, artisan is laravel and php comes by extends, go.mod is go, package.json is node, Package.swift is swift", (t) => {
  const profiles = paths.join(repoRoot, "profiles");
  const touch = (root: string, rel: string, text = ""): void => {
    fs.mkdirSync(path.dirname(paths.join(root, rel)), { recursive: true });
    fs.writeFileSync(paths.join(root, rel), text);
  };
  const empty = scene(t);
  assert.deepEqual(empty.mk().detect(profiles), ["generic"]);
  // bash's `profiles_detect` with no argument reads the source's profiles; the port is handed that directory
  assert.equal(empty.mk().sourceDir(), profiles);
  assert.deepEqual(empty.mk().detect(empty.mk().sourceDir()), ["generic"]);
  assert.deepEqual(empty.mk().detect(""), ["generic"], "no profiles directory: only generic");

  const php = scene(t);
  touch(php.root, "composer.json", "{}\n");
  assert.deepEqual(php.mk().detect(profiles), ["generic", "php"]);

  const both = scene(t);
  touch(both.root, "composer.json", "{}\n");
  touch(both.root, "artisan");
  assert.deepEqual(both.mk().detect(profiles), ["generic", "laravel", "php"], "one name each, in name order");

  const artisan = scene(t);
  touch(artisan.root, "artisan");
  assert.deepEqual(artisan.mk().detect(profiles), ["generic", "laravel"], "detection names only what matched");
  const stack = artisan.mk().stack(["generic", "laravel"], profiles);
  assert.ok("names" in stack);
  assert.deepEqual(stack.names, ["generic", "laravel", "php"], "php comes in when the stack is resolved");

  const go = scene(t);
  touch(go.root, "go.mod", "module example.com/x\n");
  assert.deepEqual(go.mk().detect(profiles), ["generic", "go"]);

  const node = scene(t);
  touch(node.root, "package.json", "{}\n");
  assert.deepEqual(node.mk().detect(profiles), ["generic", "node"]);

  const swift = scene(t);
  touch(swift.root, "Package.swift", "// swift-tools-version:5.9\n");
  assert.deepEqual(swift.mk().detect(profiles), ["generic", "swift"]);

  const shell = scene(t);
  touch(shell.root, "scripts/x.sh", "#!/usr/bin/env bash\necho hi\n");
  assert.ok(shell.mk().detect(profiles).includes("shell"));
});

test("detect adds what a detected profile requires, until a pass adds nothing", (t) => {
  const { root, mk } = scene(t);
  const src = paths.join(root, "src");
  prof(src, "generic", ["detect: always"]);
  prof(src, "a", ["detect: always", "requires: [b]"]);
  prof(src, "b", ["detect: [nothing.here]", "requires: [c]"]);
  prof(src, "c", ["detect: [nothing.here]"]);
  assert.deepEqual(mk().detect(src), ["generic", "a", "b", "c"]);
});

test("checkRequires warns once for a requirement the stack lacks and is silent when it is there", (t) => {
  const lacking = scene(t, "profiles: [laravel]\n");
  prof(installedOf(lacking.root), "laravel", ["detect: [artisan]", "requires: [php]"]);
  lacking.mk().checkRequires();
  assert.deepEqual(lacking.warned, ["profile 'laravel' requires 'php', which is not active"]);

  const there = scene(t, "profiles: [laravel, php]\n");
  prof(installedOf(there.root), "laravel", ["detect: [artisan]", "requires: [php]"]);
  prof(installedOf(there.root), "php", ["detect: [composer.json]"]);
  there.mk().checkRequires();
  assert.deepEqual(there.warned, []);
});

test("a profile name is a letter or digit, then letters, digits, _ and -; dir refuses anything else", (t) => {
  for (const name of ["generic", "php", "go-lang", "node_modules", "a", "X9"]) assert.equal(validName(name), true, name);
  for (const name of ["..", "../x", ".hidden", ".", "a b", ""]) assert.equal(validName(name), false, `[${name}]`);
  const { mk } = scene(t);
  const p = mk();
  const src = paths.join(repoRoot, "profiles");
  assert.equal(p.dir(src, "generic"), `${src}/generic`);
  for (const bad of ["..", "../x", ".hidden", "a b", ""]) assert.throws(() => p.dir(src, bad), /invalid profile name/, `[${bad}]`);
});

test("the installed profiles are the project's .ai/profiles; the source's are the profiles of the framework this jig runs from", (t) => {
  const { root, mk } = scene(t);
  assert.equal(mk().installedDir(), `${root}/.ai/profiles`);
  assert.equal(mk().sourceDir(), paths.join(repoRoot, "profiles"));
  assert.equal(new Profiles(ctxOf(root), () => undefined).sourceDir(), "", "no framework to read from");
});

// --- the stack ------------------------------------------------------------------------------------------------------------

/** A source's profiles (generic, php, laravel over php) the stack scenarios read from `--stock-root`. */
function stockSource(root: string): string {
  const src = paths.join(root, "src", "profiles");
  prof(src, "generic");
  prof(src, "php");
  prof(src, "laravel", ["extends: php"]);
  return src;
}

test("the stack puts a layer before its base wherever it is listed, brings a base alone, and a shared base waits for every layer", (t) => {
  const { root, mk } = scene(t);
  const src = stockSource(root);
  prof(src, "a", ["extends: laravel"]);
  prof(src, "b", ["extends: laravel"]);
  prof(src, "node");
  const names = (list: string[]): string[] | undefined => {
    const s = mk().stack(list, src);
    return "names" in s ? s.names : undefined;
  };
  assert.deepEqual(names(["generic", "laravel", "php"]), ["generic", "laravel", "php"]);
  assert.deepEqual(names(["generic", "php", "laravel"]), ["generic", "laravel", "php"], "listed after its base, still first");
  assert.deepEqual(names(["php", "laravel"]), ["laravel", "php"], "only what was asked for: no generic of its own");
  assert.deepEqual(names(["generic", "laravel"]), ["generic", "laravel", "php"], "a layer alone brings its base");
  assert.deepEqual(names(["generic", "a", "b"]), ["generic", "a", "b", "laravel", "php"]);
  assert.deepEqual(names(["generic", "node", "php", "node"]), ["generic", "node", "php"], "no extends keeps the list");
  assert.deepEqual(mk().stack(["generic", "a"], src), { names: ["generic", "a", "laravel", "php"], edges: [["a", "laravel"], ["laravel", "php"]] }, "the edges name each layer and its base");
});

test("the stack defaults to generic and the configured profiles", (t) => {
  const { root, mk } = scene(t, "profiles: [top]\n");
  prof(installedOf(root), "top", ["extends: base"]);
  prof(installedOf(root), "base");
  assert.deepEqual(mk().stack([], paths.join(root, "src", "profiles")), { names: ["generic", "top", "base"], edges: [["top", "base"]] });
});

test("a stock layer's extends is read from the stock root, not from an installed copy older than the release that added it", (t) => {
  const { root, mk } = scene(t);
  const src = stockSource(root);
  prof(installedOf(root), "laravel");
  fs.cpSync(paths.join(src, "php"), paths.join(installedOf(root), "php"), { recursive: true });
  fs.writeFileSync(paths.join(root, ".ai", "manifest"), "jig.version: 0\n---\nabc .ai/profiles/laravel/profile.yaml\nabc .ai/profiles/php/profile.yaml\n");
  const s = mk().stack(["generic", "laravel"], src);
  assert.ok("names" in s);
  assert.deepEqual(s.names, ["generic", "laravel", "php"]);
});

test("a base that is missing names the layer and the base; against a source it says it is not shipped either", (t) => {
  const { root, mk } = scene(t);
  prof(installedOf(root), "generic");
  prof(installedOf(root), "top", ["extends: ghost"]);
  assert.deepEqual(mk().stack(["top"]), { error: "top: extends 'ghost', which is not installed (run jig upgrade)", layer: "top" });
  assert.deepEqual(mk().stack(["top"], paths.join(root, "src", "profiles")), {
    error: "top: extends 'ghost', which is neither shipped with jig nor in .ai/profiles",
    layer: "top",
  });
});

test("an extends cycle, a profile that extends itself, a list, generic and a bad name are each refused by name", (t) => {
  const { root, mk } = scene(t);
  const inst = installedOf(root);
  prof(inst, "a", ["extends: b"]);
  prof(inst, "b", ["extends: a"]);
  prof(inst, "self", ["extends: self"]);
  prof(inst, "lst", ["extends: [b, c]"]);
  prof(inst, "gen", ["extends: generic"]);
  prof(inst, "bad", ["extends: ../x"]);
  const err = (name: string): string => {
    const s = mk().stack([name]);
    assert.ok("error" in s, name);
    return s.error;
  };
  assert.equal(err("a"), "a: extends cycle: a -> b -> a");
  assert.equal(err("self"), "self: extends cycle: self -> self");
  assert.equal(err("lst"), "lst: extends names one profile, not a list ([b, c])");
  assert.equal(err("gen"), "gen: extends 'generic', which is always first and is no base");
  assert.equal(err("bad"), "bad: extends '../x' is not a profile name");
});

test("an invalid listed name is an error the caller reads, not a death", (t) => {
  const s = scene(t, "profiles: [..]\n").mk().stack([]);
  assert.deepEqual(s, { error: "..: invalid profile name", layer: ".." });
});

// --- stock and project profiles ----------------------------------------------------------------------------------------

test("a project's own profile under a stock name clashes, whether the manifest tracks stock files (copy) or not (link); a layer's base too", (t) => {
  // The project wrote its own `php`; the manifest does not track it.
  const copy = scene(t);
  const src = stockSource(copy.root);
  prof(installedOf(copy.root), "php", ["detect: [mine.txt]"]);
  fs.writeFileSync(paths.join(copy.root, ".ai", "manifest"), "jig.version: 0\n---\n");
  const clash = copy.mk().stack(["generic", "php"], src);
  assert.ok("error" in clash);
  assert.equal(clash.layer, "php");
  assert.match(clash.error, /^php: profile '\.ai\/profiles\/php' is the project's own, but 'php' is a stock profile; rename the project's \(and its extends: lines\)/);

  // Link mode: the manifest body is empty, the stock ones are symlinks; a real directory is the project's.
  const link = scene(t);
  const lsrc = stockSource(link.root);
  prof(installedOf(link.root), "php", ["detect: [mine.txt]"]);
  fs.writeFileSync(paths.join(link.root, ".ai", "manifest"), "jig.version: 0\njig.mode: link\n---\n");
  const lclash = link.mk().stack(["generic", "php"], lsrc);
  assert.ok("error" in lclash);
  assert.match(lclash.error, /is the project's own, but 'php' is a stock profile/);

  // The clashing base of a layer is named.
  const layer = scene(t);
  const lysrc = stockSource(layer.root);
  prof(installedOf(layer.root), "php", ["detect: [mine.txt]"]);
  prof(installedOf(layer.root), "mine", ["extends: php"]);
  fs.writeFileSync(paths.join(layer.root, ".ai", "manifest"), "jig.version: 0\n---\n");
  const lyclash = layer.mk().stack(["generic", "mine"], lysrc);
  assert.ok("error" in lyclash);
  assert.match(lyclash.error, /'\.ai\/profiles\/php' is the project's own/);
});

test("a stock profile is no clash: a link to the source's, a copy the project edited, a byte-identical interrupted install; only the stack is checked", { ...noSymlinks }, (t) => {
  const linked = scene(t);
  const lsrc = stockSource(linked.root);
  fs.mkdirSync(installedOf(linked.root), { recursive: true });
  fs.symlinkSync(paths.join(lsrc, "php"), paths.join(installedOf(linked.root), "php"));
  assert.deepEqual(linked.mk().stack(["generic", "php"], lsrc), { names: ["generic", "php"], edges: [] });

  const edited = scene(t);
  const esrc = stockSource(edited.root);
  fs.cpSync(paths.join(esrc, "php"), paths.join(installedOf(edited.root), "php"), { recursive: true });
  fs.appendFileSync(paths.join(installedOf(edited.root), "php", "profile.yaml"), "detect: [edited.txt]\n");
  fs.writeFileSync(paths.join(edited.root, ".ai", "manifest"), "jig.version: 0\n---\nabc .ai/profiles/php/profile.yaml\n");
  assert.deepEqual(edited.mk().stack(["generic", "php"], esrc), { names: ["generic", "php"], edges: [] });

  const identical = scene(t);
  const isrc = stockSource(identical.root);
  fs.cpSync(paths.join(isrc, "php"), paths.join(installedOf(identical.root), "php"), { recursive: true });
  fs.writeFileSync(paths.join(identical.root, ".ai", "manifest"), "jig.version: 0\n---\n");
  assert.deepEqual(identical.mk().stack(["generic", "php"], isrc), { names: ["generic", "php"], edges: [] }, "an interrupted install, not a clash");

  const own = scene(t);
  const osrc = stockSource(own.root);
  prof(installedOf(own.root), "php", ["detect: [mine.txt]"]);
  fs.writeFileSync(paths.join(own.root, ".ai", "manifest"), "jig.version: 0\n---\n");
  assert.deepEqual(own.mk().stack(["generic"], osrc), { names: ["generic"], edges: [] }, "php is not in the stack");
});

test("a profile is stock when the source has it, the manifest tracks a file of it, or the installed one is a link", { ...noSymlinks }, (t) => {
  const { root, mk } = scene(t);
  const src = paths.join(root, "src", "profiles");
  prof(src, "in-source");
  prof(installedOf(root), "tracked");
  prof(installedOf(root), "mine");
  fs.symlinkSync(paths.join(src, "in-source"), paths.join(installedOf(root), "linked"));
  fs.writeFileSync(paths.join(root, ".ai", "manifest"), "jig.version: 0\n---\nabc .ai/profiles/tracked/profile.yaml\n");
  const p = mk();
  const stock = (n: string): boolean => p["stockIn"](n, src);
  assert.deepEqual(["in-source", "tracked", "linked", "mine"].map(stock), [true, true, true, false]);
});

// --- the check table ---------------------------------------------------------------------------------------------------------

/** The lint of a profile.yaml made of `lines`, each one a profile of its own: a profile.yaml is read once. */
function linter(t: T): (lines: readonly string[], baseRoles?: readonly string[], note?: string) => string | undefined {
  const { root, mk } = scene(t);
  const p = mk();
  let n = 0;
  return (lines, baseRoles = [], note = "") => {
    const dir = paths.join(root, `fx${++n}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(paths.join(dir, "profile.yaml"), lines.map((l) => `${l}\n`).join(""));
    return p.checkTable(dir, baseRoles, note);
  };
}

test("checkTable accepts a good table, a checks list alone, and no profile.yaml", (t) => {
  const lint = linter(t);
  assert.equal(
    lint([
      "checks: [tests, static, manifest]",
      "checks.tests.narrowed: {selection}",
      "checks.static.full: analyse --no-progress   # whole project",
      "checks.static.narrowed: analyse --no-progress {selection}",
      "checks.manifest.command: composer",
      "checks.manifest.full: []",
    ]),
    undefined,
  );
  assert.equal(lint(["checks: [tests]"]), undefined);
  const { root, mk } = scene(t);
  fs.mkdirSync(paths.join(root, "fx"));
  assert.equal(mk().checkTable(paths.join(root, "fx"), []), undefined);
});

test("checkTable names the first bad line: an unlisted role, a bad role, an unknown field, a drop with no base, a missing field", (t) => {
  const lint = linter(t);
  assert.equal(lint(["checks: [tests]", "checks.lint.full: x"]), "2: role 'lint' is not listed in checks:");
  assert.match(lint(["checks: [Tests]", "checks.Tests.full: x"]) ?? "", /role 'Tests' must be/);
  assert.match(lint(["checks: [tests]", "checks..full: x"]) ?? "", /role '' must be/);
  assert.match(lint(["checks: [tests]", "checks.tests.ful: x"]) ?? "", /unknown field 'ful'/);
  assert.match(lint(["checks: [tests]", "checks.tests.drop: true"]) ?? "", /field 'drop' removes the check of a base; role 'tests' is not one of a base's/);
  assert.match(lint(["checks: [tests]", "checks.tests: x"]) ?? "", /the key must be checks\.<role>\.<field>/);
  assert.match(lint(["checks: [tests]", "checks.tests.full: a", "checks.tests.full: b"]) ?? "", /^3: checks\.tests\.full is set twice/);
  assert.match(lint(["checks: [tests]", "  checks.tests.full: a"]) ?? "", /^2: an indented checks\.\* key is invisible/);
  assert.equal(lint(["checks: [tests]", "checks.tests.ful: x", "checks.nope.full: y"]), "2: unknown field 'ful' (command, full, narrowed)", "the first problem only");
});

test("checkTable refuses quotes, $, backtick and backslash; a # starts a comment instead", (t) => {
  const lint = linter(t);
  for (const bad of ['checks.tests.full: "a b"', "checks.tests.full: 'a'", "checks.tests.full: $HOME", "checks.tests.full: `id`", "checks.tests.full: a\\b"]) {
    assert.match(lint(["checks: [tests]", bad]) ?? "", /cannot contain quotes/, bad);
  }
  assert.equal(lint(["checks: [tests]", 'checks.tests.full: a # "quoted" comment']), undefined);
});

test("checkTable: {selection} is for narrowed only, once, as a whole word; an empty value, [] and an inline list are refused", (t) => {
  const lint = linter(t);
  const bad = (line: string): string => lint(["checks: [tests]", line]) ?? "";
  assert.match(bad("checks.tests.narrowed: run"), /narrowed needs exactly one \{selection\}, found none/);
  assert.match(bad("checks.tests.narrowed: {selection} {selection}"), /narrowed has more than one \{selection\}/);
  assert.match(bad("checks.tests.narrowed: --x={selection}"), /\{selection\} must be a whole word/);
  assert.match(bad("checks.tests.full: {selection}"), /\{selection\} is only for narrowed, not full/);
  assert.match(bad("checks.tests.full: --x={selection}"), /\{selection\} is only for narrowed, not full/);
  assert.match(bad("checks.tests.command: {selection}"), /\{selection\} is only for narrowed, not command/);
  assert.match(bad("checks.tests.full:"), /empty value; write \[\] for no words/);
  assert.match(bad("checks.tests.full:   # nothing"), /empty value; write \[\] for no words/);
  assert.match(bad("checks.tests.command: []"), /command cannot be \[\]/);
  assert.match(bad("checks.tests.narrowed: []"), /narrowed needs exactly one/);
  assert.match(bad("checks.tests.full: [a, b]"), /inline lists are not supported/);
});

test("checkTable of a layer: the roles of its bases may be written and dropped; a role in no chain names the chain", (t) => {
  const lint = linter(t);
  assert.equal(lint(["extends: php", "checks.tests.full: --fast", "checks.manifest.drop: true  # not here"], ["tests", "manifest"], "top's chain (php)"), undefined);
  assert.equal(lint(["extends: php", "checks.nope.full: x"], ["tests"], "top's chain (php)"), "2: role 'nope' is in no checks: of top's chain (php)");
  assert.equal(lint(["checks.tests.drop: false"], ["tests"], "n"), "1: drop must be exactly true");
  assert.equal(lint(["checks.tests.drop:"], ["tests"], "n"), "1: drop must be exactly true");
  const together = "2: checks.tests.drop cannot be combined with another field of tests";
  assert.equal(lint(["checks.tests.drop: true", "checks.tests.full: --x"], ["tests"], "n"), together);
  assert.equal(lint(["checks.tests.full: --x", "checks.tests.drop: true"], ["tests"], "n"), together);
  assert.equal(lint(["checks.tests.drop: true", "checks.tests.drop: true"], ["tests"], "n"), "2: checks.tests.drop is set twice");
  assert.equal(
    lint(["checks: [tests]", "checks.tests.drop: true"], ["manifest"], "n"),
    "2: field 'drop' removes the check of a base; role 'tests' is not one of a base's",
    "a layer still cannot drop its own role",
  );
});

test("checkRows: role, field and value as written with the comment and blanks off; with the line number of each; none without a table", (t) => {
  const { root, mk } = scene(t);
  const p = mk();
  const dir = paths.join(root, "fx");
  fs.mkdirSync(dir);
  fs.writeFileSync(
    paths.join(dir, "profile.yaml"),
    "checks: [tests, lint]\nname: x\nchecks.tests.narrowed: {selection}  # tail\nchecks.lint.full: []\nchecks.lint.command:   clippy  \n",
  );
  assert.deepEqual(
    p.checkRows(dir).map((r) => [r.role, r.field, r.value]),
    [["tests", "narrowed", "{selection}"], ["lint", "full", "[]"], ["lint", "command", "clippy"]],
  );
  const lined = paths.join(root, "lined");
  fs.mkdirSync(lined);
  fs.writeFileSync(paths.join(lined, "profile.yaml"), "checks: [tests, lint]\nname: x\nchecks.tests.full: a\n\nchecks.lint.drop: true\n");
  assert.deepEqual(p.checkRows(lined).map((r) => [r.n, r.role, r.field, r.value]), [[3, "tests", "full", "a"], [5, "lint", "drop", "true"]]);
  const bare = paths.join(root, "bare");
  fs.mkdirSync(bare);
  fs.writeFileSync(paths.join(bare, "profile.yaml"), "checks: [tests]\n");
  assert.deepEqual(p.checkRows(bare), []);
});

// --- layers over a check table -----------------------------------------------------------------------------------------------

/** php (tests, manifest; tests narrows), laravel over php with a role of its own, and warehouse, a pure layer, over laravel. */
function layersScene(t: T): { root: string; mk: () => Profiles; lp: (name: string, kind: "verify" | "pure", ...lines: string[]) => string } {
  const s = scene(t);
  const root = paths.join(s.root, "root");
  const lp = (name: string, kind: "verify" | "pure", ...lines: string[]): string => prof(root, name, lines, kind === "verify");
  lp("php", "verify", "checks: [tests, manifest]", "checks.tests.command: phpunit", "checks.tests.narrowed: {selection}", "checks.manifest.command: composer", "checks.manifest.full: validate");
  lp("laravel", "verify", "extends: php", "checks: [lint]", "checks.lint.command: pint", "checks.lint.full: --test");
  lp("warehouse", "pure", "extends: laravel");
  return { root, mk: s.mk, lp };
}
const WH = e(["warehouse", "laravel"], ["laravel", "php"]);

test("checkLayers passes a layer with rows for its chain and names the first problem of a layer with its line", (t) => {
  const ok = layersScene(t);
  fs.appendFileSync(paths.join(ok.root, "warehouse", "profile.yaml"), "checks.lint.full: --dirty\nchecks.tests.full: --x\nchecks.tests.narrowed: --y {selection}\nchecks.manifest.drop: true\n");
  assert.deepEqual(ok.mk().checkLayers(ok.root, WH, ["warehouse", "laravel", "php"]), []);

  const bad = layersScene(t);
  fs.appendFileSync(paths.join(bad.root, "warehouse", "profile.yaml"), "checks.nope.full: x\n");
  assert.deepEqual(bad.mk().checkLayers(bad.root, WH, ["warehouse", "laravel", "php"]), [["warehouse", "3", "role 'nope' is in no checks: of warehouse's chain (laravel, php)"]]);
});

test("checkLayers refuses a checks list on a pure layer, but not an empty one", (t) => {
  const s = layersScene(t);
  fs.appendFileSync(paths.join(s.root, "warehouse", "profile.yaml"), "checks: [tests]\n");
  const found = s.mk().checkLayers(s.root, WH, ["warehouse", "laravel", "php"]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0]?.slice(0, 2), ["warehouse", "3"]);
  assert.match(found[0]?.[2] ?? "", /^a layer with no verify\.sh runs no check of its own, so checks: must be empty/);
  s.lp("warehouse", "pure", "extends: laravel", "checks: []");
  assert.deepEqual(s.mk().checkLayers(s.root, WH, ["warehouse", "laravel", "php"]), []);
});

test("checkLayers refuses a base that reads no table, a narrowed for a check the base never narrows, and two branches changing one role", (t) => {
  const s = layersScene(t);
  s.lp("bare", "verify", "checks: [tests]");
  s.lp("over", "pure", "extends: bare", "checks.tests.full: --x");
  assert.deepEqual(s.mk().checkLayers(s.root, e(["over", "bare"]), ["over", "bare"]), [["over", "3", "bare declares no check table; an override of bare:tests would not be read"]]);

  const nar = layersScene(t);
  fs.appendFileSync(paths.join(nar.root, "warehouse", "profile.yaml"), "checks.manifest.narrowed: {selection}\n");
  assert.deepEqual(nar.mk().checkLayers(nar.root, WH, ["warehouse", "laravel", "php"]), [["warehouse", "3", "php:manifest does not narrow; a narrowed override would never be read"]]);

  const two = layersScene(t);
  two.lp("shop", "pure", "extends: laravel", "checks.lint.full: --a");
  two.lp("depot", "pure", "extends: laravel", "checks.lint.full: --b");
  assert.deepEqual(
    two.mk().checkLayers(two.root, e(["shop", "laravel"], ["depot", "laravel"], ["laravel", "php"]), ["shop", "depot", "laravel", "php"]),
    [["depot", "3", "shop and depot both override laravel:lint; laravel runs once, so one of them would be ignored"]],
  );
});

test("checkLayers lets a layer and the one over it change one role", (t) => {
  const s = layersScene(t);
  fs.appendFileSync(paths.join(s.root, "laravel", "profile.yaml"), "checks.lint.full: --a\n");
  s.lp("mid", "pure", "extends: php", "checks.tests.full: --a");
  s.lp("top", "pure", "extends: mid", "checks.tests.full: --b");
  assert.deepEqual(s.mk().checkLayers(s.root, e(["top", "mid"], ["mid", "php"]), ["top", "mid", "php"]), []);
});

test("overrides: the top layer wins field by field, a layer outside the edges changes nothing, a drop outlasts the field of a layer above", (t) => {
  const top = layersScene(t);
  top.lp("mid", "pure", "extends: php", "checks.tests.full: --mid", "checks.tests.narrowed: --mid {selection}");
  top.lp("top", "pure", "extends: mid", "checks.tests.full: --top", "checks.manifest.drop: true");
  const edges = e(["top", "mid"], ["mid", "php"]);
  assert.deepEqual(
    top.mk().overrides(paths.join(top.root, "php"), edges).map((r) => [r.role, r.field, r.value, r.layer]),
    [["tests", "narrowed", "--mid {selection}", "mid"], ["tests", "full", "--top", "top"], ["manifest", "drop", "true", "top"]],
  );

  const outside = layersScene(t);
  outside.lp("top", "pure", "extends: php", "checks.tests.full: --top");
  assert.deepEqual(outside.mk().overrides(paths.join(outside.root, "php"), []), []);
  assert.deepEqual(outside.mk().overrides(paths.join(outside.root, "php"), e(["other", "php"])), []);

  const drop = layersScene(t);
  drop.lp("mid", "pure", "extends: php", "checks.tests.drop: true");
  drop.lp("top", "pure", "extends: mid", "checks.tests.full: --top");
  assert.deepEqual(drop.mk().overrides(paths.join(drop.root, "php"), edges).map((r) => [r.role, r.field, r.value, r.layer]), [["tests", "drop", "true", "mid"]]);
});

test("merged: the table as written without layers; the layers' fields laid over the base's own; a dropped role is one drop row", (t) => {
  const plain = layersScene(t);
  assert.deepEqual(tab(plain.mk().merged(paths.join(plain.root, "php"), [])), [
    ["tests", "listed", ""],
    ["manifest", "listed", ""],
    ["tests", "command", "phpunit"],
    ["tests", "narrowed", "{selection}"],
    ["manifest", "command", "composer"],
    ["manifest", "full", "validate"],
  ]);

  const over = layersScene(t);
  over.lp("top", "pure", "extends: php", "checks.tests.full: --fast", "checks.tests.command: pest", "checks.manifest.full: []");
  assert.deepEqual(tab(over.mk().merged(paths.join(over.root, "php"), e(["top", "php"]))), [
    ["tests", "listed", ""],
    ["manifest", "listed", ""],
    ["tests", "command", "pest"],
    ["tests", "narrowed", "{selection}"],
    ["manifest", "command", "composer"],
    ["manifest", "full", "[]"],
    ["tests", "full", "--fast"],
  ]);

  const dropped = layersScene(t);
  dropped.lp("top", "pure", "extends: php", "checks.manifest.drop: true");
  assert.deepEqual(tab(dropped.mk().merged(paths.join(dropped.root, "php"), e(["top", "php"]))), [
    ["tests", "listed", ""],
    ["manifest", "listed", ""],
    ["tests", "command", "phpunit"],
    ["tests", "narrowed", "{selection}"],
    ["manifest", "drop", "top"],
  ]);
});

test("merged reaches a base through a layer with its own table, hands each profile its own role's rows, and nothing to one without rows", (t) => {
  const s = layersScene(t);
  // warehouse over laravel over php: `tests` is php's, `lint` laravel's.
  fs.appendFileSync(paths.join(s.root, "warehouse", "profile.yaml"), "checks.tests.full: --wh\nchecks.lint.full: --wh-lint\n");
  const php = tab(s.mk().merged(paths.join(s.root, "php"), WH));
  assert.ok(php.some((r) => r.join("|") === "tests|full|--wh"));
  assert.ok(!php.some((r) => r[2]?.includes("wh-lint")));
  const laravel = tab(s.mk().merged(paths.join(s.root, "laravel"), WH));
  assert.ok(laravel.some((r) => r.join("|") === "lint|full|--wh-lint"));
  assert.ok(!laravel.some((r) => r[2] === "--wh"));
  assert.ok(!laravel.some((r) => r[2] === "phpunit"), "laravel's own table holds its own role only");

  const bare = layersScene(t);
  bare.lp("bare", "verify", "checks: [tests]");
  assert.deepEqual(bare.mk().merged(paths.join(bare.root, "bare"), []), []);
});

test("layerMaps names the pure layers whose tests run in a profile, topmost first", (t) => {
  const s = layersScene(t);
  s.lp("shop", "pure", "extends: warehouse");
  const edges = e(["shop", "warehouse"], ["warehouse", "laravel"], ["laravel", "php"]);
  assert.deepEqual(s.mk().layerMaps(s.root, "php", edges), ["shop", "warehouse"]);
  assert.deepEqual(s.mk().layerMaps(s.root, "laravel", edges), [], "a layer with a verify.sh of its own reads its own map");
  assert.deepEqual(s.mk().layerMaps(s.root, "php", []), []);
});
