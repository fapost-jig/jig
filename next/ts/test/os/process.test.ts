import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { outputLines, textLines } from "../../src/core/os/lines.ts";
import { JigError } from "../../src/core/errors.ts";
import { cmdLine, findProgram, mergeEnv, pidAlive, planProgram, quoteCmdArg, runBounded, runHook, runProfileScript, runProgram } from "../../src/core/os/process.ts";
import { tmpDir } from "../helpers.ts";

// --- pure pieces, on every host ---------------------------------------------------

const fileSet = (...files: string[]) => (f: string) => files.includes(f);

test("findProgram: PATH is looked up case-insensitively, PATHEXT decides, the first directory wins", () => {
  const env = { Path: "C:\\a;C:\\b", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  assert.deepEqual(findProgram("git", env, fileSet("C:/b/git.exe", "C:/a/git.cmd")), { file: "C:/a/git.cmd", kind: "cmd" });
  assert.deepEqual(findProgram("git", env, fileSet("C:/b/git.exe")), { file: "C:/b/git.exe", kind: "exe" });
  assert.deepEqual(findProgram("git", env, fileSet("C:/a/git.exe", "C:/a/git.cmd")), { file: "C:/a/git.exe", kind: "exe" });
  assert.equal(findProgram("git", env, fileSet()), undefined);
});

test("findProgram: a name with an extension is tried as it is; other extensions in PATHEXT are skipped; the cwd is not searched", () => {
  const env = { PATH: "C:\\a", PATHEXT: ".VBS;.EXE;.CMD" };
  assert.deepEqual(findProgram("tool.cmd", env, fileSet("C:/a/tool.cmd")), { file: "C:/a/tool.cmd", kind: "cmd" });
  assert.equal(findProgram("tool", env, fileSet("C:/a/tool.vbs")), undefined);
  assert.equal(findProgram("tool", env, fileSet("tool.exe", "./tool.exe")), undefined);
  assert.deepEqual(findProgram("C:\\x\\tool", env, fileSet("C:/x/tool.exe")), { file: "C:/x/tool.exe", kind: "exe" });
  // no PATHEXT at all: the usual four
  assert.deepEqual(findProgram("g", { PATH: "C:\\a" }, fileSet("C:/a/g.bat")), { file: "C:/a/g.bat", kind: "cmd" });
});

test("quoteCmdArg quotes the way cross-spawn does", () => {
  assert.equal(quoteCmdArg("abc"), '^"abc^"');
  assert.equal(quoteCmdArg("a b"), '^"a^ b^"');
  assert.equal(quoteCmdArg("a&b"), '^"a^&b^"');
  assert.equal(quoteCmdArg("(x)"), '^"^(x^)^"');
  assert.equal(quoteCmdArg('say "hi"'), '^"say^ \\^"hi\\^"^"');
  assert.equal(quoteCmdArg("C:\\dir\\"), '^"C:\\dir\\\\^"');
  assert.equal(quoteCmdArg(""), '^"^"');
});

test("cmdLine puts the escaped shim and the quoted arguments inside one pair of quotes", () => {
  assert.equal(cmdLine("C:\\Program Files\\g.cmd", ["a b", "c"]), '"C:\\Program^ Files\\g.cmd ^"a^ b^" ^"c^""');
});

test("planProgram on win32: an exe is started by its full path, a cmd shim through cmd.exe, % ! quotes and line breaks are refused", () => {
  const env = { PATH: "C:\\bin", ComSpec: "C:\\Windows\\System32\\cmd.exe" };
  const exe = planProgram("git", ["status"], env, "win32", fileSet("C:/bin/git.exe"));
  assert.deepEqual(exe, { file: "C:\\bin\\git.exe", args: ["status"], verbatim: false });
  const shim = planProgram("glab", ["a b", "&"], env, "win32", fileSet("C:/bin/glab.cmd"));
  assert.equal(shim.file, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(shim.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(shim.args[3], cmdLine("C:\\bin\\glab.cmd", ["a b", "&"]));
  assert.equal(shim.verbatim, true);
  for (const bad of ["100%", "a!b", "x\ny", "x\ry", "%PATH%", 'a"&calc&"', 'a"b', 'say "hi"']) {
    assert.throws(() => planProgram("glab", [bad], env, "win32", fileSet("C:/bin/glab.cmd")), (e: unknown) => e instanceof JigError && e.code === "failed" && /cannot run glab: an argument holds %, !, a double quote or a line break/.test(e.message), JSON.stringify(bad));
  }
  // an exe takes any argument: CreateProcess quoting is Node's
  // A pair of harmless-looking arguments: the quote of the first would open cmd's quote state for the second.
  assert.throws(() => planProgram("glab", ['a"b', "x&calc"], env, "win32", fileSet("C:/bin/glab.cmd")), /cannot run glab/);
  assert.deepEqual(planProgram("git", ["100%", 'a"b'], env, "win32", fileSet("C:/bin/git.exe")).args, ["100%", 'a"b']);
  assert.throws(() => planProgram("nope", [], env, "win32", fileSet()), /cannot run nope: not found/);
});

test("planProgram on posix hands the program and its arguments over untouched", () => {
  assert.deepEqual(planProgram("git", ["a b", "100%"], { PATH: "/usr/bin" }, "posix"), { file: "git", args: ["a b", "100%"], verbatim: false });
});

test("mergeEnv: on win32 names match regardless of case; on posix they do not", () => {
  const base = { PATH: "/a", Path_X: "1", HOME: "/h" };
  const w = mergeEnv({ Path: "C:\\a", SystemRoot: "C:\\W" }, { PATH: "C:\\b", GIT_DIR: "x", systemroot: undefined }, "win32");
  assert.deepEqual(w, { Path: "C:\\b", GIT_DIR: "x" });
  assert.equal(Object.keys(w).filter((k) => k.toLowerCase() === "path").length, 1);
  const p = mergeEnv(base, { Path: "other", HOME: undefined }, "posix");
  assert.deepEqual(p, { PATH: "/a", Path_X: "1", Path: "other" });
  // the order of the overlay: a later entry overrides an earlier one
  assert.deepEqual(mergeEnv({}, { A: undefined, B: "1" }, "posix"), { B: "1" });
});

test("outputLines drops the CR of a CRLF and the empty piece after the final newline", () => {
  assert.deepEqual(outputLines(Buffer.from("a\nb\n")), ["a", "b"]);
  assert.deepEqual(outputLines(Buffer.from("a\r\nb\r\n")), ["a", "b"]);
  assert.deepEqual(outputLines(Buffer.from("a\n\nb")), ["a", "", "b"]);
  assert.deepEqual(outputLines(Buffer.from("a\r\r\n")), ["a\r"]); // one CR per line
  assert.deepEqual(outputLines(Buffer.from("")), []);
  assert.deepEqual(outputLines(Buffer.from("\n")), [""]);
  assert.deepEqual(textLines("héllo\n"), ["héllo"]);
});

// --- the real thing -----------------------------------------------------------------

test("runProgram runs a real git on every host, and a missing program is a refusal", async () => {
  const r = await runProgram("git", ["--version"]);
  assert.equal(r.code, 0);
  assert.match(outputLines(r.stdout)[0] ?? "", /^git version /);
  await assert.rejects(runProgram("jig-no-such-program-xyz", []), (e: unknown) => e instanceof JigError && /cannot run jig-no-such-program-xyz/.test(e.message));
});

test("runProgram passes input, takes cwd, and applies the env overlay", async (t) => {
  const dir = tmpDir(t);
  const r = await runProgram("git", ["hash-object", "--stdin"], { cwd: dir, input: "x\n", env: { GIT_DIR: undefined } });
  assert.equal(r.code, 0);
  assert.equal(outputLines(r.stdout)[0], "587be6b4c3f93f93c489c0111bba5596147a26cb");
});

test("windows: a .cmd shim receives its arguments verbatim; % ! and quotes are refused; Path is not duplicated", { skip: process.platform !== "win32" }, async (t) => {
  const dir = tmpDir(t);
  // The shim hands %* to node, which parses it by the MSVCRT rules the quoting targets and prints what it got.
  fs.writeFileSync(path.join(dir, "show.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  fs.writeFileSync(path.join(dir, "echoargs.cmd"), `@"${process.execPath}" "%~dp0show.js" %*\r\n`);
  const env = { Path: `${dir};${process.env["Path"] ?? process.env["PATH"] ?? ""}` };
  const args = ["plain", "with space", "a&b", "(paren)", "x|y", "a<b>c", "caret^", "trail\\", ""];
  const r = await runProgram("echoargs", args, { env });
  assert.equal(r.code, 0, r.stderr.toString());
  assert.deepEqual(JSON.parse(r.stdout.toString("utf8")), args);
  await assert.rejects(runProgram("echoargs", ["100%"], { env }), /cannot run echoargs/);
  await assert.rejects(runProgram("echoargs", ["a!b"], { env }), /cannot run echoargs/);
  await assert.rejects(runProgram("echoargs", ['a"b', "x&echo PWNED"], { env }), /cannot run echoargs/);
  await assert.rejects(runProgram("echoargs", ['a"&echo PWNED&"'], { env }), /cannot run echoargs/);
  const merged = mergeEnv(process.env, env, "win32");
  assert.equal(Object.keys(merged).filter((k) => k.toLowerCase() === "path").length, 1);
});

test("runProfileScript, merged: what the script writes is handed over while it runs, both streams in order, and kept whole", async (t) => {
  const dir = tmpDir(t);
  const script = path.join(dir, "verify.sh");
  fs.writeFileSync(script, "echo one\necho two >&2\nwhile [ ! -f go ]; do sleep 0.05; done\necho three\n");
  const chunks: string[] = [];
  let sawBeforeEnd = false;
  const poll = setInterval(() => {
    if (chunks.join("").includes("two")) {
      sawBeforeEnd = true;
      fs.writeFileSync(path.join(dir, "go"), "");
      clearInterval(poll);
    }
  }, 20);
  const r = await runProfileScript(script, { cwd: dir, baseEnv: process.env, env: {}, mode: "merge", tmpDir: dir, onOutput: (b) => chunks.push(b.toString("utf8")) });
  clearInterval(poll);
  assert.equal(r.code, 0);
  assert.ok(sawBeforeEnd, "the first lines arrived before the script ended");
  assert.equal(chunks.join(""), "one\ntwo\nthree\n");
  assert.equal(r.stdout.toString("utf8"), "one\ntwo\nthree\n");
});

// --- runBounded: a project's command and everything it started -----------------------------------------------------

test("runBounded: the exit status comes back, and the command runs in its directory with the environment given", { skip: process.platform === "win32" }, async (t) => {
  const dir = tmpDir(t);
  const rc = await runBounded('printf "%s|%s" "$PWD" "$JIG_X" > out.txt; exit 3', { cwd: dir, env: { JIG_X: "y" }, seconds: 0 });
  assert.equal(rc, 3);
  assert.equal(fs.readFileSync(path.join(dir, "out.txt"), "utf8"), `${fs.realpathSync(dir)}|y`);
});

test("runBounded: at the limit the whole process tree is stopped, a grandchild that ignores TERM included", { skip: process.platform === "win32" }, async (t) => {
  const dir = tmpDir(t);
  const pidFile = path.join(dir, "grandchild.pid");
  // The grandchild ignores TERM and outlives its parent's own end: only a KILL to the group stops it.
  const cmd = `sh -c 'trap "" TERM; echo $$ > "${pidFile}"; while :; do sleep 1; done' & wait`;
  const t0 = Date.now();
  const rc = await runBounded(cmd, { cwd: dir, env: {}, seconds: 1 });
  assert.equal(rc, "timeout");
  assert.ok(Date.now() - t0 < 15000, "the run was stopped within the limit and the grace");
  const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(pid > 0);
  // KILL is asynchronous: give the kernel a moment to reap it.
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try {
      process.kill(pid, 0);
      await new Promise((r) => setTimeout(r, 100));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, "the grandchild is gone");
});

const posix = process.platform !== "win32";

test("runHook: an executable hook runs by its path in its tree, a hook without the bit through bash, stdin closed, both streams kept", { skip: !posix }, async (t) => {
  const dir = tmpDir(t);
  fs.mkdirSync(path.join(dir, "h"));
  fs.writeFileSync(path.join(dir, "h", "x.sh"), '#!/bin/sh\necho "gate=$JIG_GATE cwd=$(pwd -P)"\necho err >&2\nread -r l && echo "stdin=$l"\nexit 3\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "h", "n.sh"), "echo plain\n", { mode: 0o644 });
  const a = await runHook("h/x.sh", { cwd: dir, env: { JIG_GATE: "ready" }, tmpDir: dir, timeoutSecs: 0 });
  assert.equal(a.code, 3);
  assert.equal(a.output.toString("utf8"), `gate=ready cwd=${dir}\nerr\n`);
  const b = await runHook("h/n.sh", { cwd: dir, env: {}, tmpDir: dir, timeoutSecs: 0 });
  assert.equal(b.code, 0);
  assert.equal(b.output.toString("utf8"), "plain\n");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith("jig-hook")), [], "the output file is taken away");
});

test("runHook: a hook still running at its limit is stopped with its whole process tree", { skip: !posix }, async (t) => {
  const dir = tmpDir(t);
  // The hook starts a grandchild that would outlive it, records its pid, and waits for ever.
  fs.writeFileSync(path.join(dir, "hang.sh"), "#!/bin/sh\necho started\nsleep 300 &\necho $! > child.pid\nwait\n", { mode: 0o755 });
  const started = Date.now();
  const r = await runHook("hang.sh", { cwd: dir, env: {}, tmpDir: dir, timeoutSecs: 1 });
  assert.equal(r.code, "timeout");
  assert.equal(r.output.toString("utf8"), "started\n");
  assert.ok(Date.now() - started < 10000, "stopped near its limit");
  const child = Number(fs.readFileSync(path.join(dir, "child.pid"), "utf8").trim());
  // The group was sent SIGTERM and then SIGKILL: give the kernel a moment to reap it.
  for (let i = 0; i < 50 && pidAlive(child); i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(pidAlive(child), false, "the grandchild was stopped with the hook");
});

// --- runJigLauncher: another jig takes the run over -------------------------------------------------------------------

test("runJigLauncher: the other jig gets this process's streams after what was written to them, its cwd and env, and its exit status is the answer", async (t) => {
  const dir = fs.realpathSync.native(tmpDir(t));
  const launcher = path.join(dir, "launcher");
  fs.writeFileSync(
    launcher,
    `process.stdout.write("child-out " + JSON.stringify(process.argv.slice(2)) + " " + process.env.MARK + "\\n");
process.stderr.write("child-err\\n");
if (process.argv[2] === "signal") process.kill(process.pid, "SIGTERM");
process.exit(5);
`,
  );
  // The parent writes a line and hands over at once: its streams are pipes here, where a write may still be queued.
  const driver = path.join(dir, "driver.ts");
  const mod = pathToFileURL(path.resolve(import.meta.dirname, "../../src/core/os/process.ts")).href;
  fs.writeFileSync(
    driver,
    `import { runJigLauncher } from ${JSON.stringify(mod)};
process.stdout.write("parent-out\\n");
process.stderr.write("parent-err\\n");
const code = await runJigLauncher(${JSON.stringify(launcher)}, process.argv.slice(2), { cwd: ${JSON.stringify(dir)}, env: { MARK: "m" } });
process.stdout.write("code " + code + "\\n");
`,
  );
  const r = spawnSync(process.execPath, [driver, "a b", "c"], { cwd: os.tmpdir(), encoding: "utf8" });
  assert.equal(r.stdout, 'parent-out\nchild-out ["a b","c"] m\ncode 5\n');
  assert.equal(r.stderr.replace(/^\(node:.*\n|^.*ExperimentalWarning.*\n|^\(Use `node --trace-warnings.*\n/gm, ""), "parent-err\nchild-err\n");
  if (process.platform !== "win32") {
    const s = spawnSync(process.execPath, [driver, "signal"], { cwd: os.tmpdir(), encoding: "utf8" });
    assert.match(s.stdout, /^code 143$/m);
  }
  await assert.rejects(
    import(mod).then((m: { runJigLauncher: (l: string, a: readonly string[], o: { cwd: string; env: Record<string, string> }) => Promise<number> }) => m.runJigLauncher(launcher, [], { cwd: path.join(dir, "missing"), env: {} })),
    (e: unknown) => e instanceof JigError,
  );
});
