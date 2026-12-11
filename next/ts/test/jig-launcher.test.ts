// scripts/jig, the launcher of Jig: the TypeScript port where it can start, a clear error elsewhere (there is no bash
// Jig to fall back on). The shell part decides from the files beside it; the JavaScript part does the same for a Node
// too old for the port. Where the port cannot start, `jig version` alone still answers, from scripts/VERSION.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { bundle } from "../tools/bundle.ts";
import { cleanEnv, type Proc, proc, repoRoot, tmpDir } from "./helpers.ts";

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
 * A framework directory under `dir`: `scripts/jig` (this checkout's launcher) and what `layout` asks for, each of which
 * prints its name and its arguments. Returns the launcher.
 */
function framework(dir: string, layout: Layout): string {
  const scripts = path.join(dir, "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  const jig = path.join(scripts, "jig");
  fs.copyFileSync(launcher, jig);
  fs.chmodSync(jig, 0o755);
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
    const r = proc("git", ["ls-files", "-s", "--", "scripts/jig"], { cwd: repoRoot });
    assert.match(r.stdout, /^100755 [0-9a-f]+ 0\tscripts\/jig\n$/);
  } else {
    assert.ok(fs.statSync(launcher).mode & 0o100, "executable bit");
  }
  const lines = fs.readFileSync(launcher, "utf8").split("\n");
  assert.equal(lines[0], "#!/bin/sh -");
  assert.equal(lines[1], "':' /*");
  const closing = lines.indexOf("*/");
  assert.ok(closing > 2, "the comment is closed on a line of its own");
  assert.ok(!lines.slice(0, closing).some((line) => line.includes("*/")), "no star-slash inside the shell part");
});

test("jig.mjs beside the launcher wins over the source, in a package of either module type", (t) => {
  for (const type of ["commonjs", "module"]) {
    const dir = tmpDir(t);
    const jig = framework(dir, { bundle: true, source: true, deps: ["zod", "yaml"] });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type }));
    fs.writeFileSync(path.join(dir, "scripts", "package.json"), JSON.stringify({ type }));
    const r = proc(process.execPath, [jig, "a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stderr, "");
    assert.equal(r.stdout, "bundled a b\n", type);
  }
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

/** What the JavaScript part names as the installer: install.ps1 on Windows, install.sh elsewhere. */
const installer = process.platform === "win32"
  ? "irm https://raw.githubusercontent.com/fapost-jig/jig/main/install.ps1 | iex (in PowerShell)"
  : "curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash";

const NO_NODE = /^jig: error: no Node 22\.18 or later, neither on PATH nor in the runtime of the machine-wide install; install Node 22\.18 or later, or run the installer again: curl -fsSL https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.sh \| bash\n$/;
const NO_BUNDLE = /^jig: error: no scripts\/jig\.mjs beside the launcher; run the installer again: curl -fsSL https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.sh \| bash\n$/;
const NO_DEPS = /^jig: error: the dependencies of this checkout are not installed; run: npm ci --ignore-scripts, in \S*[/\\]next[/\\]ts\n$/;

test("a checkout without its dependencies, or with only one of them, fails and says to install them: a half-installed port is never started", posixOnly, (t) => {
  for (const deps of [[], ["zod"], ["yaml"]]) {
    const dir = tmpDir(t);
    const jig = framework(dir, { source: true, deps });
    const r = proc(jig, ["a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stdout, "", deps.join(","));
    assert.match(r.stderr, NO_DEPS, deps.join(","));
    assert.ok(r.stderr.includes(path.join(fs.realpathSync(dir), "next", "ts")), "the directory to run it in");
    assert.equal(r.code, 1, deps.join(","));
  }
});

test("a copy with neither the bundle nor the sources fails and names the installer", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, {});
  const r = proc(jig, ["two words", "x"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.stdout, "");
  assert.match(r.stderr, NO_BUNDLE);
  assert.equal(r.code, 1);
});

test("with no node on PATH the bundle is not tried: the run fails and names the installer", posixOnly, (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  const bin = toolsOnly(dir, ["bash", "basename"]);
  const r = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin }) });
  assert.equal(r.stdout, "");
  assert.match(r.stderr, NO_NODE);
  assert.equal(r.code, 1);
});

test("where the port cannot start, `jig version` alone is answered from scripts/VERSION as 0.51.2's self-update probes it", posixOnly, (t) => {
  const answer = ["jig 1.2.3\n", 0];
  // No Node at all.
  const none = tmpDir(t);
  const noNode = framework(none, { bundle: true });
  fs.writeFileSync(path.join(none, "scripts", "VERSION"), "1.2.3\r\n");
  const bin = toolsOnly(none, ["bash", "tr"]);
  const r = proc(noNode, ["version"], { cwd: none, env: cleanEnv({ PATH: bin }) });
  assert.deepEqual([r.stdout, r.code], answer);
  assert.equal(r.stderr, "");
  // As 0.51.2 runs it: `"$global" version` from bash, and through `bash jig`.
  const viaBash = proc(path.join(bin, "bash"), [noNode, "version"], { cwd: none, env: cleanEnv({ PATH: bin }) });
  assert.deepEqual([viaBash.stdout, viaBash.code], answer);
  // A Node too old for the port.
  const old = proc(process.execPath, ["--require", oldNode(none, "20.1.0"), noNode, "version"], { cwd: none, env: cleanEnv() });
  assert.deepEqual([old.stdout, old.code], answer);
  // A Node, and neither the bundle nor the dependencies: a copy with no bundle, and a checkout without its dependencies.
  for (const layout of [{}, { source: true, deps: ["zod"] }]) {
    const dir = tmpDir(t);
    const jig = framework(dir, layout);
    fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.2.3\n");
    for (const run of [proc(jig, ["version"], { cwd: dir, env: cleanEnv() }), proc(process.execPath, [jig, "version"], { cwd: dir, env: cleanEnv() })]) {
      assert.deepEqual([run.stdout, run.code], answer, JSON.stringify(layout));
      assert.equal(run.stderr, "");
    }
    // Only `version` alone: anything else is the error.
    const more = proc(jig, ["version", "--json"], { cwd: dir, env: cleanEnv() });
    assert.equal(more.code, 1);
    assert.equal(more.stdout, "");
    assert.notEqual(more.stderr, "");
  }
  // Without a VERSION file there is nothing to answer from.
  const bare = tmpDir(t);
  const none2 = proc(framework(bare, {}), ["version"], { cwd: bare, env: cleanEnv() });
  assert.deepEqual([none2.stdout, none2.code], ["", 1]);
});

test("a Node too old for the port fails and names the installer, and where the port can start it is let through", (t) => {
  const dir = tmpDir(t);
  const jig = framework(dir, { bundle: true });
  for (const version of ["18.20.0", "22.17.9", "23.5.9"]) {
    const r = proc(process.execPath, ["--require", oldNode(dir, version), jig, "a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stdout, "", version);
    assert.equal(r.stderr.replace(/\r\n/g, "\n"), `jig: error: no Node 22.18 or later: Node v${version} is older than 22.18, and the machine-wide install has none in its runtime; install Node 22.18 or later, or run the installer again: ${installer}\n`, version);
    assert.equal(r.code, 1, version);
  }
  const fine = proc(process.execPath, ["--require", oldNode(dir, "22.18.0"), jig, "a"], { cwd: dir, env: cleanEnv() });
  assert.equal(fine.stdout, "bundled a\n");
});

test("run by node itself (a detached run of the port starts itself so), the JavaScript part decides alone and says the same", (t) => {
  const port = tmpDir(t);
  const r = proc(process.execPath, [framework(port, { source: true, deps: ["zod", "yaml"] }), "a"], { cwd: port, env: cleanEnv() });
  assert.equal(r.stdout, "source a\n");
  const plain = tmpDir(t);
  const half = proc(process.execPath, [framework(plain, { source: true, deps: ["zod"] }), "a"], { cwd: plain, env: cleanEnv() });
  assert.equal(half.stdout, "");
  assert.match(half.stderr.replace(/\r\n/g, "\n"), NO_DEPS);
  assert.equal(half.code, 1);
  const bare = tmpDir(t);
  const none = proc(process.execPath, [framework(bare, {}), "a"], { cwd: bare, env: cleanEnv() });
  assert.equal(none.stderr.replace(/\r\n/g, "\n"), `jig: error: no scripts/jig.mjs beside the launcher; run the installer again: ${installer}\n`);
  assert.equal(none.code, 1);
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

/** A launcher in `scripts` with the real bundle beside it. Returns the launcher. */
async function withRealBundle(scripts: string): Promise<string> {
  fs.mkdirSync(scripts, { recursive: true });
  const jig = path.join(scripts, "jig");
  fs.copyFileSync(launcher, jig);
  fs.chmodSync(jig, 0o755);
  fs.copyFileSync(await realBundle(), path.join(scripts, "jig.mjs"));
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

  // No runtime anywhere this launcher looks: the run fails, and says so.
  const none = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(none.stdout, "");
  assert.match(none.stderr, NO_NODE);
  assert.equal(none.code, 1);

  // An install with --install-dir: the jig on PATH is a link into <root>/versions/<version>/scripts. Only its Node is
  // taken; the project runs its own copy.
  fs.symlinkSync(versionJig, path.join(bin, "jig"));
  const viaPath = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(viaPath.stdout, "bundled a\n", viaPath.stderr);
  assert.equal(viaPath.code, 0);
  fs.rmSync(path.join(bin, "jig"));

  // A jig on PATH that is not a version directory of an install gives no Node.
  fs.symlinkSync(jig, path.join(bin, "jig"));
  assert.equal(proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) }).code, 1);
  fs.rmSync(path.join(bin, "jig"));

  // No jig on PATH (a desktop app's hook): the default root, $HOME/.local/share/jig.
  fs.mkdirSync(path.join(home, ".local", "share"), { recursive: true });
  fs.symlinkSync(root, path.join(home, ".local", "share", "jig"));
  const viaHome = proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(viaHome.stdout, "bundled a\n", viaHome.stderr);
  // Git Bash whose HOME is not the profile install.ps1 installed under: the default root under USERPROFILE.
  const elsewhere = path.join(dir, "elsewhere");
  fs.mkdirSync(elsewhere);
  assert.equal(proc(jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: elsewhere }) }).code, 1);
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

test("run as `bash scripts/jig` (the session hook calls it so) it decides as when run as a program", posixOnly, (t) => {
  const port = tmpDir(t);
  assert.equal(proc("bash", [framework(port, { bundle: true }), "a"], { cwd: port, env: cleanEnv() }).stdout, "bundled a\n");
  const plain = tmpDir(t);
  const r = proc("bash", [framework(plain, {}), "a"], { cwd: plain, env: cleanEnv() });
  assert.equal(r.stdout, "");
  assert.match(r.stderr, NO_BUNDLE);
  assert.equal(r.code, 1);
});

test("run as `bash jig` with jig found on PATH it finds itself, runs once and is not taken for a source", posixOnly, (t) => {
  for (const layout of [{ bundle: true }, {}]) {
    const dir = tmpDir(t);
    const jig = framework(dir, layout);
    const env = cleanEnv({ PATH: `${path.dirname(jig)}${path.delimiter}${process.env.PATH ?? ""}` });
    const r = proc("bash", ["jig", "a"], { cwd: tmpDir(t), env });
    assert.equal(r.stdout, layout.bundle === true ? "bundled a\n" : "");
    assert.equal(r.code, layout.bundle === true ? 0 : 1);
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
  const after = 'rc=$?; echo "after rc=$rc set=$(case $- in (*[eu]*) echo leaked ;; (*) echo clean ;; esac) engine=${JIG_ENGINE-unset} node=${node-unset} fn=$(type -t real_dir)"; exit 0';
  const vars = Object.fromEntries(args.map((a, i) => [`JIG_ARG_${i}`, a]));
  // --norc: a bash whose stdin is a socket (Node's pipes are, on macOS) takes itself for one started by rshd and reads
  // ~/.bashrc, even without HOME; the macOS runner's runs `brew shellenv`, which fails there.
  return proc("bash", ["--norc", "-c", `. ${script} ${names}; ${after}`], { cwd, env: { ...env, ...vars } });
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

test("sourced from bash where the port cannot start it fails with its message and returns the exit, leaving nothing behind", posixOnly, (t) => {
  const dir = tmpDir(t);
  framework(dir, {});
  const r = sourced("scripts/jig", ["two words", "x"], dir);
  assert.match(r.stderr, NO_BUNDLE);
  assert.equal(r.stdout, "after rc=1 set=clean engine=unset node=unset fn=\n");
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

test("this checkout's launcher answers --version with the version of scripts/VERSION", () => {
  // The port runs from this checkout's sources: its dependencies are installed (tests/next-ts.t.sh installs them). A
  // checkout of git adds the revision it is at, as `+<hash>`.
  const r = proc(process.execPath, [launcher, "--version"], { cwd: repoRoot, env: cleanEnv() });
  assert.equal(r.code, 0, r.stderr);
  const version = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
  assert.ok(r.stdout === `jig ${version}\n` || new RegExp(`^jig ${version.replace(/\./g, "\\.")}\\+[0-9a-f]+\\n$`).test(r.stdout), r.stdout);
});

// A root of the machine-wide install whose Node step was cut off (task launcher-heals-runtime): the launcher runs the
// installer's runtime-only step itself, once, then the call goes on with the Node it placed.

interface HealRoot {
  /** The install root. */
  readonly root: string;
  /** The launcher in the root's scripts/ (a version directory's, or 0.51.2's checkout's). */
  readonly jig: string;
  /** The installer the launcher is to run. */
  readonly installer: string;
  /** One line per run of the installer: its arguments, and whether JIG_RUNTIME_HANDOVER was set. */
  readonly runs: string;
}

/**
 * A root under `dir` with no runtime/: `versions` lays it out as the installers do (<root>/versions/9.9.9), `legacy` as
 * 0.51.2's single checkout (a .git directory, no versions/). Beside the launcher a bundle that prints its arguments, and
 * no other Jig. The installer is a stand-in: it records its run, says something on stdout, waits
 * `delay` seconds and writes <root>/runtime/bin/node, which runs this run's Node, unless `places` is false.
 */
function healRoot(root: string, layout: "versions" | "legacy", opts: { places?: boolean; delay?: number } = {}): HealRoot {
  const dir = layout === "versions" ? path.join(root, "versions", "9.9.9") : root;
  const scripts = path.join(dir, "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  if (layout === "legacy") fs.mkdirSync(path.join(root, ".git"));
  const jig = path.join(scripts, "jig");
  fs.copyFileSync(launcher, jig);
  fs.chmodSync(jig, 0o755);
  fs.writeFileSync(path.join(scripts, "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "));\n`);
  fs.writeFileSync(path.join(scripts, "VERSION"), "1.2.3\n");
  const runs = path.join(path.dirname(root), `${path.basename(root)}-installer-runs`);
  // A wrapper, not a link: the runtime is then another file than the Node that runs the tests.
  const place =
    opts.places === false
      ? ":"
      : `mkdir -p "$3/runtime/bin" && printf '#!/bin/sh\\nexec %s "$@"\\n' '${process.execPath}' > "$3/runtime/bin/node" && chmod +x "$3/runtime/bin/node"`;
  const installer = path.join(dir, "install.sh");
  fs.writeFileSync(
    installer,
    `echo "$* handover=\${JIG_RUNTIME_HANDOVER:-}" >> '${runs}'\necho "installer stdout"\nsleep ${opts.delay ?? 0}\n${place}\nexit 0\n`,
    { mode: 0o755 },
  );
  return { root, jig, installer, runs };
}

const runsOf = (h: HealRoot): string[] => (fs.existsSync(h.runs) ? fs.readFileSync(h.runs, "utf8").split("\n").filter((l) => l !== "") : []);

/** A PATH with only the tools the shell part and the stand-in installer use: no node, no jig. */
const healTools = (dir: string): string => toolsOnly(dir, ["bash", "readlink", "mkdir", "cat", "rm", "rmdir", "mv", "sleep", "uname", "chmod", "tr"]);

test("a version directory's root with no Node places one on the next call, says so on stderr, and runs the port with it", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  const env = cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") });
  const r = proc(h.jig, ["a", "b"], { cwd: dir, env });
  assert.equal(r.stdout, "bundled a b\n", r.stderr);
  assert.equal(r.code, 0);
  const command = `bash '${h.installer}' --runtime-only --install-dir '${h.root}'`;
  assert.equal(r.stderr, `jig: no Node 22.18 or later, neither in ${h.root}/runtime nor on PATH; placing one there: ${command}\ninstaller stdout\n`);
  assert.deepEqual(runsOf(h), [`--runtime-only --install-dir ${h.root} handover=1`]);
  assert.ok(!fs.existsSync(path.join(h.root, ".runtime.new-lock")), "the lock is gone");
  // The next call finds the runtime: no installer, nothing on stderr.
  const again = proc(h.jig, ["c"], { cwd: dir, env });
  assert.deepEqual([again.stdout, again.stderr], ["bundled c\n", ""]);
  assert.equal(runsOf(h).length, 1);
});

test("0.51.2's single checkout at the default root heals as a version directory's root does; elsewhere it never downloads", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const home = path.join(dir, "home");
  const h = healRoot(path.join(home, ".local", "share", "jig"), "legacy");
  const bin = healTools(dir);
  // The same checkout with HOME elsewhere is not the machine's root (as jig_global_node_handover): a framework clone.
  const elsewhere = proc(h.jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: path.join(dir, "other") }) });
  assert.equal(elsewhere.code, 1);
  assert.equal(elsewhere.stdout, "");
  assert.match(elsewhere.stderr, /^jig: error: no Node 22\.18 or later, neither on PATH nor in the runtime of the machine-wide install; .*curl -fsSL https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.sh \| bash\n$/);
  assert.deepEqual(runsOf(h), []);
  const r = proc(h.jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: home }) });
  assert.equal(r.stdout, "bundled a\n", r.stderr);
  assert.deepEqual(runsOf(h), [`--runtime-only --install-dir ${h.root} handover=1`]);
});

test("a heal that places no Node names the exact command and fails, never warning and running something else", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  // The installer ends 0 having placed nothing, as install.sh does when its download fails.
  const h = healRoot(path.join(dir, "install"), "versions", { places: false });
  const env = cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") });
  const command = `bash '${h.installer}' --runtime-only --install-dir '${h.root}'`;
  const r = proc(h.jig, ["a"], { cwd: dir, env });
  assert.deepEqual([r.stdout, r.code], ["", 1]);
  assert.ok(r.stderr.endsWith(`jig: error: could not place Node 22.18 or later in ${h.root}/runtime; run: ${command}\n`), r.stderr);
  // Once per call: the next call tries again, once.
  proc(h.jig, ["a"], { cwd: dir, env });
  assert.equal(runsOf(h).length, 2);
  // A runtime/ the installer leaves as it is: the command alone would not help.
  fs.mkdirSync(path.join(h.root, "runtime"));
  const broken = proc(h.jig, ["a"], { cwd: dir, env });
  assert.ok(broken.stderr.endsWith(`run: remove ${h.root}/runtime, then ${command}\n`), broken.stderr);
  // `jig version` alone still answers, and heals nothing.
  const before = runsOf(h).length;
  const version = proc(h.jig, ["version"], { cwd: dir, env });
  assert.deepEqual([version.stdout, version.code], ["jig 1.2.3\n", 0]);
  assert.equal(runsOf(h).length, before);
});

test("a project's copy with no Node anywhere never downloads: it names the installer and fails", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const home = path.join(dir, "home");
  // A machine root without a runtime is there too: still nothing is downloaded from a project.
  const h = healRoot(path.join(home, ".local", "share", "jig"), "versions");
  const project = path.join(dir, "project");
  const jig = framework(project, { bundle: true });
  const r = proc(jig, ["a"], { cwd: project, env: cleanEnv({ PATH: healTools(dir), HOME: home }) });
  assert.deepEqual([r.stdout, r.code], ["", 1]);
  assert.match(r.stderr, /^jig: error: no Node 22\.18 or later, neither on PATH nor in the runtime of the machine-wide install; install Node 22\.18 or later, or run the installer again: curl -fsSL https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.sh \| bash\n$/);
  assert.deepEqual(runsOf(h), []);
  assert.ok(!fs.existsSync(path.join(h.root, ".runtime.new-lock")));
});

test("`jig version` alone, and a run inside an installer's own, never heal", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  const env = cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") });
  const version = proc(h.jig, ["version"], { cwd: dir, env });
  assert.deepEqual([version.stdout, version.stderr, version.code], ["jig 1.2.3\n", "", 0]);
  const inside = proc(h.jig, ["a"], { cwd: dir, env: { ...env, JIG_RUNTIME_HANDOVER: "1" } });
  assert.notEqual(inside.code, 0);
  assert.deepEqual(runsOf(h), []);
});

test("two calls at once download once: the second waits for the first's installer, then runs with its Node", posixOnly, async (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions", { delay: 2 });
  const env = cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") });
  const { spawn } = await import("node:child_process");
  const run = (arg: string): Promise<Proc> =>
    new Promise((resolve) => {
      const child = spawn(h.jig, [arg], { cwd: dir, env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("close", (code) => resolve({ code: code ?? 128, stdout, stderr }));
    });
  const [first, second] = await Promise.all([run("one"), run("two")]);
  assert.equal(first.stdout, "bundled one\n", first.stderr);
  assert.equal(second.stdout, "bundled two\n", second.stderr);
  assert.equal(runsOf(h).length, 1, "one download");
  assert.match(first.stderr + second.stderr, /jig: another jig is placing Node in .*\/runtime; waiting for it; if none is running, delete .*\/\.runtime\.new-lock\/owner\n/);
});

test("a lock left by a call that is gone is taken over at once", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.ok(gone !== undefined && gone > 0);
  fs.mkdirSync(path.join(h.root, ".runtime.new-lock"));
  fs.writeFileSync(path.join(h.root, ".runtime.new-lock", "owner"), `${gone}\n`);
  const r = proc(h.jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") }) });
  assert.equal(r.stdout, "bundled a\n", r.stderr);
  assert.ok(!r.stderr.includes("waiting"), r.stderr);
  assert.equal(runsOf(h).length, 1);
});

test("the lock is claimed by an exclusive create: a mkdir that succeeds on an existing directory still lets one call download", posixOnly, async (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions", { delay: 2 });
  const bin = healTools(dir);
  // uutils' mkdir (Ubuntu 25.10 and later) succeeds where the directory is there already (adr-20261023-a-claim-is-an-exclusive-create).
  fs.rmSync(path.join(bin, "mkdir"));
  const real = spawnSync("sh", ["-c", "command -v mkdir"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(bin, "mkdir"), `#!/bin/sh\nfor a in "$@"; do last=$a; done\n[ -d "$last" ] && exit 0\nexec ${real} "$@"\n`, { mode: 0o755 });
  const env = cleanEnv({ PATH: bin, HOME: path.join(dir, "home") });
  const { spawn } = await import("node:child_process");
  const run = (arg: string): Promise<string> =>
    new Promise((resolve) => {
      const child = spawn(h.jig, [arg], { cwd: dir, env });
      let stdout = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      child.on("close", () => resolve(stdout));
    });
  assert.deepEqual(await Promise.all([run("one"), run("two")]), ["bundled one\n", "bundled two\n"]);
  assert.equal(runsOf(h).length, 1, "one download");
});

test("a lock jig.cmd left (an owner folder, no pid) is let go after the wait, and the next call heals", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  fs.mkdirSync(path.join(h.root, ".runtime.new-lock", "owner"), { recursive: true });
  const env = cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home"), JIG_HEAL_WAIT: "1" });
  const first = proc(h.jig, ["a"], { cwd: dir, env });
  assert.deepEqual([first.stdout, first.code], ["", 1]);
  assert.match(first.stderr, /waiting for it; if none is running, delete .*\/\.runtime\.new-lock\/owner\n/);
  assert.ok(!fs.existsSync(path.join(h.root, ".runtime.new-lock")), "let go");
  const second = proc(h.jig, ["b"], { cwd: dir, env });
  assert.equal(second.stdout, "bundled b\n", second.stderr);
  // A limit that is no number of seconds is the ten minutes, never a wait without end: here the runtime is there.
  assert.equal(proc(h.jig, ["c"], { cwd: dir, env: { ...env, JIG_HEAL_WAIT: "10m" } }).stdout, "bundled c\n");
  // The JavaScript part lets such a lock go as well.
  const js = healRoot(path.join(dir, "other"), "versions");
  fs.mkdirSync(path.join(js.root, ".runtime.new-lock", "owner"), { recursive: true });
  const old = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), js.jig, "a"], { cwd: dir, env });
  assert.equal(old.code, 1, old.stderr);
  assert.ok(!fs.existsSync(path.join(js.root, ".runtime.new-lock")), "let go by the JavaScript part");
});

test("only a release's version directory is a root: a clone in a folder named versions never downloads", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "src"), "versions");
  const clone = path.join(dir, "src", "versions", "jig");
  fs.renameSync(path.join(dir, "src", "versions", "9.9.9"), clone);
  const r = proc(path.join(clone, "scripts", "jig"), ["a"], { cwd: dir, env: cleanEnv({ PATH: healTools(dir), HOME: path.join(dir, "home") }) });
  assert.deepEqual([r.stdout, r.code], ["", 1]);
  assert.match(r.stderr, /^jig: error: no Node 22\.18 or later, neither on PATH /);
  assert.deepEqual(runsOf(h), []);
  // The JavaScript part, with a Node too old, holds to the same.
  const old = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), path.join(clone, "scripts", "jig"), "a"], { cwd: dir, env: cleanEnv({ HOME: path.join(dir, "home") }) });
  assert.equal(old.code, 1);
  assert.deepEqual(runsOf(h), []);
});

test("a root this user cannot write fails at once with the command, never waiting on a lock it cannot make", posixOnly, (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  const bin = healTools(dir);
  fs.chmodSync(h.root, 0o555);
  const started = Date.now();
  let r: Proc;
  try {
    r = proc(h.jig, ["a"], { cwd: dir, env: cleanEnv({ PATH: bin, HOME: path.join(dir, "home") }) });
  } finally {
    // Before tmpDir's cleanup, which cannot empty a directory it may not write.
    fs.chmodSync(h.root, 0o755);
  }
  assert.ok(Date.now() - started < 5000, "no wait");
  assert.deepEqual([r.stdout, r.code], ["", 1]);
  assert.ok(!r.stderr.includes("waiting"), r.stderr);
  assert.match(r.stderr, /could not place Node 22\.18 or later in .*; run: bash /);
  assert.deepEqual(runsOf(h), []);
});

test("a Node on PATH too old for the port heals the root from the JavaScript part, and the call runs on the runtime's Node", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  fs.writeFileSync(path.join(path.dirname(h.jig), "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "), process.versions.node);\n`);
  const env = cleanEnv({ HOME: path.join(dir, "home") });
  const r = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), h.jig, "a"], { cwd: dir, env });
  assert.equal(r.stdout, `bundled a ${process.versions.node}\n`, r.stderr);
  assert.equal(r.code, 0);
  const command = `bash '${h.installer}' --runtime-only --install-dir '${h.root}'`;
  assert.equal(r.stderr, `jig: Node v20.1.0 is older than 22.18, and ${h.root}/runtime has no Node; placing one there: ${command}\ninstaller stdout\n`);
  assert.deepEqual(runsOf(h), [`--runtime-only --install-dir ${h.root} handover=1`]);
  // A runtime there already, not this Node: the call goes to it, nothing is placed.
  const again = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), h.jig, "b"], { cwd: dir, env });
  assert.deepEqual([again.stdout, again.stderr], [`bundled b ${process.versions.node}\n`, ""]);
  assert.equal(runsOf(h).length, 1);
  // A runtime that is this very Node is too old itself: no loop, no download, the command to run.
  fs.rmSync(path.join(h.root, "runtime"), { recursive: true });
  fs.mkdirSync(path.join(h.root, "runtime", "bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(h.root, "runtime", "bin", "node"));
  const same = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), h.jig, "c"], { cwd: dir, env });
  assert.deepEqual([same.stdout, same.code], ["", 1]);
  assert.ok(same.stderr.endsWith(`run: remove ${h.root}/runtime, then ${command}\n`), same.stderr);
  assert.equal(runsOf(h).length, 1);
  // A project's copy never downloads: it names the installer.
  const project = path.join(dir, "project");
  const jig = framework(project, { bundle: true });
  const copy = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), jig, "a"], { cwd: dir, env });
  assert.deepEqual([copy.stdout, copy.code], ["", 1]);
  assert.match(copy.stderr, /^jig: error: no Node 22\.18 or later: Node v20\.1\.0 is older than 22\.18, .*install\.sh \| bash\n$/);
});

test("jig.cmd decides as the shell part does, with no label or goto, and falls back on nothing but an error", () => {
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
  assert.ok(!lines.some((l) => /jig-bash|JIG_BASH|JIG_SELF|JIG_ENGINE|git --exec-path/.test(l)), "no bash Jig to hand the run to");
  const fix = "irm https://raw.githubusercontent.com/fapost-jig/jig/main/install.ps1 \\^\\| iex 1>&2";
  has(new RegExp(`^if defined JIG_HEAL if not defined JIG_ROOT echo jig: error: no Node 22\\.18 or later, neither on PATH nor in the runtime of the machine-wide install; install Node 22\\.18 or later, or run the installer again: ${fix}$`), "a root that cannot heal names the installer");
  has(/^if defined JIG_HEAL if not defined JIG_ROOT exit \/b 1$/, "and fails");
  has(/^if defined JIG_ROOT if not defined JIG_NODE if exist "%JIG_ROOT%\\runtime\\" echo jig: error: could not place Node 22\.18 or later in %JIG_ROOT%\\runtime; run: remove %JIG_ROOT%\\runtime, then %JIG_FIX% 1>&2$/, "a failed heal over an existing runtime\\ says to remove it");
  has(/^if defined JIG_ROOT if not defined JIG_NODE if not exist "%JIG_ROOT%\\runtime\\" echo jig: error: could not place Node 22\.18 or later in %JIG_ROOT%\\runtime; run: %JIG_FIX% 1>&2$/, "a failed heal names the command");
  has(/^if defined JIG_ROOT if not defined JIG_NODE exit \/b 1$/, "and is an error, never a warning");
  has(/^if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" for \/f "usebackq delims=" %%V in \("%~dp0VERSION"\) do echo jig %%V$/, "where the port cannot start, `version` alone is answered from VERSION");
  has(/^if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" exit \/b 0$/, "and ends there");
  has(/^if not defined JIG_NODE echo jig: error: no Node 22\.18 or later, neither on PATH nor in the runtime of the machine-wide install; install Node 22\.18 or later, or run the installer again: irm https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.ps1 \^\| iex 1>&2$/, "no Node names the installer");
  has(/^if exist "%~dp0\.\.\\next\\ts\\src\\cli\\main\.ts" echo jig: error: the dependencies of this checkout are not installed; run: npm ci --ignore-scripts, in %~dp0\.\.\\next\\ts 1>&2$/, "a checkout without its dependencies says to install them");
  has(/^echo jig: error: no scripts\/jig\.mjs beside the launcher; run the installer again: irm https:\/\/raw\.githubusercontent\.com\/fapost-jig\/jig\/main\/install\.ps1 \^\| iex 1>&2$/, "a copy with no bundle names the installer");
  assert.equal(lines[lines.length - 2], "exit /b 1", "the last line of a run that cannot start the port is a failure");
  const answered = lines.findIndex((l) => l.includes("do echo jig %%V"));
  assert.ok(answered > lines.findIndex((l) => l.startsWith("if defined JIG_PORT exit")), "only where the port cannot start");
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd starts the port where it can start and fails with a message elsewhere", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const cmd = (dir: string): { code: number; stdout: string; stderr: string } => {
    fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), path.join(dir, "scripts", "jig.cmd"));
    const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", path.join(dir, "scripts", "jig.cmd"), "a", "b"], { cwd: dir, env: cleanEnv() });
    return { code: r.code, stdout: r.stdout.replace(/\r\n/g, "\n"), stderr: r.stderr.replace(/\r\n/g, "\n") };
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
  assert.equal(b.stdout, "");
  // cmd.exe's echo keeps the blank before its `1>&2`, so a message of jig.cmd may end in one.
  assert.match(b.stderr, /^jig: error: the dependencies of this checkout are not installed; run: npm ci --ignore-scripts, in .*next\\ts ?\n$/);
  assert.equal(b.code, 1);
  const bare = tmpDir(t);
  framework(bare, {});
  const none = cmd(bare);
  assert.match(none.stderr, /^jig: error: no scripts\/jig\.mjs beside the launcher; run the installer again: irm .*install\.ps1 \| iex ?\n$/);
  assert.equal(none.code, 1);
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd without node.exe answers `jig version` from VERSION, as 0.51.2's self-update probes it, and fails on anything else", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const dir = tmpDir(t);
  framework(dir, { bundle: true });
  fs.writeFileSync(path.join(dir, "scripts", "VERSION"), "1.2.3\n");
  const launcherCmd = path.join(dir, "scripts", "jig.cmd");
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), launcherCmd);
  const rest = (process.env["PATH"] ?? "").split(";").filter((d) => d !== "" && !fs.existsSync(path.join(d, "node.exe")) && !fs.existsSync(path.join(d, "jig.cmd")));
  const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcherCmd, "version"], { cwd: dir, env: cleanEnv({ PATH: rest.join(";"), USERPROFILE: dir }) });
  assert.deepEqual([r.stdout.replace(/\r\n/g, "\n"), r.code], ["jig 1.2.3\n", 0]);
  const other = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcherCmd, "a"], { cwd: dir, env: cleanEnv({ PATH: rest.join(";"), USERPROFILE: dir }) });
  assert.equal(other.code, 1);
  assert.match(other.stderr.replace(/\r\n/g, "\n"), /^jig: error: no Node 22\.18 or later, .*install\.ps1 \| iex ?\n$/);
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
  assert.equal(none.stdout, "");
  assert.equal(none.code, 1);
  assert.equal(cmd([scripts], other).stdout, "bundled a\n", "the runtime of the install whose jig.cmd is on PATH; never its jig");
  assert.equal(cmd([], profile).stdout, "bundled a\n", "the default root's runtime");
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("jig.cmd at the root under USERPROFILE with no node.exe places one with install.ps1 -RuntimeOnly, or names the command", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const dir = tmpDir(t);
  const profile = path.join(dir, "profile");
  const root = path.join(profile, ".local", "share", "jig");
  const version = path.join(root, "versions", "9.9.9");
  const scripts = path.join(version, "scripts");
  framework(version, { bundle: true });
  fs.writeFileSync(path.join(scripts, "VERSION"), "1.2.3\n");
  const launcherCmd = path.join(scripts, "jig.cmd");
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), launcherCmd);
  const runs = path.join(dir, "installer-runs");
  // A stand-in install.ps1: records its run and copies this run's node.exe into the root's runtime\, as -RuntimeOnly does.
  const ps1 = (places: boolean): void =>
    fs.writeFileSync(
      path.join(version, "install.ps1"),
      `Add-Content -LiteralPath '${runs}' -Value ("$args handover=" + $env:JIG_RUNTIME_HANDOVER)\r\n` +
        (places ? `New-Item -ItemType Directory -Force -Path '${path.join(root, "runtime")}' | Out-Null\r\nCopy-Item -LiteralPath '${process.execPath}' -Destination '${path.join(root, "runtime", "node.exe")}'\r\n` : "") +
        "exit 0\r\n",
    );
  const rest = (process.env["PATH"] ?? "").split(";").filter((d) => d !== "" && !fs.existsSync(path.join(d, "node.exe")) && !fs.existsSync(path.join(d, "jig.cmd")));
  const cmd = (args: readonly string[]): Proc => {
    const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcherCmd, ...args], { cwd: dir, env: cleanEnv({ PATH: rest.join(";"), USERPROFILE: profile }) });
    return { code: r.code, stdout: r.stdout.replace(/\r\n/g, "\n"), stderr: r.stderr.replace(/\r\n/g, "\n") };
  };
  const lines = (): string[] => (fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").split(/\r?\n/).filter((l) => l !== "") : []);

  ps1(false);
  assert.deepEqual([cmd(["version"]).stdout, lines()], ["jig 1.2.3\n", []], "`version` alone never heals");
  const failed = cmd(["a"]);
  assert.deepEqual([failed.stdout, failed.code], ["", 1]);
  assert.match(failed.stderr, /jig: error: could not place Node 22\.18 or later in .*runtime; run: powershell\.exe -NoProfile -ExecutionPolicy Bypass -File ".*install\.ps1" -RuntimeOnly ?\n$/);
  assert.deepEqual(lines(), ["-RuntimeOnly handover=1"]);
  assert.ok(!fs.existsSync(path.join(root, ".runtime.new-lock")), "the lock is gone");

  ps1(true);
  const healed = cmd(["a"]);
  assert.equal(healed.stdout, "bundled a\n", healed.stderr);
  assert.equal(healed.code, 0);
  assert.match(healed.stderr, /^jig: no Node 22\.18 or later, neither in .*runtime nor on PATH; placing one there: powershell\.exe /);
  assert.equal(lines().length, 2);
  assert.deepEqual([cmd(["b"]).stdout, lines().length], ["bundled b\n", 2], "the next call finds the runtime");

  // A project's copy never downloads: it names the installer.
  const project = path.join(dir, "project");
  framework(project, { bundle: true });
  const copyCmd = path.join(project, "scripts", "jig.cmd");
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig.cmd"), copyCmd);
  const other = path.join(dir, "other");
  fs.mkdirSync(other);
  const copy = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", copyCmd, "a"], { cwd: dir, env: cleanEnv({ PATH: rest.join(";"), USERPROFILE: other }) });
  assert.equal(copy.code, 1);
  assert.match(copy.stderr.replace(/\r\n/g, "\n"), /^jig: error: no Node 22\.18 or later, .*install\.ps1 \| iex ?\n$/);
});

test("a reader that closes the pipe early ends the port quietly, as SIGPIPE ends a program", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [launcher, "help"], { cwd: repoRoot, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  let err = "";
  child.stderr.on("data", (d: Buffer) => (err += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
  assert.equal(err, "");
  assert.equal(code, 141);
});

test("a closed stderr ends the port quietly too, as SIGPIPE ends a program whichever stream it wrote", async () => {
  const { spawn } = await import("node:child_process");
  // An unknown command prints the usage and its refusal on stderr only.
  const child = spawn(process.execPath, [launcher, "bogus"], { cwd: repoRoot, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.destroy();
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
  assert.equal(out, "");
  assert.equal(code, 141);
});

test("a Node too old for the port, run inside an installer's own run, fails at once and heals nothing", posixOnly, (t) => {
  const dir = fs.realpathSync(tmpDir(t));
  const h = healRoot(path.join(dir, "install"), "versions");
  const r = proc(process.execPath, ["--require", oldNode(dir, "20.1.0"), h.jig, "a"], { cwd: dir, env: cleanEnv({ HOME: path.join(dir, "home"), JIG_RUNTIME_HANDOVER: "1" }) });
  assert.deepEqual([r.stdout, r.code], ["", 1]);
  assert.equal(r.stderr, "jig: error: no Node 22.18 or later: Node v20.1.0 is older than 22.18\n");
  assert.deepEqual(runsOf(h), []);
});

test("the shell profile's lint does not take the polyglot launcher for a sh script", { skip: process.platform === "win32" }, async (t) => {
  // Its JavaScript is not sh: linted whole, it failed an installed project's verify. The shell part is
  // shellchecked on its own (tests/next-ts.t.sh).
  const { execFileSync } = await import("node:child_process");
  const { shell } = await import("../src/core/verify/profiles/shell.ts");
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "tests"));
  fs.mkdirSync(bin);
  fs.copyFileSync(launcher, path.join(root, "scripts", "jig"));
  fs.writeFileSync(path.join(root, "scripts", "a.sh"), "a() { :; }\n");
  fs.writeFileSync(path.join(bin, "shellcheck"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "version: 0.9.9"; exit 0; fi\necho "shellcheck $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "tests", "run.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  const r = await shell(
    { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", streams: "merged",
      checks: [{ role: "lint", field: "narrowed", value: "-s bash {selection}" }, { role: "tests", field: "narrowed", value: "{selection}" }] },
    { root, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root }, tmpDir: root },
  );
  assert.equal(r.code, 0, r.output);
  const linted = fs.readFileSync(log, "utf8");
  assert.match(linted, /scripts\/a\.sh/);
  assert.doesNotMatch(linted, /scripts\/jig( |$)/m);
});
