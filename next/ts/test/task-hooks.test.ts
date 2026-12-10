// The project's gate hooks (`hooks.ready`, `hooks.consolidate`, `hooks.ship`; core/task/hooks.ts, adr-20261113-a-project-script-
// can-refuse-a-completion-gate) and `jig task waive` (core/task/ledger.ts, adr-20261114-a-person-waives-a-gate-hooks-refusal-for-
// one-task). The hooks are real scripts of the project, run by the port through bash. Moved from tests/task.t.sh (task
// bash-tests-to-ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { forge, git, jig, jigTask, ok, readFile, state, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { proc, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const cmd = async (dir: string, args: readonly string[]) => {
  const r = await jigTask(dir, args);
  return { ...r, all: r.err + r.out };
};

/** A project script at `rel` that prints its gate and `line`, and exits `code` (`gate_hook` of the bash tests). */
function gateHook(dir: string, rel: string, code: number, line = "hello"): void {
  writeFile(dir, rel, `#!/usr/bin/env bash\nprintf "%s says %s\\n" "$JIG_GATE" "${line}"\nexit ${code}\n`);
  fs.chmodSync(path.join(dir, rel), 0o755);
}

/** A script with an exact body. */
function script(dir: string, rel: string, body: string, mode = 0o755): void {
  writeFile(dir, rel, `#!/usr/bin/env bash\n${body}`);
  fs.chmodSync(path.join(dir, rel), mode);
}

/** A hook that prints a line, starts a child that outlives it by 8 s (its pid kept in `<rel>.pid`) and waits for it. */
function hangHook(dir: string, rel: string): void {
  script(dir, rel, `echo before the hang\nsleep 8 &\necho $! > "${path.join(dir, rel)}.pid"\nwait\n`);
}

const configLine = (dir: string, line: string): void => fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), `${line}\n`);

/** T-1 filed at class T0 (`task_route_class`), in a clean project. */
async function routeClass(t: T): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  return dir;
}

const notReady = (dir: string): void => assert.ok(!/status: ready/.test(state(dir, "T-1")), state(dir, "T-1"));

test("a hook that exits nonzero refuses ready with its name, exit code and output, and ready is not written", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 3, "docs not updated");
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ready refused T-1/);
  assert.match(r.all, /hook \.ai\/hooks\/check\.sh exited 3/);
  assert.match(r.all, /ready says docs not updated/);
  assert.match(r.all, /a person can waive one for this task, with a reason: jig task waive T-1 ready <path> --reason <text>/);
  notReady(dir);
});

test("a hook that exits 0 with output passes with a warning that shows the output", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 0, "consider the docs");
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /warning: task set: hook \.ai\/hooks\/check\.sh \(hooks\.ready\) passed with output/);
  assert.match(r.all, /ready says consider the docs/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("every hook of a gate runs and the refusal lists each failing one, in order", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/a.sh", 1, "first");
  gateHook(dir, ".ai/hooks/b.sh", 0, "second");
  gateHook(dir, ".ai/hooks/c.sh", 2, "third");
  configLine(dir, "hooks.ready: [.ai/hooks/a.sh, .ai/hooks/b.sh, .ai/hooks/c.sh]");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/a\.sh exited 1/);
  assert.match(r.all, /hook \.ai\/hooks\/c\.sh exited 2/);
  assert.match(r.all, /ready says second/);
  assert.ok(r.err.indexOf("a.sh exited 1") < r.err.indexOf("c.sh exited 2"));
  notReady(dir);
});

test("a hook path that is missing, absolute or leaves the project refuses, and a missing one is not run", async (t) => {
  const dir = await routeClass(t);
  configLine(dir, "hooks.ready: [.ai/hooks/gone.sh]");
  let r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/gone\.sh does not exist/);
  notReady(dir);

  const abs = path.join(dir, "abs.sh");
  gateHook(dir, "abs.sh", 0);
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), `git.base_branch: main\nhooks.ready: [${abs}, ../out.sh]\n`);
  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /abs\.sh is absolute/);
  assert.match(r.all, /hook \.\.\/out\.sh leaves the project/);
  notReady(dir);
});

/** A path in one form whatever printed it: `/`, and on Windows Git Bash's `/c/` as `c:/`, case folded. */
function sameForm(p: string): string {
  const slashed = p.replaceAll("\\", "/");
  if (process.platform !== "win32") return slashed;
  return slashed.replace(/^\/([a-zA-Z])\//, "$1:/").toLowerCase();
}

test("a hook gets its task, gate, base and task directory, runs in the task tree, and has no stdin", async (t) => {
  const dir = await routeClass(t);
  script(
    dir,
    ".ai/hooks/env.sh",
    [
      'printf "id=%s gate=%s base=%s\\n" "$JIG_TASK_ID" "$JIG_GATE" "$JIG_BASE"',
      'printf "dir=%s\\n" "$JIG_TASK_DIR"',
      'printf "cwd=%s\\n" "$(pwd -P)"',
      'read -r line && printf "stdin=%s\\n" "$line"',
      "exit 0",
      "",
    ].join("\n"),
  );
  configLine(dir, "hooks.ready: [.ai/hooks/env.sh]");
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"], { stdin: "from the caller\n" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /id=T-1 gate=ready base=\S*main/);
  // Git Bash on Windows prints a path as /c/Users/..., and the port may hand it over with either slash: compared in one form.
  const said = (key: string): string => sameForm(new RegExp(`^${key}=(.*)$`, "m").exec(r.err)?.[1] ?? "");
  assert.equal(said("dir"), sameForm(taskDir(dir, "T-1")), r.err);
  assert.equal(said("cwd"), sameForm(dir), r.err);
  assert.ok(!r.err.includes("stdin="), r.err);
});

test("a hook without the executable bit runs through bash", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 4, "no exec bit");
  fs.chmodSync(path.join(dir, ".ai/hooks/check.sh"), 0o644);
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/check\.sh exited 4/);
  assert.match(r.all, /ready says no exec bit/);
});

test("hooks.ready in the clone's own settings is ignored: only the project's list is read", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 1);
  writeFile(dir, ".ai/config.local.yaml", "hooks.ready: [.ai/hooks/check.sh]\n");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("no hook runs on other writes of the task, though both lists name a refusing one", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 1);
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  configLine(dir, "hooks.consolidate: [.ai/hooks/check.sh]");
  let r = await cmd(dir, ["set", "T-1", "status", "active"]);
  assert.equal(r.code, 0, r.all);
  r = await cmd(dir, ["set", "T-1", "knowledge_consolidated", "false"]);
  assert.equal(r.code, 0, r.all);
});

test("hooks.consolidate refuses the knowledge decision and leaves knowledge_consolidated false", async (t) => {
  const dir = await routeClass(t);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  gateHook(dir, ".ai/hooks/check.sh", 1, "no docs line");
  configLine(dir, "hooks.consolidate: [.ai/hooks/check.sh]");
  const r = await cmd(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.consolidate refused T-1/);
  assert.match(r.all, /consolidate says no docs line/);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "false");
});

test("a hook that leaves a new file refuses the gate, and a waiver does not cover that", async (t) => {
  const dir = await routeClass(t);
  script(dir, ".ai/hooks/w.sh", "touch hook-was-here.txt\n");
  configLine(dir, "hooks.ready: [.ai/hooks/w.sh]");
  let r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ready changed files git can see/);
  notReady(dir);

  // The same hook, now failing too and waived: the check that it wrote nothing still stands.
  fs.rmSync(path.join(dir, "hook-was-here.txt"));
  script(dir, ".ai/hooks/w.sh", "touch hook-was-here.txt\nexit 1\n");
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/w.sh", "--reason", "known"]);
  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ready changed files git can see/);
  notReady(dir);
});

/** Whether the process `pid` (as bash numbers it) has ended or is only a zombie, within two seconds. */
function gone(pid: string): boolean {
  const script = `for _ in $(seq 20); do
  if ! kill -0 ${pid} 2>/dev/null; then exit 0; fi
  if [ -r /proc/${pid}/stat ] && [ "$(cut -d' ' -f3 /proc/${pid}/stat)" = Z ]; then exit 0; fi
  sleep 0.1
done
kill -9 ${pid} 2>/dev/null
exit 1`;
  return proc("bash", ["-c", script]).code === 0;
}

// The stop of a hook's process tree is held on POSIX only, as os/process.test.ts holds runHook's and runBounded's.
test("a hook past hooks.timeout is stopped with what it started and refuses, with its output and the advice", { skip: process.platform === "win32" ? "the stop of a Git Bash process tree is not held on Windows (os/process.test.ts)" : false }, async (t) => {
  const dir = await routeClass(t);
  hangHook(dir, ".ai/hooks/hang.sh");
  configLine(dir, "hooks.ready: [.ai/hooks/hang.sh]");
  configLine(dir, "hooks.timeout: 1s");
  const start = Date.now();
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.ok(Date.now() - start < 7000, `the gate waited ${Date.now() - start} ms for a hook limited to 1s`);
  assert.match(r.all, /hooks\.ready refused T-1/);
  assert.match(r.all, /hook \.ai\/hooks\/hang\.sh did not finish in 1s and was stopped/);
  assert.match(r.all, /before the hang/);
  assert.match(r.all, /raise hooks\.timeout/);
  notReady(dir);
  // What the hook started is stopped with it, given a moment: the stopped child may wait to be reaped by whoever
  // inherited it.
  const child = readFile(dir, ".ai/hooks/hang.sh.pid").trim();
  assert.match(child, /^\d+$/, "the hook recorded no child to check");
  assert.ok(gone(child), `the child the hook started (${child}) outlived the stop`);
});

test("hooks.timeout is per hook, and a waived timeout warns and passes", async (t) => {
  const dir = await routeClass(t);
  hangHook(dir, ".ai/hooks/hang.sh");
  gateHook(dir, ".ai/hooks/after.sh", 1, "ran after the hang");
  configLine(dir, "hooks.ready: [.ai/hooks/hang.sh, .ai/hooks/after.sh]");
  configLine(dir, "hooks.timeout: 1s");
  let r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/hang\.sh did not finish in 1s/);
  assert.match(r.all, /hook \.ai\/hooks\/after\.sh exited 1/);
  assert.match(r.all, /ready says ran after the hang/);

  // Waive both: the timeout and the failing exit warn, and ready is written.
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/hang.sh", "--reason", "the tool it needs hangs here"]);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/after.sh", "--reason", "known"]);
  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /hook \.ai\/hooks\/hang\.sh \(hooks\.ready\) did not finish in 1s and was stopped, waived for T-1: the tool it needs hangs here/);
  assert.match(r.all, /before the hang/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("hooks.timeout that is not a duration warns and uses five minutes", async (t) => {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 0, "quick");
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  configLine(dir, "hooks.timeout: abc");
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /hooks\.timeout abc is not a duration; using 5m/);
  assert.match(r.all, /ready says quick/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("hooks.timeout in the clone's own settings is ignored, and 0 waits for the hook", async (t) => {
  const dir = await routeClass(t);
  script(dir, ".ai/hooks/slow.sh", "sleep 2\necho slow but done\n");
  configLine(dir, "hooks.ready: [.ai/hooks/slow.sh]");
  writeFile(dir, ".ai/config.local.yaml", "hooks.timeout: 1s\n");
  let r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /slow but done/);

  await ok(dir, ["task", "set", "T-1", "status", "active"]);
  configLine(dir, "hooks.timeout: 0");
  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /slow but done/);
});

// --- hook waivers ---------------------------------------------------------------------------------------------------------

/** T-1 at class T0 with `hooks.ready` naming a refusing hook (check.sh, exit 3) and another (other.sh, exit 1). */
async function waiveSetup(t: T, list = ".ai/hooks/check.sh, .ai/hooks/other.sh"): Promise<string> {
  const dir = await routeClass(t);
  gateHook(dir, ".ai/hooks/check.sh", 3, "docs not updated");
  gateHook(dir, ".ai/hooks/other.sh", 1, "other refuses");
  configLine(dir, `hooks.ready: [${list}]`);
  return dir;
}

const waivers = (dir: string): string => readFile(dir, ".ai/workspace/tasks/T-1/waivers");
const today = new Date(1795788180 * 1000).toISOString().slice(0, 10);

test("a waiver lets its own hook and gate through, keeps the hook's output in the trace, and is recorded in the waivers file", async (t) => {
  const dir = await waiveSetup(t, ".ai/hooks/check.sh");
  let r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "docs land in the next task"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(r.out, "waived: hooks.ready .ai/hooks/check.sh for T-1\n");

  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /hook \.ai\/hooks\/check\.sh \(hooks\.ready\) exited 3, waived for T-1: docs land in the next task/);
  assert.match(r.all, /ready says docs not updated/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
  assert.equal(waivers(dir).replace(/\d{4}-\d\d-\d\d/, "DATE"), "ready\t.ai/hooks/check.sh\tDATE\tdocs land in the next task\n");
  assert.match(waivers(dir), new RegExp(`^ready\\t\\.ai/hooks/check\\.sh\\t${today}\\t`));
});

test("a waiver leaves another hook of the gate refusing, and the refusal names the waived one as waived", async (t) => {
  const dir = await waiveSetup(t);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "known"]);
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/other\.sh exited 1/);
  assert.ok(!r.all.includes("hook .ai/hooks/check.sh exited 3\n"), r.all);
  assert.match(r.all, /waived for T-1: known/);
  notReady(dir);
});

test("a waiver at one gate does not cover the same hook at another", async (t) => {
  const dir = await routeClass(t);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  gateHook(dir, ".ai/hooks/check.sh", 1, "no docs line");
  configLine(dir, "hooks.ready: [.ai/hooks/check.sh]");
  configLine(dir, "hooks.consolidate: [.ai/hooks/check.sh]");
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "only at ready"]);
  const r = await cmd(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.consolidate refused T-1/);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "false");
});

test("a waiver needs a single-line reason, and --reason and --withdraw exclude each other", async (t) => {
  const dir = await waiveSetup(t);
  const base = ["waive", "T-1", "ready", ".ai/hooks/check.sh"];
  let r = await cmd(dir, base);
  assert.equal(r.code, 1);
  assert.match(r.all, /--reason is required/);
  r = await cmd(dir, [...base, "--reason", ""]);
  assert.equal(r.code, 1);
  assert.match(r.all, /--reason must not be empty/);
  r = await cmd(dir, [...base, "--reason", "two\nlines"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /single line with no tab/);
  r = await cmd(dir, [...base, "--reason", "a\tb"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /single line with no tab/);
  r = await cmd(dir, [...base, "--reason", "x", "--withdraw"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /exclude each other/);
  assert.ok(!fs.existsSync(path.join(taskDir(dir, "T-1"), "waivers")));
});

test("a waiver refuses an unknown gate, a path the gate does not name, and an unknown task", async (t) => {
  const dir = await waiveSetup(t);
  let r = await cmd(dir, ["waive", "T-1", "deploy", ".ai/hooks/check.sh", "--reason", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /invalid gate: deploy \(expected ready\|consolidate\|ship\)/);
  r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/chek.sh", "--reason", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /\.ai\/hooks\/chek\.sh is not named by hooks\.ready/);
  assert.match(r.all, /\.ai\/hooks\/check\.sh/);
  r = await cmd(dir, ["waive", "T-1", "ship", ".ai/hooks/check.sh", "--reason", "x"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /is not named by hooks\.ship/);
  r = await cmd(dir, ["waive", "nope", "ready", ".ai/hooks/check.sh", "--reason", "x"]);
  assert.equal(r.code, 1);
  assert.ok(!fs.existsSync(path.join(taskDir(dir, "T-1"), "waivers")));
});

test("waiving again replaces the reason of that hook only, and a backslash in a reason stays a backslash", async (t) => {
  const dir = await waiveSetup(t);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "first"]);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/other.sh", "--reason", "second hook"]);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "better reason"]);
  const lines = waivers(dir).trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.ok(waivers(dir).includes("better reason") && waivers(dir).includes("second hook"));
  assert.ok(!waivers(dir).includes("first"));

  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "a\\tb"]);
  const row = waivers(dir).trimEnd().split("\n").find((l) => l.includes("check.sh"));
  assert.equal(row?.split("\t")[3], "a\\tb");
});

test("a withdrawn waiver makes the gate refuse again, and withdrawing a missing one refuses", async (t) => {
  const dir = await waiveSetup(t, ".ai/hooks/check.sh");
  let r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/check.sh", "--withdraw"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /has no waiver of \.ai\/hooks\/check\.sh at hooks\.ready/);

  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "known"]);
  r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/check.sh", "--withdraw"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(r.out, "withdrawn: hooks.ready .ai/hooks/check.sh for T-1\n");
  assert.equal(waivers(dir), "");
  r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hook \.ai\/hooks\/check\.sh exited 3/);
});

test("a waiver is refused while an autopilot run is on and allowed once it is stopped", async (t) => {
  const dir = await waiveSetup(t);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  let r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "known"]);
  assert.equal(r.code, 1);
  assert.ok(
    r.all.includes("T-1 has an autopilot run on; a hook refusal is a stop of the run: stop it (jig task autopilot T-1 stop --reason <text>) and a person waives it"),
    r.all,
  );
  assert.ok(!fs.existsSync(path.join(taskDir(dir, "T-1"), "waivers")));

  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "hook refused"]);
  r = await cmd(dir, ["waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", "known"]);
  assert.equal(r.code, 0, r.all);
  assert.match(waivers(dir), /known/);
});

test("a waiver lets a hook path that does not exist pass with a warning", async (t) => {
  const dir = await routeClass(t);
  configLine(dir, "hooks.ready: [.ai/hooks/gone.sh]");
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/gone.sh", "--reason", "path fixed in main"]);
  const r = await cmd(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /hook \.ai\/hooks\/gone\.sh does not exist in/);
  assert.match(r.all, /waived for T-1: path fixed in main/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("the usage and the help list waive, and a bare `task waive` prints its usage", async (t) => {
  const dir = taskProject(t);
  let r = await cmd(dir, ["help"]);
  assert.equal(r.code, 0);
  assert.match(r.all, /\|gate\|waive\|route/);
  r = await cmd(dir, ["waive", "--help"]);
  assert.equal(r.code, 0);
  assert.match(r.all, /usage: jig task waive <id> ready\|consolidate\|ship <path> --reason <text>/);
  assert.match(r.all, /--withdraw/);
  r = await cmd(dir, ["waive"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /usage: jig task waive/);
});

test("task list --json carries each task's waivers, with the reason escaped", async (t) => {
  const dir = await waiveSetup(t);
  await ok(dir, ["task", "waive", "T-1", "ready", ".ai/hooks/check.sh", "--reason", 'say "hi"']);
  let r = await jig(dir, ["task", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`"waivers":[{"gate":"ready","path":".ai/hooks/check.sh","date":"${today}","reason":"say \\"hi\\""}]`), r.out);
  await ok(dir, ["task", "new", "T-2"]);
  r = await jig(dir, ["task", "list", "--json"]);
  assert.ok(r.out.includes('"waivers":[]'), r.out);
});

// --- hooks.ship and the waivers a ship names --------------------------------------------------------------------------------

/**
 * A project with a bare `origin`, T-1 started on its own branch, a ship hook at `hooks.ship` (printing "ship check" and
 * exiting `code`), the verify sign-off and the knowledge decision made, `agent.git` at commit, one staged file and a commit
 * message (`gate_hook_ship_setup` of the bash tests).
 */
async function shipSetup(t: T, code: number): Promise<string> {
  const dir = taskProject(t);
  const origin = path.join(tmpDir(t), "origin.git");
  git(dir, "clone", "-q", "--bare", ".", origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: commit\n");
  gateHook(dir, ".ai/hooks/ship.sh", code, "ship check");
  configLine(dir, "hooks.ship: [.ai/hooks/ship.sh]");
  git(dir, "add", ".ai/config.yaml", ".ai/hooks/ship.sh");
  git(dir, "commit", "-q", "-m", "fixture: a ship hook");
  stage(dir);
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
  return dir;
}

/** One file, staged, belonging to the task (`ship_stage_change`). */
function stage(dir: string): void {
  writeFile(dir, "ship.txt", "ship change\n");
  git(dir, "add", "ship.txt");
}

const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();

test("a failing ship hook refuses before the commit, at every agent.git level, and leaves the change staged", async (t) => {
  const dir = await shipSetup(t, 1);
  const before = head(dir);
  let r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /task ship: the project's hooks\.ship refused T-1/);
  assert.match(r.all, /ship says ship check/);
  assert.equal(head(dir), before);
  assert.match(git(dir, "status", "--porcelain", "--", "ship.txt"), /^A {2}ship\.txt/);

  // The hook is asked at level none too: the clone's own setting does not switch a team's check off.
  writeFile(dir, ".ai/config.local.yaml", "agent.git: none\n");
  r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ship refused T-1/);
  assert.equal(head(dir), before);
});

test("a passing ship hook warns with its output and the ship commits", async (t) => {
  const dir = await shipSetup(t, 0);
  const before = head(dir);
  const r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /hook \.ai\/hooks\/ship\.sh \(hooks\.ship\) passed with output/);
  assert.match(r.all, /committed /);
  assert.notEqual(head(dir), before);
});

test("a ship hook that changes a tracked file, or commits, refuses the ship", async (t) => {
  const dir = await shipSetup(t, 0);
  script(dir, ".ai/hooks/ship.sh", 'printf "formatted\\n" >> README.md\n');
  writeFile(dir, "README.md", "base\n");
  git(dir, "add", "README.md", ".ai/hooks/ship.sh");
  git(dir, "commit", "-q", "-m", "fixture: a writing hook");
  stage(dir);
  let before = head(dir);
  let r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ship changed files git can see/);
  assert.equal(head(dir), before);

  // A hook that commits its change leaves a clean tree; the ship still refuses because HEAD moved.
  git(dir, "checkout", "--", "README.md");
  script(dir, ".ai/hooks/ship.sh", 'printf "formatted\\n" >> README.md\ngit add README.md\ngit commit -q -m "hook commit"\n');
  git(dir, "add", ".ai/hooks/ship.sh");
  git(dir, "commit", "-q", "-m", "fixture: a committing hook");
  stage(dir);
  before = head(dir);
  r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /hooks\.ship changed files git can see/);
  assert.notEqual(head(dir), before, "the hook's own commit is the only one that moved HEAD");
});

test("a waived ship hook is named in the commit message once, even when the message already carries the block", async (t) => {
  const dir = await shipSetup(t, 1);
  await ok(dir, ["task", "waive", "T-1", "ship", ".ai/hooks/ship.sh", "--reason", "CI covers it"]);
  let r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /task ship: hook waivers named: 1/);
  assert.match(r.all, /waived for T-1: CI covers it/);
  assert.ok(git(dir, "log", "-1", "--format=%B").includes("Hook waivers:\n- hooks.ship .ai/hooks/ship.sh: CI covers it"));

  // A message that already has the block is not given a second one.
  stage(dir);
  writeFile(dir, "ship.txt", "second change\n");
  git(dir, "add", "ship.txt");
  fs.appendFileSync(path.join(dir, "msg.txt"), "\nHook waivers:\n- hooks.ship .ai/hooks/ship.sh: written by hand\n");
  r = await cmd(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 0, r.all);
  const body = git(dir, "log", "-1", "--format=%B");
  assert.equal(body.split("\n").filter((l) => l === "Hook waivers:").length, 1, body);
  assert.ok(body.includes("written by hand"), body);
});

/** A fake GitHub that has no pull request for the branch, creates one, and keeps what `pr create` was given. */
function prForge(): { f: ReturnType<typeof forge>; created: { argv: string[]; body: string } } {
  const created = { argv: [] as string[], body: "" };
  const f = forge([
    { match: "auth status", answer: { stdout: "" } },
    { match: "api user", answer: { stdout: "me\n" } },
    { match: "pr list", answer: { stdout: "null\n" } },
    {
      match: "pr create",
      answer: (args) => {
        created.argv = [...args];
        const at = args.indexOf("--body-file");
        if (at >= 0 && args[at + 1] !== undefined) created.body = fs.readFileSync(args[at + 1] as string, "utf8");
        return { stdout: "https://github.com/example/example/pull/99\n" };
      },
    },
  ]);
  return { f, created };
}

/** shipSetup with GitHub as the forge, committed before the task branch's own work, and `agent.git: pr`. */
async function prShipSetup(t: T): Promise<string> {
  const dir = await shipSetup(t, 1);
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8").replace(/^forge:.*\n/m, "") + "forge: github\n");
  git(dir, "add", ".ai/config.yaml");
  git(dir, "commit", "-q", "-m", "fixture: github is the forge");
  writeFile(dir, ".ai/config.local.yaml", "agent.git: pr\n");
  writeFile(dir, "ship.txt", "ship change, again\n");
  git(dir, "add", "ship.txt");
  return dir;
}

test("a waived ship hook is named in the pull request body: appended to a body file once, and made from the message when there is none", async (t) => {
  const dir = await prShipSetup(t);
  await ok(dir, ["task", "waive", "T-1", "ship", ".ai/hooks/ship.sh", "--reason", "CI covers it"]);
  writeFile(dir, "body.txt", "Body from a file.\n");
  let p = prForge();
  let r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt", "--body-file", "body.txt"], { forge: p.f });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(p.created.body.includes("Body from a file."), p.created.body);
  assert.ok(p.created.body.includes("Hook waivers:\n- hooks.ship .ai/hooks/ship.sh: CI covers it"), p.created.body);
  assert.equal(p.created.body.split("\n").filter((l) => l === "Hook waivers:").length, 1, p.created.body);

  // No body file: the body is made from the message, which carries the block.
  writeFile(dir, "ship.txt", "second change\n");
  git(dir, "add", "ship.txt");
  p = prForge();
  r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt"], { forge: p.f });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(p.created.body.includes("- hooks.ship .ai/hooks/ship.sh: CI covers it"), p.created.body);
});

test("a draft ship runs no ship hook, though it would refuse", async (t) => {
  const dir = await prShipSetup(t);
  const p = prForge();
  const r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt", "--draft"], { forge: p.f });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(!(r.err + r.out).includes("hooks.ship refused"), r.err + r.out);
  assert.ok(!(r.err + r.out).includes("ship says"), r.err + r.out);
  assert.ok(p.created.argv.includes("--draft"), p.created.argv.join(" "));
});

test("a waived ship hook is named on a draft ship, and the draft runs no hook", async (t) => {
  const dir = await prShipSetup(t);
  await ok(dir, ["task", "waive", "T-1", "ship", ".ai/hooks/ship.sh", "--reason", "kept for the draft"]);
  const p = prForge();
  const r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt", "--draft"], { forge: p.f });
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /task ship: hook waivers named: 1/);
  assert.ok(!(r.err + r.out).includes("ship says"), r.err + r.out);
  assert.ok(git(dir, "log", "-1", "--format=%B").includes("- hooks.ship .ai/hooks/ship.sh: kept for the draft"), git(dir, "log", "-3", "--format=%H %s%n%B") + r.out + r.err);
  assert.ok(p.created.argv.includes("--draft"), p.created.argv.join(" "));
});
