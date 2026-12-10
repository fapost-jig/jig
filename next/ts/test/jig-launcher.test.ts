// scripts/jig, the launcher of Jig: the TypeScript port where it can start, the bash Jig (scripts/jig-bash) elsewhere,
// chosen once for the whole run (adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback). The shell part decides
// from the files beside it; the JavaScript part hands a Node too old for the port to bash as well.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { bundle } from "../tools/bundle.ts";
import { cleanEnv, proc, repoRoot, tmpDir } from "./helpers.ts";

const launcher = path.join(repoRoot, "scripts", "jig");

const posixOnly = { skip: process.platform === "win32" ? "the shell part runs on POSIX" : false };

interface Layout {
  /** jig.mjs beside the launcher, as a release lays it out. */
  readonly bundle?: boolean;
  /** next/ts/src/cli/main.ts above it, as a framework checkout has it. */
  readonly source?: boolean;
  /** The port's dependencies installed under next/ts/node_modules: the ones named. */
  readonly deps?: readonly string[];
}

/**
 * A framework directory under `dir`: `scripts/jig` (this checkout's launcher), a stand-in `scripts/jig-bash` that says
 * it ran and exits 3, and what `layout` asks for, each of which prints its name and its arguments. Returns the launcher.
 */
function framework(dir: string, layout: Layout): string {
  const scripts = path.join(dir, "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  const jig = path.join(scripts, "jig");
  fs.copyFileSync(launcher, jig);
  fs.chmodSync(jig, 0o755);
  fs.writeFileSync(path.join(scripts, "jig-bash"), 'echo "bash $*"\n[ -z "${JIG_ENGINE:-}" ] || echo "why: $JIG_ENGINE" >&2\nexit 3\n', { mode: 0o755 });
  if (layout.bundle === true) fs.writeFileSync(path.join(scripts, "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "));\n`);
  const ts = path.join(dir, "next", "ts");
  if (layout.source === true) {
    fs.mkdirSync(path.join(ts, "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(ts, "src", "cli", "main.ts"), `console.log("source", process.argv.slice(2).join(" "));\n`);
  }
  for (const pkg of layout.deps ?? []) {
    fs.mkdirSync(path.join(ts, "node_modules", pkg), { recursive: true });
    fs.writeFileSync(path.join(ts, "node_modules", pkg, "package.json"), JSON.stringify({ name: pkg }));
  }
  return jig;
}

/** A Node that reports `version` (a preload rewrites process.versions.node). Returns the preload's path. */
function oldNode(dir: string, version: string): string {
  const preload = path.join(dir, `v${version}.cjs`);
  fs.writeFileSync(preload, `Object.defineProperty(process.versions, "node", { value: "${version}" });\n`);
  return preload;
}

test("the launcher is executable, starts with a sh shebang and a polyglot line, and its shell part closes no comment early", () => {
  if (process.platform === "win32") {
    const r = proc("git", ["ls-files", "-s", "--", "scripts/jig", "scripts/jig-bash"], { cwd: repoRoot });
    assert.match(r.stdout, /^100755 [0-9a-f]+ 0\tscripts\/jig\n100755 [0-9a-f]+ 0\tscripts\/jig-bash\n$/);
  } else {
    assert.ok(fs.statSync(launcher).mode & 0o100, "executable bit");
    assert.ok(fs.statSync(path.join(repoRoot, "scripts", "jig-bash")).mode & 0o100, "executable bit of jig-bash");
  }
  const lines = fs.readFileSync(launcher, "utf8").split("\n");
  assert.equal(lines[0], "#!/bin/sh -");
  assert.equal(lines[1], "':' /*");
  const closing = lines.indexOf("*/");
  assert.ok(closing > 2, "the comment is closed on a line of its own");
  assert.ok(!lines.slice(0, closing).some((line) => line.includes("*/")), "no star-slash inside the shell part");
  assert.equal(fs.readFileSync(path.join(repoRoot, "scripts", "jig-bash"), "utf8").split("\n")[0], "#!/usr/bin/env bash");
});

test("with jig.mjs beside it the port runs, and it wins over a checkout's sources", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true, source: true, deps: ["zod", "yaml"] });
  const r = proc(jig, ["a", "b"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "bundled a b\n");
  assert.equal(r.code, 0);
});

test("in a checkout with its dependencies installed the port runs from the sources", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { source: true, deps: ["zod", "yaml"] });
  const r = proc(jig, ["a", "b"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "source a b\n");
});

test("a checkout without its dependencies, or with only one of them, runs bash: a half-installed port is never started", posixOnly, (t) => {
  for (const deps of [[], ["zod"], ["yaml"]]) {
    const dir = tmpDir(t);
    const jig = framework(dir, { source: true, deps });
    const r = proc(jig, ["a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stdout, "bash a b\n", deps.join(","));
    assert.equal(r.code, 3, deps.join(","));
  }
});

test("a copy with neither the bundle nor the sources runs bash, with bash's exit and its arguments as given", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, {});
  const r = proc(jig, ["two words", "x"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.stdout, "bash two words x\n");
  assert.equal(r.code, 3);
});

test("with no node on PATH the bundle is not tried: bash runs", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["bash", "basename"]) {
    const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    assert.notEqual(found, "", tool);
    fs.symlinkSync(found, path.join(bin, tool));
  }
  const r = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin }) });
  assert.equal(r.stdout, "bash a\n");
  assert.equal(r.code, 3);
});

test("without the bash Jig and without a Node that can run the port, `jig version` is answered from scripts/VERSION as 0.51.2's self-update probes it", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  fs.rmSync(path.join(dir, "scripts", "jig-bash"));
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.2.3\r\n");
  const bin = toolsOnly(dir, ["bash", "tr"]);
  const noNode = proc(jig, ["version"], { cwd: dir, env: cleanEnv({ PATH: bin }) });
  assert.deepEqual([noNode.stdout, noNode.code], ["jig 1.2.3\n", 0]);
  // As 0.51.2 runs it: `"$global" version` from bash, and through `bash jig`.
  const viaBash = proc(path.join(bin, "bash"), [jig, "version"], { cwd: dir, env: cleanEnv({ PATH: bin }) });
  assert.deepEqual([viaBash.stdout, viaBash.code], ["jig 1.2.3\n", 0]);
  const old = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), jig, "version"], { cwd: dir, env: cleanEnv() });
  assert.deepEqual([old.stdout, old.code], ["jig 1.2.3\n", 0]);
  // Only `version` alone: anything else still needs the bash Jig, and says so by failing.
  assert.notEqual(proc(jig, ["version", "--json"], { cwd: dir, env: cleanEnv({ PATH: bin }) }).code, 0);
  // With the bash Jig there, it answers, as before.
  fs.writeFileSync(path.join(dir, "scripts", "jig-bash"), 'echo "bash $*"\nexit 3\n', { mode: 0o755 });
  assert.equal(proc(jig, ["version"], { cwd: dir, env: cleanEnv({ PATH: bin }) }).stdout, "bash version\n");
});

test("a Node too old for the port hands the whole run to bash, with bash's exit", (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  for (const version of ["18.20.0", "22.17.9", "23.5.9"]) {
    const r = proc(process.execPath, ["--require", oldNode(dir, version), jig, "a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stdout.replace(/\r\n/g, "\n"), "bash a b\n", version);
    assert.equal(r.code, 3, version);
  }
  const fine = proc(process.execPath, ["--require", oldNode(dir, "22.18.0"), jig, "a"], { cwd: dir, env: cleanEnv() });
  assert.equal(fine.stdout, "bundled a\n");
});

test("run by node itself (a detached run of the port starts itself so), the JavaScript part decides alone", (t) => {
  const port = tmpDir(t);
  const r = proc(process.execPath, [framework(port, { source: true, deps: ["zod", "yaml"] }), "a"], { cwd: port, env: cleanEnv() });
  assert.equal(r.stdout, "source a\n");
  const plain = tmpDir(t);
  const b = proc(process.execPath, [framework(plain, { source: true, deps: ["zod"] }), "a"], { cwd: plain, env: cleanEnv() });
  assert.equal(b.stdout.replace(/\r\n/g, "\n"), "bash a\n");
  assert.equal(b.code, 3);
});

test("handing the run to bash, the launcher says why in JIG_ENGINE: no bundle, no Node, a Node too old", posixOnly, (t) => {
  const plain = tmpDir(t);
  const noBundle = proc(framework(plain, {}), ["a"], { cwd: plain, env: cleanEnv() });
  assert.equal(noBundle.stderr, "why: no scripts/jig.mjs beside the launcher and no installed next/ts dependencies\n");
  const viaNode = proc(process.execPath, [framework(tmpDir(t), {}), "a"], { cwd: plain, env: cleanEnv() });
  assert.equal(viaNode.stderr, noBundle.stderr, "the JavaScript part gives the same reason");

  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["bash", "basename"]) fs.symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), path.join(bin, tool));
  assert.equal(proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin }) }).stderr, "why: no Node on PATH or in the install root's runtime\n");

  const old = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), jig, "a"], { cwd: dir, env: cleanEnv() });
  assert.equal(old.stderr, "why: Node v20.1.0 is older than 22.18\n");
});

test("starting the port, the launcher records its choice on the process and drops a JIG_ENGINE handed down", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true, source: true, deps: ["zod", "yaml"] });
  const show = "console.log(JSON.stringify(globalThis.jigLauncher), String(process.env.JIG_ENGINE));\n";
  fs.writeFileSync(path.join(dir, "scripts", "jig.mjs"), show);
  fs.writeFileSync(path.join(dir, "next", "ts", "src", "cli", "main.ts"), show);
  const real = fs.realpathSync(dir);
  const bundled = proc(jig, [], { cwd: dir, env: cleanEnv({ JIG_ENGINE: "stale" }) });
  assert.equal(bundled.stdout, `${JSON.stringify({ engine: "bundle", entry: path.join(real, "scripts", "jig.mjs") })} undefined\n`);
  fs.rmSync(path.join(dir, "scripts", "jig.mjs"));
  const sources = proc(jig, [], { cwd: dir, env: cleanEnv({ JIG_ENGINE: "stale" }) });
  assert.equal(sources.stdout, `${JSON.stringify({ engine: "sources", entry: path.join(real, "next", "ts", "src", "cli", "main.ts") })} undefined\n`);
});

/** The real bundle, built once for this file into a scratch directory under dist/ (ignored by git). */
let built: Promise<string> | undefined;
function realBundle(): Promise<string> {
  built ??= (async () => {
    const dist = path.join(repoRoot, "next", "ts", "dist");
    fs.mkdirSync(dist, { recursive: true });
    const dir = fs.mkdtempSync(path.join(dist, ".launcher-"));
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
    return (await bundle(dir)).outfile;
  })();
  return built;
}

/** A launcher in `scripts` with the real bundle beside it and a stand-in jig-bash. Returns the launcher. */
async function withRealBundle(scripts: string): Promise<string> {
  fs.mkdirSync(scripts, { recursive: true });
  const jig = path.join(scripts, "jig");
  fs.copyFileSync(launcher, jig);
  fs.chmodSync(jig, 0o755);
  fs.copyFileSync(await realBundle(), path.join(scripts, "jig.mjs"));
  fs.writeFileSync(path.join(scripts, "jig-bash"), 'echo "bash $*"\nexit 3\n', { mode: 0o755 });
  return jig;
}

/** Every file under `dir`, relative, sorted. */
function filesUnder(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
}

const compileCache = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, NODE_DEBUG_NATIVE: "COMPILE_CACHE" });

test("a version directory of the machine-wide install runs the bundle, cached beside the versions, its checkout untouched", posixOnly, async (t) => {
  const root = fs.realpathSync(tmpDir(t));
  const scripts = path.join(root, "versions", "9.9.9", "scripts");
  const jig = await withRealBundle(scripts);
  // No global jig on PATH: doctor would ask a maintainer's own copy's origin for its newest release.
  const pathNoJig = (process.env["PATH"] ?? "").split(path.delimiter).filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")));
  const env = cleanEnv({ HOME: path.join(root, "home"), PATH: pathNoJig.join(path.delimiter) });
  const before = filesUnder(path.join(root, "versions"));

  const doctor = proc(jig, ["doctor"], { cwd: root, env });
  assert.match(doctor.stdout, new RegExp(`^ok {4}engine: port \\(bundle: ${path.join(scripts, "jig.mjs").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)$`, "m"), doctor.stdout + doctor.stderr);
  assert.ok(filesUnder(path.join(root, "cache")).length > 0, "the compiled bundle is kept in <root>/cache");
  assert.deepEqual(filesUnder(path.join(root, "versions")), before, "nothing new inside the version directory");
  assert.ok(!fs.existsSync(path.join(root, "home")), "nor in the person's home");

  const again = proc(jig, ["version"], { cwd: root, env: compileCache(env) });
  assert.equal(again.code, 0, again.stderr);
  // Node words it per release: "V8 code cache for ESM file://… was accepted" (newer), "cache for file://… was accepted" (22.18).
  assert.match(again.stderr, /(?:V8 code cache for ESM|cache for) file:\/\/.*\/jig\.mjs was accepted/, "the second run reuses the cache");
});

test("a project's copy runs the bundle cached in the person's cache directory, never in the project", posixOnly, async (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const project = path.join(dir, "project");
  const jig = await withRealBundle(path.join(project, ".ai", "scripts"));
  const home = path.join(dir, "home");
  const before = filesUnder(project);
  const env = cleanEnv({ HOME: home });
  const first = proc(jig, ["version"], { cwd: project, env });
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(filesUnder(project), before, "nothing new in the project's tree");
  const cache = path.join(home, ".cache", "jig", "compile-cache");
  assert.ok(filesUnder(cache).length > 0, `the cache is in ${cache}`);
  const xdg = path.join(dir, "xdg");
  assert.equal(proc(jig, ["version"], { cwd: project, env: { ...env, XDG_CACHE_HOME: xdg } }).code, 0);
  assert.ok(filesUnder(path.join(xdg, "jig", "compile-cache")).length > 0, "XDG_CACHE_HOME is honoured");
});

/** A directory of links to the tools named, found on this run's PATH: a PATH with them and nothing else. */
function toolsOnly(dir: string, tools: readonly string[]): string {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const tool of tools) {
    const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    assert.notEqual(found, "", tool);
    fs.symlinkSync(found, path.join(bin, tool));
  }
  return bin;
}

/** A machine-wide install root under `dir` whose runtime/bin/node is this run's Node, with a version directory. */
function machineRoot(dir: string): { root: string; versionJig: string } {
  const root = path.join(dir, "install");
  fs.mkdirSync(path.join(root, "runtime", "bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(root, "runtime", "bin", "node"));
  const scripts = path.join(root, "versions", "9.9.9", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  const versionJig = path.join(scripts, "jig");
  fs.writeFileSync(versionJig, 'echo "the global jig ran"\nexit 9\n', { mode: 0o755 });
  return { root, versionJig };
}

test("a project's copy with no Node on PATH takes the Node of the machine-wide install: the jig on PATH's, else the default root's", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const jig = framework(path.join(dir, "project"), { bundle: true });
  const bin = toolsOnly(dir, ["bash", "readlink"]);
  const { root, versionJig } = machineRoot(dir);
  const home = path.join(dir, "home");
  fs.mkdirSync(home);

  // No runtime anywhere this launcher looks: bash, and it says why.
  const none = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(none.stdout, "bash a\n");
  assert.equal(none.stderr, "why: no Node on PATH or in the install root's runtime\n");

  // An install with --install-dir: the jig on PATH is a link into <root>/versions/<version>/scripts. Only its Node is
  // taken; the project runs its own copy.
  fs.symlinkSync(versionJig, path.join(bin, "jig"));
  const viaPath = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(viaPath.stdout, "bundled a\n", viaPath.stderr);
  assert.equal(viaPath.code, 0);
  fs.rmSync(path.join(bin, "jig"));

  // A jig on PATH that is not a version directory of an install gives no Node.
  fs.symlinkSync(jig, path.join(bin, "jig"));
  assert.equal(proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) }).stdout, "bash a\n");
  fs.rmSync(path.join(bin, "jig"));

  // No jig on PATH (a desktop app's hook): the default root, $HOME/.local/share/jig.
  fs.mkdirSync(path.join(home, ".local", "share"), { recursive: true });
  fs.symlinkSync(root, path.join(home, ".local", "share", "jig"));
  const viaHome = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(viaHome.stdout, "bundled a\n", viaHome.stderr);
  // Git Bash whose HOME is not the profile install.ps1 installed under: the default root under USERPROFILE.
  const elsewhere = path.join(dir, "elsewhere");
  fs.mkdirSync(elsewhere);
  assert.equal(proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: elsewhere }) }).stdout, "bash a\n");
  const viaProfile = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: elsewhere, USERPROFILE: home }) });
  assert.equal(viaProfile.stdout, "bundled a\n", viaProfile.stderr);
  // Run through a link, as .ai/scripts/jig of a linked project is: the same.
  const linked = path.join(dir, "linked");
  fs.symlinkSync(jig, linked);
  assert.equal(proc(linked, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) }).stdout, "bundled a\n");
});

test("with a Node on PATH too, the install's runtime is taken first: the installers place one where PATH's is too old", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const jig = framework(path.join(dir, "project"), { bundle: true });
  fs.writeFileSync(path.join(dir, "project", "scripts", "jig.mjs"), "console.log(process.execPath);\n");
  const bin = toolsOnly(dir, ["bash", "readlink"]);
  // PATH's node is too old: it says so and never runs the bundle.
  fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\necho old node >&2\nexit 1\n", { mode: 0o755 });
  const { versionJig } = machineRoot(dir);
  fs.symlinkSync(versionJig, path.join(bin, "jig"));
  const r = proc(jig, [], { cwd: dir, env: cleanEnv({ PATH: bin }) });
  assert.equal(r.stdout, `${fs.realpathSync(process.execPath)}\n`, r.stderr);
});

test("in a project's copy run by the install's runtime, doctor names the port as the engine", posixOnly, async (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const jig = await withRealBundle(path.join(dir, "project", ".ai", "scripts"));
  const bin = toolsOnly(dir, ["bash", "readlink", "git"]);
  const { versionJig } = machineRoot(dir);
  fs.symlinkSync(versionJig, path.join(bin, "jig"));
  const doctor = proc(jig, ["doctor"], { cwd: path.join(dir, "project"), env: cleanEnv({ PATH: bin, HOME: path.join(dir, "home") }) });
  const bundled = path.join(path.dirname(jig), "jig.mjs").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(doctor.stdout, new RegExp(`^ok {4}engine: port \\(bundle: ${bundled}\\)$`, "m"), doctor.stdout + doctor.stderr);
});

test("only a release's version directory (versions/X.Y.Z) keeps its cache beside the versions", posixOnly, async (t) => {
  // A checkout that merely sits in a directory named versions is not the machine-wide install.
  const dir = fs.realpathSync(tmpDir(t));
  const jig = await withRealBundle(path.join(dir, "versions", "main", "scripts"));
  const home = path.join(dir, "home");
  assert.equal(proc(jig, ["version"], { cwd: dir, env: cleanEnv({ HOME: home }) }).code, 0);
  assert.ok(!fs.existsSync(path.join(dir, "cache")), "no cache/ beside a directory that only happens to be named versions");
  assert.ok(filesUnder(path.join(home, ".cache", "jig", "compile-cache")).length > 0);
});

test("a cache directory that cannot be made changes nothing a person sees", posixOnly, async (t) => {
  const root = fs.realpathSync(tmpDir(t));
  const jig = await withRealBundle(path.join(root, "versions", "9.9.9", "scripts"));
  const env = cleanEnv({ HOME: path.join(root, "home") });
  // A file where the directory would go: Node cannot make the cache, and says so only to its own debug output.
  fs.writeFileSync(path.join(root, "cache"), "");
  const blocked = proc(jig, ["version"], { cwd: root, env });
  assert.equal(fs.statSync(path.join(root, "cache")).isFile(), true);
  fs.rmSync(path.join(root, "cache"));
  const cached = proc(jig, ["version"], { cwd: root, env });
  assert.ok(filesUnder(path.join(root, "cache")).length > 0, "sanity: the cache is made when it can be");
  assert.deepEqual([blocked.code, blocked.stdout, blocked.stderr], [cached.code, cached.stdout, cached.stderr]);
  assert.equal(blocked.stderr, "");
});

test("a signal that stops bash stops the launcher with it", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, {});
  fs.writeFileSync(path.join(dir, "scripts", "jig-bash"), "kill -TERM $$\n", { mode: 0o755 });
  // Through the JavaScript part (an old Node), which waits for bash; the shell part execs it and is bash itself.
  const r = spawnSync(process.execPath, ["--require", oldNode(dir, "20.0.0"), jig], { cwd: dir, env: cleanEnv(), encoding: "utf8" });
  assert.equal(r.signal, "SIGTERM");
});

test("run as `bash scripts/jig` (the session hook calls it so) it decides as when run as a program", posixOnly, (t) => {
  const port = tmpDir(t);
  assert.equal(proc("bash", [framework(port, { bundle: true }), "a"], { cwd: port, env: cleanEnv() }).stdout, "bundled a\n");
  const plain = tmpDir(t);
  const r = proc("bash", [framework(plain, {}), "a"], { cwd: plain, env: cleanEnv() });
  assert.equal(r.stdout, "bash a\n");
  assert.equal(r.code, 3);
});

test("run as `bash jig` with jig found on PATH it finds itself, runs once and is not taken for a source", posixOnly, (t) => {
  for (const layout of [{ bundle: true }, {}]) {
    const dir = tmpDir(t);
    const jig = framework(dir, layout);
    const env = cleanEnv({ PATH: `${path.dirname(jig)}${path.delimiter}${process.env.PATH ?? ""}` });
    const r = proc("bash", ["jig", "a"], { cwd: tmpDir(t), env });
    assert.equal(r.stdout, layout.bundle === true ? "bundled a\n" : "bash a\n");
    assert.equal(r.code, layout.bundle === true ? 0 : 3);
  }
});

/**
 * Sources `script` from `bash -c` with `args`, as Jig UI runs Jig in Git Bash on Windows (`ran()`: the arguments in the
 * environment, a fixed script that sources the launcher), then reports from the caller's shell: the status the source
 * returned, and whether anything of the launcher was left behind. The caller's last line is its own, so the shell's exit
 * code says that the caller went on.
 */
function sourced(script: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = cleanEnv()) {
  const names = args.map((_, i) => `"$JIG_ARG_${i}"`).join(" ");
  const after = 'rc=$?; echo "after rc=$rc set=$(case $- in *[eu]*) echo leaked ;; *) echo clean ;; esac) engine=${JIG_ENGINE-unset} node=${node-unset} fn=$(type -t real_dir)"; exit 0';
  const vars = Object.fromEntries(args.map((a, i) => [`JIG_ARG_${i}`, a]));
  return proc("bash", ["-c", `. ${script} ${names}; ${after}`], { cwd, env: { ...env, ...vars } });
}

test("sourced from bash with arguments (Jig UI on Windows) it runs the port and returns its exit to a caller that goes on", (t) => {
  const dir = tmpDir(t);
  framework(dir, { bundle: true });
  const r = sourced("scripts/jig", ["two words", "x"], dir);
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "bundled two words x\nafter rc=0 set=clean engine=unset node=unset fn=\n");
  assert.equal(r.code, 0);

  fs.writeFileSync(path.join(dir, "scripts", "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" ")); process.exit(5);\n`);
  const failed = sourced("scripts/jig", ["a"], dir);
  assert.equal(failed.stdout, "bundled a\nafter rc=5 set=clean engine=unset node=unset fn=\n");
  assert.equal(failed.code, 0);
});

test("sourced from bash where the port cannot start it runs the bash Jig and returns its exit, leaving nothing behind", (t) => {
  const dir = tmpDir(t);
  framework(dir, {});
  const r = sourced("scripts/jig", ["two words", "x"], dir);
  assert.equal(r.stderr, "why: no scripts/jig.mjs beside the launcher and no installed next/ts dependencies\n");
  assert.equal(r.stdout, "bash two words x\nafter rc=3 set=clean engine=unset node=unset fn=\n");
  assert.equal(r.code, 0);
});

test("sourced through a link, as Jig UI sources the jig on PATH and a linked project's .ai/scripts/jig, it finds the real file", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(path.join(dir, "fw"), { source: true, deps: ["zod", "yaml"] });
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(jig, path.join(bin, "jig"));
  const project = path.join(dir, "project", ".ai");
  fs.mkdirSync(project, { recursive: true });
  fs.symlinkSync(path.dirname(jig), path.join(project, "scripts"));
  const env = cleanEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` });
  const onPath = sourced('"$(command -v jig)"', ["version", "--json"], dir, env);
  assert.equal(onPath.stderr, "");
  assert.equal(onPath.stdout, "source version --json\nafter rc=0 set=clean engine=unset node=unset fn=\n");
  const linked = sourced(".ai/scripts/jig", ["a"], path.join(dir, "project"), env);
  assert.equal(linked.stdout, "source a\nafter rc=0 set=clean engine=unset node=unset fn=\n");
});

test("run through a link it decides from the real file's neighbours, as `.ai/scripts/jig` of a linked project is run", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(path.join(dir, "fw"), { source: true, deps: ["zod", "yaml"] });
  const project = path.join(dir, "project", ".ai");
  fs.mkdirSync(project, { recursive: true });
  fs.symlinkSync(path.dirname(jig), path.join(project, "scripts"));
  fs.symlinkSync(jig, path.join(dir, "jig"));
  for (const entry of [path.join(project, "scripts", "jig"), path.join(dir, "jig")]) {
    const r = proc(entry, ["a"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stderr, "", entry);
    assert.equal(r.stdout, "source a\n", entry);
  }
});

test("this checkout's launcher answers --version as the bash Jig does", () => {
  // The port where this checkout's dependencies are installed (tests/next-ts.t.sh installs them), bash where not.
  const env = cleanEnv();
  const viaLauncher = proc(process.execPath, [launcher, "--version"], { cwd: repoRoot, env });
  const viaBash = proc("bash", [path.join(repoRoot, "scripts", "jig-bash"), "--version"], { cwd: repoRoot, env });
  assert.equal(viaLauncher.code, viaBash.code);
  assert.equal(viaLauncher.stdout, viaBash.stdout);
});

test("jig.cmd decides as the shell part does, with no label or goto, and keeps Git Bash's jig-bash as the fallback", () => {
  // Read everywhere, so a run off Windows still holds the .cmd to the rule; the test below runs it on Windows.
  const text = fs.readFileSync(path.join(repoRoot, "scripts", "jig.cmd"), "utf8");
  assert.ok(!text.includes("\r"), "LF-only");
  const lines = text.split("\n").filter((l) => !/^rem( |$)/.test(l));
  assert.ok(!lines.some((l) => /^:|\bgoto\b/i.test(l)), "no label and no goto");
  const has = (re: RegExp, what: string) => assert.ok(lines.some((l) => re.test(l)), what);
  has(/^for %%I in \("%~dp0\.\.\\\.\."\) do if \/i "%%~nxI"=="versions" if exist "%~dp0\.\.\\\.\.\\\.\.\\runtime\\node\.exe" set "JIG_NODE=/, "the install root's runtime first");
  has(/^if not defined JIG_NODE for %%J in \(jig\.cmd\) do if not "%%~\$PATH:J"=="" for %%I in \("%%~dp\$PATH:J\.\.\\\.\."\) do if \/i "%%~nxI"=="versions" if exist "%%~dpIruntime\\node\.exe" set "JIG_NODE=%%~dpIruntime\\node\.exe"$/, "then the runtime of the install whose jig.cmd is on PATH");
  has(/^if not defined JIG_NODE if defined USERPROFILE if exist "%USERPROFILE%\\\.local\\share\\jig\\runtime\\node\.exe" set "JIG_NODE=%USERPROFILE%\\\.local\\share\\jig\\runtime\\node\.exe"$/, "then the default root's runtime");
  const node = (re: RegExp): number => lines.findIndex((l) => re.test(l));
  assert.ok(node(/^for %%I in/) < node(/%%J in \(jig\.cmd\)/) && node(/%%J in \(jig\.cmd\)/) < node(/%USERPROFILE%/) && node(/%USERPROFILE%/) < node(/%%N in \(node\.exe\)/), "the runtimes before node.exe on PATH");
  has(/^if not defined JIG_NODE for %%N in \(node\.exe\) do if not "%%~\$PATH:N"=="" set "JIG_NODE=%%~\$PATH:N"$/, "then node.exe on PATH");
  has(/^if defined JIG_NODE if exist "%~dp0jig\.mjs" set "JIG_PORT=1"$/, "the bundle beside it");
  has(/^if defined JIG_NODE if exist "%~dp0\.\.\\next\\ts\\src\\cli\\main\.ts" if exist "%~dp0\.\.\\next\\ts\\node_modules\\zod\\package\.json" if exist "%~dp0\.\.\\next\\ts\\node_modules\\yaml\\package\.json" set "JIG_PORT=1"$/, "a checkout with both dependencies");
  has(/^if defined JIG_PORT "%JIG_NODE%" "%~dp0jig" %\*$/, "the port runs this launcher with that Node");
  has(/^if defined JIG_PORT exit \/b %ERRORLEVEL%$/, "and ends with its exit");
  has(/^for \/f "delims=" %%G in \('git --exec-path'\) do set "JIG_GIT_EXEC=%%G"$/, "Git Bash found from git's exec path");
  has(/^set "JIG_SELF=%~dp0jig-bash"$/, "the fallback is the bash dispatcher");
  has(/^set "JIG_ENGINE=no scripts\/jig\.mjs beside the launcher and no installed next\/ts dependencies"$/, "says why bash runs");
  has(/^if not defined JIG_NODE set "JIG_ENGINE=no Node on PATH or in the install root's runtime"$/, "no Node is the reason when there is none");
  const why = lines.findIndex((l) => l.startsWith('set "JIG_ENGINE='));
  assert.ok(why > lines.findIndex((l) => l.startsWith("if defined JIG_PORT exit")), "the reason is set only on the way to bash");
  has(/^"%JIG_BASH%" "%JIG_SELF%" %\*$/, "run by Git Bash");
  has(/^if not exist "%~dp0jig-bash" if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" for \/f "usebackq delims=" %%V in \("%~dp0VERSION"\) do echo jig %%V$/, "without jig-bash, `version` alone is answered from VERSION");
  has(/^if not exist "%~dp0jig-bash" if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" exit \/b 0$/, "and ends there");
  const answered = lines.findIndex((l) => l.includes('do echo jig %%V'));
  assert.ok(answered > lines.findIndex((l) => l.startsWith("if defined JIG_PORT exit")) && answered < lines.findIndex((l) => l.startsWith("for /f \"delims=\" %%G")), "only where the port cannot start, before Git Bash is looked for");
  const port = lines.findIndex((l) => l.startsWith("if defined JIG_PORT exit"));
  const bash = lines.findIndex((l) => l.startsWith('"%JIG_BASH%"'));
  assert.ok(port >= 0 && bash > port, "the port is tried before bash");
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd starts the port where it can start and Git Bash's jig-bash elsewhere", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const cmd = (dir: string): { code: number; stdout: string } => {
    fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), path.join(dir, "scripts", "jig.cmd"));
    const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", path.join(dir, "scripts", "jig.cmd"), "a", "b"], { cwd: dir, env: cleanEnv() });
    return { code: r.code, stdout: r.stdout.replace(/\r\n/g, "\n") };
  };
  const bundled = tmpDir(t);
  framework(bundled, { bundle: true });
  assert.equal(cmd(bundled).stdout, "bundled a b\n");
  const source = tmpDir(t);
  framework(source, { source: true, deps: ["zod", "yaml"] });
  assert.equal(cmd(source).stdout, "source a b\n");
  const plain = tmpDir(t);
  framework(plain, { source: true });
  const b = cmd(plain);
  assert.equal(b.stdout, "bash a b\n");
  assert.equal(b.code, 3);
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd without jig-bash and without node.exe answers `jig version` from VERSION, as 0.51.2's self-update probes it", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const dir = tmpDir(t);
  framework(dir, { bundle: true });
  fs.rmSync(path.join(dir, "scripts", "jig-bash"));
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.2.3\n");
  const launcherCmd = path.join(dir, "scripts", "jig.cmd");
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), launcherCmd);
  const rest = (process.env["PATH"] ?? "").split(";").filter((d) => d !== "" && !fs.existsSync(path.join(d, "node.exe")) && !fs.existsSync(path.join(d, "jig.cmd")));
  const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcherCmd, "version"], { cwd: dir, env: cleanEnv({ PATH: rest.join(";"), USERPROFILE: dir }) });
  assert.deepEqual([r.stdout.replace(/\r\n/g, "\n"), r.code], ["jig 1.2.3\n", 0]);
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd of a project's copy with no node.exe on PATH takes the install's runtime: the jig.cmd on PATH's, else the default root's", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const dir = tmpDir(t);
  const project = path.join(dir, "project");
  framework(project, { bundle: true });
  const launcherCmd = path.join(project, "scripts", "jig.cmd");
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), launcherCmd);
  // The install sits at the default root of one profile; the other profile has none.
  const profile = path.join(dir, "profile");
  const other = path.join(dir, "other");
  fs.mkdirSync(other);
  const root = path.join(profile, ".local", "share", "jig");
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(root, "runtime", "node.exe"));
  const scripts = path.join(root, "versions", "9.9.9", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "jig.cmd"), "@echo the global jig ran\r\n@exit /b 9\r\n");
  const rest = (process.env["PATH"] ?? "")
    .split(";")
    .filter((d) => d !== "" && !fs.existsSync(path.join(d, "node.exe")) && !fs.existsSync(path.join(d, "jig.cmd")));
  const cmd = (first: readonly string[], userProfile: string): { code: number; stdout: string } => {
    const env = cleanEnv({ PATH: [...first, ...rest].join(";"), USERPROFILE: userProfile });
    const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcherCmd, "a"], { cwd: dir, env });
    return { code: r.code, stdout: r.stdout.replace(/\r\n/g, "\n") };
  };
  const none = cmd([], other);
  assert.equal(none.stdout, "bash a\n");
  assert.equal(none.code, 3);
  assert.equal(cmd([scripts], other).stdout, "bundled a\n", "the runtime of the install whose jig.cmd is on PATH; never its jig");
  assert.equal(cmd([], profile).stdout, "bundled a\n", "the default root's runtime");
});

test("a reader that closes the pipe early ends the port quietly, as SIGPIPE ends bash", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [path.join(repoRoot, "scripts", "jig-next-ts"), "help"], { cwd: repoRoot, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  let err = "";
  child.stderr.on("data", (d: Buffer) => (err += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
  assert.equal(err, "");
  assert.equal(code, 141);
});

test("a closed stderr ends the port quietly too, as SIGPIPE ends bash whichever stream it wrote", async () => {
  const { spawn } = await import("node:child_process");
  // An unknown command prints the usage and its refusal on stderr only.
  const child = spawn(process.execPath, [path.join(repoRoot, "scripts", "jig-next-ts"), "bogus"], { cwd: repoRoot, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.destroy();
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
  assert.equal(out, "");
  assert.equal(code, 141);
});
