import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, proc, repoRoot, tmpDir } from "./helpers.ts";

const launcher = path.join(repoRoot, "scripts", "jig-next-ts");

test("the launcher is executable, starts with a sh shebang and a polyglot line, and has a Windows companion with LF endings", () => {
  if (process.platform === "win32") {
    // NTFS keeps no execute bit; what a checkout gets is the mode git records.
    const r = proc("git", ["ls-files", "-s", "--", "scripts/jig-next-ts"], { cwd: repoRoot });
    assert.match(r.stdout, /^100755 /, "executable bit in git");
  } else {
    assert.ok(fs.statSync(launcher).mode & 0o100, "executable bit");
  }
  const lines = fs.readFileSync(launcher, "utf8").split("\n");
  assert.equal(lines[0], "#!/bin/sh -");
  assert.equal(lines[1], "':' /*");
  // The shell part is inside a block comment for JavaScript: nothing in it may close that comment early.
  const closing = lines.indexOf("*/");
  assert.ok(closing > 2, "the comment is closed on a line of its own");
  assert.ok(!lines.slice(0, closing).some((line) => line.includes("*/")), "no star-slash inside the shell part");
  const cmd = fs.readFileSync(`${launcher}.cmd`, "utf8");
  assert.equal(
    cmd,
    [
      "@echo off",
      "setlocal",
      'set "JIG_NODE=node"',
      'for %%I in ("%~dp0..\\..") do if /i "%%~nxI"=="versions" if exist "%~dp0..\\..\\..\\runtime\\node.exe" set "JIG_NODE=%~dp0..\\..\\..\\runtime\\node.exe"',
      '"%JIG_NODE%" "%~dp0jig-next-ts" %*',
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\n"),
  );
});

test("a Node that is too old is told so, and nothing else runs", (t) => {
  const dir = tmpDir(t);
  const preload = path.join(dir, "old.cjs");
  fs.writeFileSync(preload, `Object.defineProperty(process.versions, "node", { value: "22.17.9" });\n`);
  const r = proc(process.execPath, ["--require", preload, launcher, "--version"], { env: cleanEnv() });
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "jig: error: Node 22.18 or later is needed, found 22.17.9\n");
});

test("versions that strip types are let through, the others are not", (t) => {
  const dir = tmpDir(t);
  const outcome = (version: string): number => {
    const preload = path.join(dir, `v${version}.cjs`);
    fs.writeFileSync(preload, `Object.defineProperty(process.versions, "node", { value: "${version}" });\n`);
    return proc(process.execPath, ["--require", preload, launcher, "--version"], { env: cleanEnv() }).code;
  };
  for (const old of ["18.20.0", "20.11.0", "22.0.0", "22.17.9", "23.0.0", "23.5.9"]) assert.equal(outcome(old), 1, old);
  for (const fine of ["22.18.0", "22.99.0", "23.6.0", "24.0.0", "26.9.0"]) assert.equal(outcome(fine), 0, fine);
});

test("jig.mjs beside the launcher wins over the source, in a package of either module type", (t) => {
  for (const type of ["commonjs", "module"]) {
    const dir = tmpDir(t);
    fs.copyFileSync(launcher, path.join(dir, "jig-next-ts"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type }));
    fs.writeFileSync(path.join(dir, "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "));\n`);
    const r = proc(process.execPath, [path.join(dir, "jig-next-ts"), "a", "b"], { cwd: dir, env: cleanEnv() });
    assert.equal(r.stderr, "");
    assert.equal(r.stdout, "bundled a b\n", type);
  }
});

test("with neither the bundle nor the source it says so, without a stack trace", (t) => {
  const dir = tmpDir(t);
  fs.copyFileSync(launcher, path.join(dir, "jig-next-ts"));
  const r = proc(process.execPath, [path.join(dir, "jig-next-ts"), "--version"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^jig: error: jig-next-ts: neither jig\.mjs nor next\/ts\/src\/cli\/main\.ts was found beside /);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});

test("run through a symlink it finds the real file's neighbours", (t) => {
  const dir = tmpDir(t);
  const link = path.join(dir, "jig-next-ts");
  try {
    fs.symlinkSync(launcher, link);
  } catch {
    return t.skip("no symlinks here");
  }
  const r = proc(process.execPath, [link, "--version"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^jig \d+\.\d+\.\d+/);
});

test("the launcher prints what the bash Jig prints for --version, and refuses a bad JIG_NOW the same way", () => {
  const ts = proc(process.execPath, [launcher, "--version"], { cwd: repoRoot, env: cleanEnv() });
  const sh = proc("bash", [path.join(repoRoot, "scripts", "jig-bash"), "--version"], { cwd: repoRoot, env: cleanEnv() });
  assert.equal(ts.code, sh.code);
  assert.equal(ts.stdout, sh.stdout);
  const tsBad = proc(process.execPath, [launcher, "--version"], { cwd: repoRoot, env: cleanEnv({ JIG_NOW: "abc" }) });
  const shBad = proc("bash", [path.join(repoRoot, "scripts", "jig-bash"), "--version"], { cwd: repoRoot, env: cleanEnv({ JIG_NOW: "abc" }) });
  assert.equal(tsBad.code, shBad.code);
  assert.equal(tsBad.stdout, shBad.stdout);
  assert.equal(tsBad.stderr, shBad.stderr);
});

/**
 * A layout of an installed Jig under `dir`: `<dir>/<versionsName>/x/scripts/` with a copy of the launcher and a
 * jig.mjs beside it. Returns the launcher's path.
 */
function installedLauncher(dir: string, versionsName: string): string {
  const scripts = path.join(dir, versionsName, "x", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  const copy = path.join(scripts, "jig-next-ts");
  fs.copyFileSync(launcher, copy);
  fs.chmodSync(copy, 0o755);
  fs.writeFileSync(path.join(scripts, "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "));\n`);
  return copy;
}

/** A `node` that notes its name in `<dir>/marker` and then is the real Node. Returns its path. */
function markedNode(file: string, name: string, marker: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\necho ${name} >> '${marker}'\nexec '${process.execPath}' "$@"\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

const posixOnly = { skip: process.platform === "win32" ? "the shell part runs on POSIX" : false };

test("run as a program from a version directory, it starts the install root's runtime before the node on PATH", posixOnly, (t) => {
  const dir = tmpDir(t);
  const marker = path.join(dir, "marker");
  const launched = installedLauncher(dir, "versions");
  markedNode(path.join(dir, "runtime", "bin", "node"), "runtime", marker);
  markedNode(path.join(dir, "pathbin", "node"), "path", marker);
  const env = cleanEnv({ PATH: `${path.join(dir, "pathbin")}${path.delimiter}${process.env.PATH ?? ""}` });
  const r = proc(launched, ["a", "b"], { cwd: dir, env });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "bundled a b\n");
  assert.equal(fs.readFileSync(marker, "utf8"), "runtime\n");
});

test("outside a versions directory the runtime beside it is not taken for its own", posixOnly, (t) => {
  const dir = tmpDir(t);
  const marker = path.join(dir, "marker");
  const launched = installedLauncher(dir, "not-versions");
  markedNode(path.join(dir, "runtime", "bin", "node"), "runtime", marker);
  markedNode(path.join(dir, "pathbin", "node"), "path", marker);
  const env = cleanEnv({ PATH: `${path.join(dir, "pathbin")}${path.delimiter}${process.env.PATH ?? ""}` });
  const r = proc(launched, ["a"], { cwd: dir, env });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "bundled a\n");
  assert.equal(fs.readFileSync(marker, "utf8"), "path\n");
});

test("with no runtime, the node on PATH is the one, and none at all is said so", posixOnly, (t) => {
  const dir = tmpDir(t);
  const marker = path.join(dir, "marker");
  const launched = installedLauncher(dir, "versions");
  markedNode(path.join(dir, "pathbin", "node"), "path", marker);
  const withNode = cleanEnv({ PATH: `${path.join(dir, "pathbin")}${path.delimiter}${process.env.PATH ?? ""}` });
  const r = proc(launched, ["a"], { cwd: dir, env: withNode });
  assert.equal(r.stdout, "bundled a\n");
  assert.equal(fs.readFileSync(marker, "utf8"), "path\n");

  // A PATH that holds nothing at all: no node, and the launcher says so itself instead of the shell's "not found".
  const bare = proc(launched, ["a"], { cwd: dir, env: cleanEnv({ PATH: "/nonexistent-dir" }) });
  assert.equal(bare.code, 1);
  assert.equal(bare.stdout, "");
});

test("a link to the launcher in a version directory finds that directory's runtime", posixOnly, (t) => {
  const dir = tmpDir(t);
  const marker = path.join(dir, "marker");
  const launched = installedLauncher(dir, "versions");
  markedNode(path.join(dir, "runtime", "bin", "node"), "runtime", marker);
  const link = path.join(dir, "link-to-jig-next-ts");
  fs.symlinkSync(launched, link);
  const r = proc(link, ["a"], { cwd: dir, env: cleanEnv() });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "bundled a\n");
  assert.equal(fs.readFileSync(marker, "utf8"), "runtime\n");
});

// Only a Windows run of the suite (CI) can start a .cmd; elsewhere this is skipped, not passed.
test("the .cmd starts the install root's runtime\\node.exe with no node on PATH", { skip: process.platform === "win32" ? false : "needs cmd.exe" }, (t) => {
  const dir = tmpDir(t);
  const scripts = path.join(dir, "versions", "x", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(launcher, path.join(scripts, "jig-next-ts"));
  fs.copyFileSync(`${launcher}.cmd`, path.join(scripts, "jig-next-ts.cmd"));
  fs.writeFileSync(path.join(scripts, "jig.mjs"), `console.log("bundled", process.argv.slice(2).join(" "));\n`);
  fs.mkdirSync(path.join(dir, "runtime"), { recursive: true });
  const exe = path.join(dir, "runtime", "node.exe");
  try {
    fs.linkSync(process.execPath, exe);
  } catch {
    fs.copyFileSync(process.execPath, exe);
  }
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const r = proc(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", path.join(scripts, "jig-next-ts.cmd"), "a", "b"], {
    cwd: dir,
    env: cleanEnv({ PATH: system }),
  });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout.replace(/\r\n/g, "\n"), "bundled a b\n");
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
  fs.copyFileSync(launcher, path.join(root, "scripts", "jig-next-ts"));
  fs.copyFileSync(path.join(repoRoot, "scripts", "jig"), path.join(root, "scripts", "jig"));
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
  assert.doesNotMatch(linted, /jig-next-ts/);
  assert.doesNotMatch(linted, /scripts\/jig( |$)/m);
});
