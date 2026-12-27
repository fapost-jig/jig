// The library of the profile modules (core/verify/profile-lib.ts), the gate that lets a module stand in for a stock verify.sh
// (profile-run.ts `moduleStandsIn`), and the environment round trip (test/profile-env.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { inputFromEnv } from "./profile-env.ts";
import { ProfileRun } from "../src/core/verify/profile-lib.ts";
import { moduleStandsIn, runProfileOf } from "../src/core/verify/profile-run.ts";
import type { ProfileHost, ProfileInput } from "../src/core/verify/profile-run.ts";
import { makeProject, proc, tmpDir } from "./helpers.ts";

function input(over: Partial<ProfileInput> = {}): ProfileInput {
  return { name: "demo", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged", ...over };
}

function host(root: string, extra: Partial<ProfileHost> = {}): ProfileHost {
  return { root, env: { PATH: process.env["PATH"] }, tmpDir: root, ...extra };
}

const scope = (files: string[], fullRun = "") => ({ files, base: "", fullRun });
const rows = (...r: Array<[string, string, string]>) => r.map(([role, field, value]) => ({ role, field, value }));

test("checkCmd: default words, the table's command, the argument words and the selection; each check that has a command is told of", (t) => {
  const root = tmpDir(t);
  const told: string[] = [];
  const table = rows(["tests", "full", "test"], ["tests", "narrowed", "test --reporter  expanded {selection}"], ["lint", "command", "tool --x"], ["lint", "full", "[]"], ["pin", "command", "[]"], ["pin", "full", "a\tb"], ["both", "command", "composer"], ["both", "full", "validate --strict"]);
  const p = new ProfileRun("demo", input({ checks: table }), host(root, { onCheck: (label) => told.push(label) }));
  assert.deepEqual(p.checkCmd("tests", "tests (dart)", "full", ["dart"]), ["dart", "test"]);
  assert.deepEqual(p.checkCmd("tests", "L", "narrowed", ["dart"], ["a b.dart", "c.dart"]), ["dart", "test", "--reporter", "expanded", "a b.dart", "c.dart"]);
  assert.deepEqual(p.checkCmd("lint", "L", "full", ["dart"]), ["tool", "--x"]);
  assert.deepEqual(p.checkCmd("pin", "L", "full", ["dart"]), ["dart", "a", "b"]);
  assert.deepEqual(p.checkCmd("both", "L", "full", ["dart"]), ["composer", "validate", "--strict"]);
  assert.equal(p.end().output, "");
  assert.deepEqual(told, ["tests (dart)", "L", "L", "L", "L"]);
  p.checkCmd("absent", "none", "full", ["dart"]);
  assert.equal(told.length, 5);
});

test("checkCmd: the first row of a field wins, an absent full is no arguments, {selection} is a word only in narrowed", (t) => {
  const root = tmpDir(t);
  const table = rows(["a", "full", "one"], ["a", "full", "two"], ["b", "narrowed", "x {selection}"]);
  const p = new ProfileRun("demo", input({ checks: table }), host(root));
  assert.deepEqual(p.checkCmd("a", "L", "full", ["t"]), ["t", "one"]);
  assert.deepEqual(p.checkCmd("b", "L", "full", ["t"]), ["t"]);
});

test("checkCmd: a role the table lacks, no narrowed field and no command at all each fail the check", (t) => {
  const root = tmpDir(t);
  const table = rows(["a", "full", "x"], ["empty", "command", "[]"]);
  const p = new ProfileRun("demo", input({ checks: table }), host(root));
  assert.equal(p.checkCmd("ghost", "L1", "full", ["t"]), undefined);
  assert.equal(p.checkCmd("a", "L2", "narrowed", ["t"]), undefined);
  assert.equal(p.checkCmd("empty", "L3", "full", []), undefined);
  const r = p.end();
  assert.equal(r.output, [
    "demo: L1: fail (profile.yaml names no check 'ghost'; carry your edits onto the stock profile's new profile.yaml)",
    "demo: L2: fail (profile.yaml has no checks.a.narrowed; carry your edits onto the stock profile's new profile.yaml)",
    "demo: L3: fail (profile.yaml gives no command for 'empty'; carry your edits onto the stock profile's new profile.yaml)",
    "",
  ].join("\n"));
  assert.equal(r.code, 1);
});

test("checkCmd under explain prints a PLAN skip, not a fail", (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("demo", input({ explain: true }), host(root));
  assert.equal(p.checkCmd("ghost", "L", "full", ["t"]), undefined);
  assert.match(p.exit(0).output, /^PLAN demo: L: skip \(profile.yaml names no check 'ghost'/);
});

test("covered: a cover wins over a drop, a drop skips, explain says it as a plan", (t) => {
  const root = tmpDir(t);
  const table = rows(["tests", "drop", "team"], ["style", "drop", "team"], ["static", "full", "--x"]);
  const p = new ProfileRun("demo", input({ covered: "tests=other style= x=y", checks: table }), host(root));
  assert.equal(p.covered("tests", "T"), true);
  assert.equal(p.covered("style", "S"), true);
  assert.equal(p.covered("static", "X"), false);
  assert.equal(p.checkCmd("style", "S2", "full", ["t"]), undefined);
  assert.deepEqual(p.checkCmd("static", "X", "full", ["t"]), ["t", "--x"], "another role's drop leaves this one alone");
  assert.equal(
    p.exit(0).output,
    "demo: T: skip (scope: covered by other, demo:tests)\ndemo: S: skip (scope: dropped by team, demo:style)\ndemo: S2: skip (scope: dropped by team, demo:style)\n",
  );
  const e = new ProfileRun("demo", input({ explain: true, covered: "tests=other", checks: table }), host(root));
  assert.equal(e.covered("tests", "T"), true);
  assert.equal(e.covered("style", "S"), true);
  assert.equal(e.checkCmd("style", "S2", "full", ["t"]), undefined);
  assert.equal(
    e.exit(0).output,
    "PLAN demo: T: skip (scope: covered by other, demo:tests)\nPLAN demo: S: skip (scope: dropped by team, demo:style)\nPLAN demo: S2: skip (scope: dropped by team, demo:style)\n",
  );
});

test("plan: a narrowed run with no changed files says skip; a bad state prints nothing; newlines in a reason become commas", (t) => {
  const root = tmpDir(t);
  const none = new ProfileRun("demo", input({ explain: true, scope: scope([]) }), host(root));
  assert.equal(none.plan("C", "full", "x"), true);
  assert.equal(none.exit(0).output, "PLAN demo: C: skip (scope: changed, no changed files)\n");
  const p = new ProfileRun("demo", input({ explain: true }), host(root));
  assert.equal(p.plan("C", "bogus", "x"), false);
  p.plan("C", "filtered", "a\nb");
  assert.equal(p.exit(0).output, "PLAN demo: C: filtered (a, b)\n");
});

test("planSelection, planSelect and planFull follow the scope and the ci declaration", (t) => {
  const root = tmpDir(t);
  const s = (fullRun: string) => new ProfileRun("demo", input({ explain: true, scope: scope(["x"], fullRun) }), host(root));
  const a = s("");
  a.planSelection("C", [], "files");
  a.planSelection("C", ["ALL"], "files");
  a.planSelection("C", ["ALL"], "files", "why");
  a.planSelection("C", ["a", "b"], "files");
  assert.equal(a.exit(0).output, [
    "PLAN demo: C: skip (no changed file maps to this check)",
    "PLAN demo: C: full (changed paths require the full set)",
    "PLAN demo: C: full (why)",
    "PLAN demo: C: filtered (files: a,b)",
    "",
  ].join("\n"));
  const c = s("ci");
  c.planFull("C", "z");
  c.planSelect("C", ["ALL"], "files", "w");
  c.selectionNote = ", full set left to CI";
  c.planSelect("C", ["a"], "files");
  assert.equal(c.exit(0).output, [
    "PLAN demo: C: skip (scope: z, full set left to CI)",
    "PLAN demo: C: skip (scope: w, full set left to CI)",
    "PLAN demo: C: filtered (files: a, full set left to CI)",
    "",
  ].join("\n"));
});

test("decide, select and decideCause: the map's lines, the builtin where it has none, ALL wins, ci drops it beside filters", (t) => {
  const root = tmpDir(t);
  const builtin = (f: string): string[] => (f === "pubspec.yaml" ? ["ALL"] : f === "doc.md" ? [] : [`test/${f}`]);
  const plain = new ProfileRun("demo", input({ scope: scope(["b", "a", "doc.md", "b"]) }), host(root));
  assert.deepEqual(plain.decide(builtin), ["test/a", "test/b"]);
  const all = new ProfileRun("demo", input({ scope: scope(["a", "pubspec.yaml", "z"]) }), host(root));
  assert.deepEqual(all.decide(builtin), ["ALL"]);
  assert.equal(all.decideCause(builtin), "pubspec.yaml");

  const ci = new ProfileRun("demo", input({ scope: scope(["a", "pubspec.yaml", "b"], "ci") }), host(root));
  ci.select(builtin);
  assert.deepEqual(ci.selection, ["test/a", "test/b"]);
  assert.equal(ci.selectionNote, ", full set left to CI");
  const ciAll = new ProfileRun("demo", input({ scope: scope(["pubspec.yaml"], "ci") }), host(root));
  ciAll.select(builtin);
  assert.deepEqual(ciAll.selection, ["ALL"]);
  assert.equal(ciAll.selectionNote, "");

  const mapped = { changed: ["a\t?", "m\t-", "n\tx y  z", "pubspec.yaml\t?", "q\tALL", ""], all: [] };
  const m = new ProfileRun("demo", input({ scope: scope(["a"]), mapped }), host(root));
  assert.deepEqual(m.decide(builtin), ["ALL"]);
  assert.equal(m.decideCause(builtin), "pubspec.yaml");
  const m2 = new ProfileRun("demo", input({ scope: scope(["a"]), mapped: { changed: ["a\t?", "m\t-", "n\tx y  z"], all: [] } }), host(root));
  assert.deepEqual(m2.decide(builtin), ["test/a", "x", "y", "z"]);
  assert.equal(m2.decideCause(builtin), "");
  // The project's own ALL is no cause of the profile's.
  const own = new ProfileRun("demo", input({ scope: scope(["a"]), mapped: { changed: ["q\tALL"], all: [] } }), host(root));
  assert.equal(own.decideCause(builtin), "");
  assert.deepEqual(new ProfileRun("demo", input(), host(root)).decide(builtin), []);
});

test("changed, changedAny, pathMatches, isDoc and firstMissing", (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, "lib", "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib", "a.dart"), "");
  fs.writeFileSync(path.join(root, "lib", "sub", "b.txt"), "");
  const p = new ProfileRun("demo", input({ scope: scope(["lib/a.dart", "lib/sub/b.txt", "lib/gone.dart", "lib/sub", "pubspec.lock"]) }), host(root));
  assert.deepEqual(p.changed(), ["lib/a.dart", "lib/sub/b.txt"]);
  assert.deepEqual(p.changed(["dart"]), ["lib/a.dart"]);
  assert.equal(p.changedAny(["pubspec.lock"]), true);
  assert.equal(p.changedAny(["lib/*.dart"]), true); // `*` crosses `/`, and a deleted file counts
  assert.equal(p.changedAny(["nothing"]), false);
  assert.equal(p.pathMatches("web/x/y.html", "foo web/*"), true);
  assert.equal(p.pathMatches("lib/x", "foo web/*"), false);
  assert.equal(p.isDoc("a/b.mdx"), true);
  assert.equal(p.isDoc(".ai/x"), true);
  assert.equal(p.isDoc("lib/a.dart"), false);
  assert.equal(p.firstMissing(["lib/a.dart", "lib/sub", "nope", "nope2"]), "nope");
  assert.equal(p.firstMissing(["lib/a.dart", "lib/sub"]), undefined);
  assert.equal(p.scoped(), true);
  const unscoped = new ProfileRun("demo", input(), host(root));
  assert.equal(unscoped.scoped(), false);
  assert.deepEqual(unscoped.changed(), []);
  assert.equal(unscoped.changedAny(["*"]), false);
});

test("fullLeftToCi prints the skip line only under ci", (t) => {
  const root = tmpDir(t);
  const p = new ProfileRun("demo", input({ scope: scope(["x"]) }), host(root));
  assert.equal(p.fullLeftToCi("C", "why"), false);
  const c = new ProfileRun("demo", input({ scope: scope(["x"], "ci") }), host(root));
  assert.equal(c.fullLeftToCi("C", "why"), true);
  assert.equal(c.exit(0).output, "demo: C: skip (scope: why, full set left to CI)\n");
});

test("end: 2 when nothing ran, 1 after a fail, 3 after an incomplete over a fail; skip alone runs nothing", (t) => {
  const root = tmpDir(t);
  const run = (f: (p: ProfileRun) => void) => {
    const p = new ProfileRun("demo", input(), host(root));
    f(p);
    return p.end();
  };
  assert.equal(run(() => {}).code, 2);
  assert.equal(run((p) => p.skip("C", "r")).code, 2);
  assert.equal(run((p) => p.pass("C", "n")).code, 0);
  assert.equal(run((p) => p.fail("C")).code, 1);
  assert.equal(run((p) => (p.pass("A"), p.fail("B"), p.pass("C"))).code, 1);
  const r = run((p) => {
    p.fail("A", "x");
    p.incomplete("B", "y");
    p.pass("C");
  });
  assert.equal(r.code, 3);
  assert.equal(r.output, "demo: A: fail (x)\ndemo: B: incomplete (y)\ndemo: C: pass\n");
});

// --- the tools -----------------------------------------------------------------------

function stubBin(t: { after(fn: () => void): void }, scripts: Record<string, string>): string {
  const bin = path.join(tmpDir(t), "bin");
  fs.mkdirSync(bin);
  for (const [name, body] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  return bin;
}

test("run: pass, fail, and a tool killed by a signal is incomplete; version never throws", { skip: process.platform === "win32" }, async (t) => {
  const root = tmpDir(t);
  const bin = stubBin(t, {
    ok: "echo out; echo err >&2",
    bad: "echo oops; exit 3",
    killed: "kill -TERM $$",
    ver: "printf '\\n  \\nver 1.2\\nsecond\\n'",
  });
  const told: string[] = [];
  const h = host(root, { env: { PATH: `${bin}:/usr/bin:/bin` }, onCheck: (label) => told.push(label) });
  const p = new ProfileRun("demo", input(), h);
  assert.equal(await p.have("ok"), true);
  assert.equal(await p.have("ghost"), false);
  await p.run("A", "n1", ["ok"]);
  await p.run("B", "", ["bad"]);
  await p.run("C", "n3", ["killed"]);
  assert.equal(await p.version("ver"), "ver 1.2");
  assert.equal(await p.version("ghost"), "unknown");
  const r = p.end();
  assert.deepEqual(told, ["A", "B", "C"]);
  assert.equal(r.code, 3);
  assert.equal(r.output, "out\nerr\ndemo: A: pass (n1)\noops\ndemo: B: fail\ndemo: C: incomplete (killed by signal 15, n3)\n");

  // separate: the tool's stderr is kept apart
  const s = new ProfileRun("demo", input({ streams: "separate" }), h);
  await s.run("A", "", ["ok"]);
  const sr = s.end();
  assert.deepEqual([sr.output, sr.errors], ["out\ndemo: A: pass\n", "err\n"]);

  // a tool that cannot be started is a 127, a fail, not a throw
  const g = new ProfileRun("demo", input(), h);
  await g.run("G", "", ["ghost"]);
  assert.match(g.end().output, /ghost: command not found\ndemo: G: fail\n$/);
});

test("live: the profile's own lines go through host.live and nothing is kept; without it the run is separate", { skip: process.platform === "win32" }, async (t) => {
  const root = tmpDir(t);
  const bin = stubBin(t, { ok: "true" });
  const seen: string[] = [];
  const h = host(root, { env: { PATH: `${bin}:/usr/bin:/bin` }, live: { out: (x) => seen.push(`out:${x}`), err: (x) => seen.push(`err:${x}`) } });
  const p = new ProfileRun("demo", input({ streams: "live" }), h);
  p.skip("S", "r");
  await p.run("A", "", ["ok"]);
  const r = p.end();
  assert.deepEqual(seen, ["out:demo: S: skip (r)\n", "out:demo: A: pass\n"]);
  assert.deepEqual([r.code, r.output, r.errors], [0, "", ""]);
  const bare = new ProfileRun("demo", input({ streams: "live" }), host(root, { env: { PATH: `${bin}:/usr/bin:/bin` } }));
  bare.skip("S", "r");
  assert.equal(bare.exit(2).output, "demo: S: skip (r)\n");
});

test("an environment: every tool starts behind the prefix and the run's token, stdin closed; have asks the environment", { skip: process.platform === "win32" }, async (t) => {
  const root = tmpDir(t);
  const log = path.join(root, "docker.log");
  // The environment's stand-in: logs its words and whether stdin is closed, then runs the command after them on this machine.
  const bin = stubBin(t, {
    docker: `printf '%s|' "$@" >> '${log}'; if [ -t 0 ] || read -r _; then printf 'stdin:open\\n' >> '${log}'; else printf 'stdin:closed\\n' >> '${log}'; fi; shift 3; exec "$@"`,
    ok: "echo out",
  });
  const exec = { prefix: ["docker", "compose", "exec", "-T"], token: "" };
  const h = host(root, { env: { PATH: `${bin}:/usr/bin:/bin` }, exec });
  const p = new ProfileRun("demo", input(), h);
  assert.equal(p.inEnvironment, true);
  assert.equal(await p.have("ok"), true);
  assert.equal(await p.have("ghost"), false);
  assert.equal(p.hostHas("ok"), true);
  await p.run("A", "", ["ok"]);
  assert.equal(p.end().output, "out\ndemo: A: pass\n");
  const lines = fs.readFileSync(log, "utf8").split("\n");
  assert.equal(lines[0], 'compose|exec|-T|sh|-c|command -v "$1" >/dev/null 2>&1|sh|ok|stdin:closed');
  assert.equal(lines[2], "compose|exec|-T|ok|stdin:closed");

  // With a token, every command carries it through env.
  fs.rmSync(log);
  const k = new ProfileRun("demo", input(), host(root, { env: { PATH: `${bin}:/usr/bin:/bin` }, exec: { ...exec, token: "tok1" } }));
  await k.run("B", "", ["ok"]);
  assert.equal(k.end().output, "out\ndemo: B: pass\n");
  assert.equal(fs.readFileSync(log, "utf8"), "compose|exec|-T|env|JIG_VERIFY_RUN=tok1|ok|stdin:closed\n");
});

// --- the gate ---------------------------------------------------------------------------

function ctxOf(root: string, env: Record<string, string> = {}): JigCtx {
  return { root, exec, clock: systemClock(env), env, keys: KEY_LISTS, lib: undefined };
}

function installedDart(t: { after(fn: () => void): void }, installed: string, manifested: string | undefined): { root: string; ctx: JigCtx; run: Parameters<typeof runProfileOf>[0]; compat: string[] } {
  const root = makeProject(tmpDir(t));
  const dir = path.join(root, ".ai", "profiles", "dart");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "verify.sh"), installed);
  if (manifested !== undefined) {
    const original = path.join(root, "original.sh");
    fs.writeFileSync(original, manifested);
    const hash = proc("git", ["hash-object", "--no-filters", original]).stdout.trim();
    fs.writeFileSync(path.join(root, ".ai", "manifest"), `version: 0.0.0\n---\n${hash} .ai/profiles/dart/verify.sh\n`);
  }
  // No toolchain on PATH: a module answers a skip, which no script of this test does.
  const empty = path.join(root, "empty");
  fs.mkdirSync(empty);
  const ctx = ctxOf(root, { PATH: empty });
  const compat: string[] = [];
  const run = {
    ctx,
    pathFirst: "",
    tmpDir: root,
    runExec: "",
    token: "",
    inherited: {},
    runScript: async (script: string) => {
      compat.push(script);
      return { code: 0, stdout: Buffer.from("compat\n"), stderr: Buffer.alloc(0) };
    },
  };
  return { root, ctx, run, compat };
}

const STOCK = "#!/usr/bin/env bash\nexit 0\n";

test("the stock gate: an unedited copy runs the module, an edited one, an unknown one and a missing manifest line run the script", async (t) => {
  const named = (root: string): ProfileInput => input({ name: "dart", dir: path.join(root, ".ai", "profiles", "dart") });

  const stock = installedDart(t, STOCK, STOCK);
  assert.equal(await moduleStandsIn(stock.ctx, named(stock.root)), true);
  const viaModule = await runProfileOf(stock.run, named(stock.root));
  assert.equal(viaModule.code, 2);
  assert.match(viaModule.output, /dart: static \(dart analyze\): skip \(dart not found on PATH\)/);
  assert.deepEqual(stock.compat, []);

  const edited = installedDart(t, `${STOCK}# mine\n`, STOCK);
  assert.equal(await moduleStandsIn(edited.ctx, named(edited.root)), false);
  const viaScript = await runProfileOf(edited.run, named(edited.root));
  assert.deepEqual([viaScript.code, viaScript.output], [0, "compat\n"]);
  assert.equal(edited.compat.length, 1);

  // A script with no manifest line is the project's own: the script.
  const unknown = installedDart(t, STOCK, undefined);
  assert.equal(await moduleStandsIn(unknown.ctx, named(unknown.root)), false);
  assert.equal((await runProfileOf(unknown.run, named(unknown.root))).output, "compat\n");

  // A run in an environment (run.exec) runs the module too, its tools behind the prefix: no stock profile reaches the script.
  const inEnv = installedDart(t, STOCK, STOCK);
  const envRun = await runProfileOf({ ...inEnv.run, runExec: "docker compose exec -T app" }, named(inEnv.root));
  assert.equal(envRun.code, 2);
  assert.match(envRun.output, /^dart: static \(dart analyze\): skip/);
  assert.deepEqual(inEnv.compat, []);

  // A profile with no module is never asked about.
  const other = installedDart(t, STOCK, STOCK);
  assert.equal((await runProfileOf(other.run, { ...named(other.root), name: "ghost" })).output, "compat\n");
});

test("the stock gate: a script with no manifest line is the project's, whatever bytes the framework source holds", async (t) => {
  const named = (root: string): ProfileInput => input({ name: "dart", dir: path.join(root, ".ai", "profiles", "dart") });
  const source = tmpDir(t);
  fs.mkdirSync(path.join(source, "skills"), { recursive: true });
  fs.mkdirSync(path.join(source, "templates"), { recursive: true });
  fs.mkdirSync(path.join(source, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(source, "scripts", "jig"), "");
  fs.mkdirSync(path.join(source, "profiles", "dart"), { recursive: true });
  fs.writeFileSync(path.join(source, "profiles", "dart", "verify.sh"), STOCK);

  const same = installedDart(t, STOCK, undefined);
  const withSource = (x: ReturnType<typeof installedDart>): JigCtx => ({ ...x.ctx, env: { ...x.ctx.env, JIG_SOURCE: source } });
  assert.equal(await moduleStandsIn(withSource(same), named(same.root)), false);
  const differs = installedDart(t, `${STOCK}# mine\n`, undefined);
  assert.equal(await moduleStandsIn(withSource(differs), named(differs.root)), false);
});

test("the stock gate: no installed verify.sh at all is the module's", async (t) => {
  const none = installedDart(t, STOCK, undefined);
  fs.rmSync(path.join(none.root, ".ai", "profiles", "dart", "verify.sh"));
  const dartInput = input({ name: "dart", dir: path.join(none.root, ".ai", "profiles", "dart") });
  assert.equal(await moduleStandsIn(none.ctx, dartInput), true);
  assert.equal((await runProfileOf(none.run, dartInput)).code, 2);
  assert.deepEqual(none.compat, []);
});

// --- the environment ----------------------------------------------------------------------

test("inputFromEnv reads what runCompat writes", (t) => {
  const dir = tmpDir(t);
  const w = (name: string, text: string): string => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, text);
    return f;
  };
  const env = {
    JIG_VERIFY_EXPLAIN: "1",
    JIG_VERIFY_SCOPE: "changed",
    JIG_VERIFY_FILES: w("files", "lib/a.dart\nweb/x.html\n"),
    JIG_VERIFY_BASE: "abc",
    JIG_VERIFY_FULL_RUN: "ci",
    JIG_VERIFY_MAPPED: w("mapped", "lib/a.dart\t?\nweb/x.html\t-\n"),
    JIG_VERIFY_MAPPED_ALL: w("mappedall", "lib/b.dart\tx\n"),
    JIG_VERIFY_COVERED: "tests=other",
    JIG_VERIFY_CHECKS: w("checks", "tests\tfull\ttest\ntests\tnarrowed\ttest {selection}\nstyle\tcommand\t\n"),
  };
  assert.deepEqual(inputFromEnv("dart", "", env), {
    name: "dart",
    dir: "",
    explain: true,
    scope: { files: ["lib/a.dart", "web/x.html"], base: "abc", fullRun: "ci" },
    mapped: { changed: ["lib/a.dart\t?", "web/x.html\t-"], all: ["lib/b.dart\tx"] },
    covered: "tests=other",
    checks: rows(["tests", "full", "test"], ["tests", "narrowed", "test {selection}"], ["style", "command", ""]),
    streams: "merged",
  });
  assert.deepEqual(inputFromEnv("dart", "", {}), { name: "dart", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: [], streams: "merged" });
  // A scope names an existing file; an empty one is a scope with no files.
  assert.deepEqual(inputFromEnv("dart", "", { JIG_VERIFY_SCOPE: "changed", JIG_VERIFY_FILES: w("empty", "") }).scope, { files: [], base: "", fullRun: "" });
  assert.equal(inputFromEnv("dart", "", { JIG_VERIFY_SCOPE: "changed", JIG_VERIFY_FILES: path.join(dir, "missing") }).scope, undefined);
  assert.equal(inputFromEnv("dart", "", { JIG_VERIFY_FILES: env.JIG_VERIFY_FILES }).scope, undefined);
});

test("files: in a git work tree the tracked and unignored files that exist; elsewhere a walk that skips the build directories", async (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "vendor", "bin"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "src", "a.php"), "");
  fs.writeFileSync(path.join(root, "vendor", "bin", "tool"), "");
  fs.writeFileSync(path.join(root, "node_modules", "x.js"), "");
  fs.writeFileSync(path.join(root, "build"), "");
  fs.writeFileSync(path.join(root, "top.txt"), "");
  const walked = await new ProfileRun("demo", input(), host(root)).files();
  assert.deepEqual([...walked].sort(), ["src/a.php", "top.txt"]);

  for (const args of [["init", "-q"], ["config", "user.email", "t@e.st"], ["config", "user.name", "t"]]) await exec("git", ["-C", root, ...args]);
  fs.appendFileSync(path.join(root, ".git", "info", "exclude"), "ignored.txt\n");
  fs.writeFileSync(path.join(root, "ignored.txt"), "");
  await exec("git", ["-C", root, "add", "src/a.php", "vendor/bin/tool"]);
  await exec("git", ["-C", root, "commit", "-q", "-m", "x"]);
  fs.rmSync(path.join(root, "src", "a.php"));
  const listed = await new ProfileRun("demo", input(), host(root)).files();
  assert.deepEqual([...listed].sort(), ["build", "node_modules/x.js", "top.txt", "vendor/bin/tool"]);
});

test("exec: `unset` keeps a variable from the tool, `set` gives it one, and a name in both is set", { skip: process.platform === "win32" }, async (t) => {
  const root = tmpDir(t);
  const out = path.join(root, "seen");
  const p = new ProfileRun("demo", input(), { root, env: { PATH: process.env["PATH"], KEPT: "k", DROPPED: "d", BOTH: "outer" }, tmpDir: root });
  const script = `printf '%s|%s|%s|%s\\n' "\${KEPT-unset}" "\${DROPPED-unset}" "\${BOTH-unset}" "\${NEW-unset}" > "${out}"`;
  assert.equal(await p.exec(["sh", "-c", script]), 0);
  assert.equal(fs.readFileSync(out, "utf8"), "k|d|outer|unset\n");
  assert.equal(await p.exec(["sh", "-c", script], ["DROPPED", "BOTH"], { BOTH: "inner", NEW: "n" }), 0);
  assert.equal(fs.readFileSync(out, "utf8"), "k|unset|inner|n\n");
});

test("a narrowed run of a module is shown as it is written, kept for the verdict, and marked shown", { skip: process.platform === "win32" }, async (t) => {
  const root = makeProject(tmpDir(t));
  fs.writeFileSync(path.join(root, "a.dart"), "void main() {}\n");
  // A tool that prints, waits, prints again, then leaves a mark: output seen before the mark was shown while the tool ran.
  const bin = stubBin(t, {
    dart: `if [ "$1" = --version ]; then echo 'Dart 3'; exit 0; fi; echo "$1 first"; sleep 0.4; echo "$1 second" >&2; touch '${root}'/"$1".done`,
  });
  const ctx = ctxOf(root, { PATH: `${bin}:/usr/bin:/bin` });
  const chunks: string[] = [];
  const whileRunning: boolean[] = [];
  const checks = new Set<string>();
  const run = {
    ctx,
    pathFirst: "",
    tmpDir: root,
    runExec: "",
    token: "",
    inherited: {},
    runScript: () => Promise.reject(new Error("the module runs, not a script")),
    onCheck: (label: string) => checks.add(label),
    onOutput: (text: string) => {
      chunks.push(text);
      if (text.includes("analyze first")) whileRunning.push(!fs.existsSync(path.join(root, "analyze.done")));
    },
  };
  const r = await runProfileOf(run, input({
      name: "dart",
      dir: path.join(root, ".ai", "profiles", "dart"),
      scope: scope(["a.dart"]),
      checks: rows(["static", "full", "analyze"], ["static", "narrowed", "analyze {selection}"], ["style", "command", "dart"], ["style", "narrowed", "format {selection}"], ["tests", "full", "test"], ["tests", "narrowed", "test {selection}"]),
    }));
  const shown = chunks.join("");
  assert.deepEqual(whileRunning, [true], shown);
  assert.deepEqual([...checks], ["static (dart analyze)", "style (dart format)", "tests (dart test)"]);
  assert.equal(r.shown, true);
  assert.equal(shown, r.output, "everything kept is shown, once, in the order written");
  assert.match(r.output, /analyze first\nanalyze second\ndart: static \(dart analyze\): pass/);
});
