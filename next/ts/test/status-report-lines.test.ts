// What `jig status` and `jig doctor` once refused as "not ported", now done as bash does it: the notify hook line, a drift
// report whose files cannot be hashed, an adapter the port does not know, and the order of the task lines.
// Bash's recordings: tests/notify.t.sh at v0.51.2 (`test_notify_hook_status_and_doctor_name_the_hook_only_when_asked_for`), which
// the parity replays did not call `jig status` from. A connected hook whose `.ai/scripts/jig` cannot start the port says it
// sends nothing (task notify-hook-port-only; tests/notify.t.sh holds bash's line), and installed session hooks say they do
// nothing (task session-hooks-port; tests/session-hooks-ts.t.sh holds bash's lines).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { exec } from "../src/core/exec.ts";
import { cleanEnv, makeProject, packageRoot, proc, tmpDir } from "./helpers.ts";
import { copyFramework, writeBundlePlaceholder } from "./fixture-helpers.ts";

type T = { after(fn: () => void): void };

/** This run's PATH without a directory that holds a `jig`: a maintainer's global copy would be asked of its real origin. */
const PATH_NO_JIG = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")))
  .join(path.delimiter);

interface Result {
  code: number;
  out: string;
  err: string;
}

async function jig(cwd: string, argv: string[], opts: { terminal?: boolean; exec?: ExecFn; env?: Record<string, string> } = {}): Promise<Result> {
  let out = "";
  let err = "";
  const terminal = opts.terminal === true;
  const code = await run({
    argv,
    env: { ...cleanEnv({ HOME: cwd }), PATH: PATH_NO_JIG, JIG_NOW: "1790000000", PWD: cwd, ...(terminal ? { JIG_TERMINAL: "1", NO_COLOR: "1", LC_ALL: "C" } : {}), ...opts.env },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec: opts.exec,
    stdoutTerminal: terminal,
    io: { out: (s) => (out += s), err: (s) => (err += s) },
  });
  return { code, out, err };
}

/** A framework source cut down to what an install reads. */
function source(t: T): string {
  const src = tmpDir(t);
  copyFramework(src);
  // What a release carries, and a copy-mode install needs.
  writeBundlePlaceholder(src);
  return src;
}

/** A git repository with Jig installed from `src` for the adapters named. */
async function installed(t: T, src: string, adapters: string): Promise<string> {
  const root = tmpDir(t);
  const env = cleanEnv({ HOME: root });
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: root, env });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: root, env });
  const r = await jig(root, ["init", "--from", src, "--unreleased", "--adapters", adapters]);
  assert.equal(r.code, 0, r.err);
  return root;
}

function interactive(root: string): void {
  fs.appendFileSync(path.join(root, ".ai", "config.local.yaml"), "notify.interactive: true\n");
}

test("the notify hook line shows only while notify.interactive is true, names a runtime that has such a hook, and follows the settings", async (t) => {
  const root = await installed(t, source(t), "claude,codex");
  let r = await jig(root, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("notify hook"), "nothing until it is asked for");

  interactive(root);
  r = await jig(root, ["status"]);
  const lines = r.out.split("\n");
  assert.ok(lines.includes("notify hook (claude): not connected (jig doctor shows the snippet)"), r.out);
  assert.ok(!r.out.includes("notify hook (codex)"), "a runtime with no such hook has no line");
  // Between the session hook lines and the instructions lines.
  const at = (prefix: string): number => lines.findIndex((l) => l.startsWith(prefix));
  assert.ok(at("session hook (claude)") < at("notify hook (claude)") && at("notify hook (claude)") < at("instructions (claude)"), r.out);

  const doctor = await jig(root, ["doctor"]);
  assert.match(doctor.out, /notify hook \(claude\): not connected/);
  assert.match(doctor.out, /jig-notify-hook/);

  // At a terminal, a hook that is not connected is something that needs you.
  const term = await jig(root, ["status"], { terminal: true });
  assert.match(term.out, /notify hook \(claude\): not connected/);
  assert.doesNotMatch(term.out, /nothing needs you/);

  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".claude", "settings.local.json"),
    '{ "hooks": { "Notification": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook input" } ] } ] } }\n',
  );
  // An install whose bundle is gone has none beside its launcher, so the hook would reach bash, which sends nothing.
  fs.rmSync(path.join(root, ".ai", "scripts", "jig.mjs"));
  r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("notify hook (claude): sends nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)"), r.out);
  assert.match((await jig(root, ["status"], { terminal: true })).out, /notify hook \(claude\): sends nothing/);
  assert.match((await jig(root, ["doctor"])).out, /notify hook \(claude\).*connected, but sends nothing: \.ai\/scripts\/jig cannot start Jig here/);
  // With the bundle beside it (and this run's Node, new enough), the hook reaches the port.
  fs.writeFileSync(path.join(root, ".ai", "scripts", "jig.mjs"), "");
  r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("notify hook (claude): connected"), r.out);
  const connected = await jig(root, ["status"], { terminal: true });
  assert.match(connected.out, /notify hook \(claude\)/);
  assert.doesNotMatch(connected.out, /not connected/);

  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "notify.interactive: false\n");
  assert.ok(!(await jig(root, ["status"])).out.includes("notify hook"));
  assert.ok(!(await jig(root, ["doctor"])).out.includes("notify hook"));
});

test("installed session hooks say they do nothing where the project's launcher cannot start the port", async (t) => {
  const root = await installed(t, source(t), "claude");
  // An install whose bundle is gone (a copy made before the bundle was placed, or damaged since).
  fs.rmSync(path.join(root, ".ai", "scripts", "jig.mjs"));
  let r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("session hook (claude): not installed"), r.out);
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".claude", "settings.json"),
    '{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],\n' +
      '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-session-end-hook" } ] } ] } }\n',
  );
  // The install has no bundle beside its launcher (removed above): both hooks would reach bash, which refuses their words.
  r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("session hook (claude): does nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)"), r.out);
  const doctor = await jig(root, ["doctor"]);
  assert.match(doctor.out, /session hook \(claude\).*installed, but does nothing: \.ai\/scripts\/jig cannot start Jig here/);
  assert.match(doctor.out, /install Node 24\.15 or newer, or jig upgrade from a release, which carries scripts\/jig\.mjs/);
  // With the bundle beside it (and this run's Node, new enough), the hooks reach the port.
  fs.writeFileSync(path.join(root, ".ai", "scripts", "jig.mjs"), "");
  r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("session hook (claude): installed"), r.out);
  assert.doesNotMatch((await jig(root, ["doctor"])).out, /does nothing/);
});

test("the check-on-edit hook line names each runtime that has one, installed or not", async (t) => {
  const root = await installed(t, source(t), "claude");
  // `jig init` connected the hook: take the file it made away, as in a project from before it did.
  fs.rmSync(path.join(root, ".claude", "settings.json"));
  let r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("check-on-edit hook (claude): not installed"), r.out);
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "settings.local.json"), '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-check-hook" } ] } ] } }\n');
  r = await jig(root, ["status"]);
  assert.ok(r.out.split("\n").includes("check-on-edit hook (claude): installed"), r.out);
  // Printed beside the session hook's line, before the instructions'.
  const lines = r.out.split("\n");
  assert.ok(lines.indexOf("check-on-edit hook (claude): installed") < lines.indexOf("instructions (claude): ok"), r.out);
  const doctor = await jig(root, ["doctor"]);
  assert.match(doctor.out, /check-on-edit hook \(claude\).*installed/);
});

test("with no node on PATH, a hook whose launcher finds the machine-wide install's runtime sends: the jig on PATH's, or the default root's", { skip: process.platform === "win32" ? "links" : false }, async (t) => {
  const root = await installed(t, source(t), "claude");
  interactive(root);
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".claude", "settings.local.json"),
    '{ "hooks": { "Notification": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook input" } ] } ] } }\n',
  );
  fs.writeFileSync(path.join(root, ".ai", "scripts", "jig.mjs"), "");
  // A PATH with git and nothing else: no node, no jig.
  const dir = fs.realpathSync(tmpDir(t));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(proc("sh", ["-c", "command -v git"]).stdout.trim(), path.join(bin, "git"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const env: Record<string, string> = { PATH: bin, HOME: home };
  const line = async (): Promise<string | undefined> => (await jig(root, ["status"], { env })).out.split("\n").find((l) => l.startsWith("notify hook (claude)"));
  assert.equal(await line(), "notify hook (claude): sends nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)");

  const install = path.join(dir, "install");
  fs.mkdirSync(path.join(install, "runtime", "bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(install, "runtime", "bin", "node"));
  const scripts = path.join(install, "versions", "9.9.9", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "jig"), "exit 9\n", { mode: 0o755 });
  // An install made with --install-dir: the jig on PATH is a link into one of its version directories.
  fs.symlinkSync(path.join(scripts, "jig"), path.join(bin, "jig"));
  assert.equal(await line(), "notify hook (claude): connected");
  assert.doesNotMatch((await jig(root, ["doctor"], { env })).out, /sends nothing/);
  fs.rmSync(path.join(bin, "jig"));
  assert.equal(await line(), "notify hook (claude): sends nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)");
  // No jig on PATH: the default root under HOME.
  fs.mkdirSync(path.join(home, ".local", "share"), { recursive: true });
  fs.symlinkSync(install, path.join(home, ".local", "share", "jig"));
  assert.equal(await line(), "notify hook (claude): connected");
  // A HOME elsewhere: the launcher looks under USERPROFILE too, on every platform, and so does this test of it.
  env.HOME = dir;
  assert.equal(await line(), "notify hook (claude): sends nothing (.ai/scripts/jig cannot start Jig here; jig doctor says why)");
  env.USERPROFILE = home;
  assert.equal(await line(), "notify hook (claude): connected");
});

const GIT_SAID = "fatal: could not open '.ai/profiles/generic/profile.yaml' for reading: Permission denied\n";
const HASH_REFUSED = "jig: error: status: could not hash the installed files\n";

/** The real runner, but `git hash-object` fails the way git does when a file cannot be read. */
const noHashing: ExecFn = (cmd, args, opts) =>
  args.includes("hash-object") ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from(GIT_SAID) }) : exec(cmd, args, opts);

test("a drift report whose files cannot be hashed is refused alike in every mode: nothing on stdout, git's message and the refusal, exit 1, a page left as it was", async (t) => {
  const root = await installed(t, source(t), "claude");
  const file = path.join(root, ".ai", "runtime", "status.html");
  const refused = (r: { code: number; out: string; err: string }, what: string): void => assert.deepEqual([r.code, r.out, r.err], [1, "", GIT_SAID + HASH_REFUSED], what);

  refused(await jig(root, ["status"], { exec: noHashing }), "plain");
  refused(await jig(root, ["status"], { exec: noHashing, terminal: true }), "terminal");

  // No page yet: the refusal makes none.
  fs.rmSync(file, { force: true });
  refused(await jig(root, ["status", "--html"], { exec: noHashing }), "--html");
  refused(await jig(root, ["status", "--open"], { exec: noHashing }), "--open");
  // A redraw without a page is nothing at all, before the report is drawn.
  const none = await jig(root, ["status", "--refresh"], { exec: noHashing });
  assert.deepEqual([none.code, none.out, none.err], [0, "", ""]);
  assert.equal(fs.existsSync(file), false, "no page is made");

  // A page that exists is left as it was by every mode that draws one.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "old\n");
  for (const flag of ["--html", "--open", "--refresh"]) {
    refused(await jig(root, ["status", flag], { exec: noHashing }), flag);
    assert.equal(fs.readFileSync(file, "utf8"), "old\n", `${flag}: the page stays as it was`);
  }
  // Without the failure the same page is drawn again: the refusal was the report's.
  const page = await jig(root, ["status", "--html"]);
  assert.equal(page.code, 0, page.err);
  assert.notEqual(fs.readFileSync(file, "utf8"), "old\n");
});

test("an adapter the source has and the port does not know has no line in status or doctor, and is no error", async (t) => {
  const src = source(t);
  fs.mkdirSync(path.join(src, "adapters", "foo"));
  fs.writeFileSync(path.join(src, "adapters", "foo", "adapter.sh"), "adapter_foo_session_hook_hint() { echo hint; }\n");
  const root = await installed(t, src, "claude");
  interactive(root);
  for (const file of [path.join(root, ".ai", "manifest"), path.join(root, ".ai", "config.yaml")]) {
    const text = fs.readFileSync(file, "utf8");
    assert.match(text, /^adapters: \[claude\]$/m);
    fs.writeFileSync(file, text.replace(/^adapters: \[claude\]$/m, "adapters: [claude, foo]"));
  }
  const status = await jig(root, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.equal(status.err, "");
  assert.ok(status.out.includes("session hook (claude)") && status.out.includes("instructions (claude)"), status.out);
  assert.ok(!status.out.includes("foo"), status.out);
  const doctor = await jig(root, ["doctor"]);
  assert.doesNotMatch(doctor.err, /not ported|foo/);
  assert.ok(doctor.out.includes("session hook (claude)"), doctor.out);
  assert.ok(!doctor.out.includes("foo"), doctor.out);

  // A name that is not an adapter name is still refused by doctor.
  const manifest = path.join(root, ".ai", "manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace("adapters: [claude, foo]", "adapters: [claude, -x]"));
  const bad = await jig(root, ["doctor"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /invalid adapter name: -x/);
});

test("the task lines follow the shell's glob over each task's state file: a-b comes before a", async (t) => {
  const root = makeProject(tmpDir(t));
  for (const id of ["a", "a-b", "a-c"]) assert.equal((await jig(root, ["task", "new", id])).code, 0);
  const r = await jig(root, ["status"]);
  const ids = r.out.split("\n").filter((l) => l.startsWith("task ")).map((l) => l.split(" ")[1]);
  assert.deepEqual(ids, ["a-b", "a-c", "a"]);
});
