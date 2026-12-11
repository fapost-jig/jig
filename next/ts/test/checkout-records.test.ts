// What a checkout records about itself and says about its neighbours (core/checkout/record.ts, occupants.ts, status/checkout.ts):
// the checkout record, the name of a working record, the HEAD-moved notice and who is owed it, the `working here:` lines of
// `jig status`, the busy window (`checkout.busy_ttl`), and the roots a record never takes on hearsay. Moved from
// tests/checkout.t.sh (task bash-tests-to-ts-6), which ran the bash recorder through the dispatcher. The behaviour rests on
// adr-20260924-a-checkout-records-what-is-happening-in-it and adr-20261210-parity-is-retired-after-its-last-run (the
// records name the command that was run, not the nested jig processes bash recorded). Every command runs in-process with
// the real git; no session id is set unless a test asks for one.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, makeProject, proc, tmpDir } from "./helpers.ts";
import { git, jig, jigTask, ok, started } from "./task-helpers.ts";
import { linkScene, nestedProject } from "./task-worktree-helpers.ts";
import { ageRec, asSession, checkoutProject, putRec, rec, recText } from "./checkout-helpers.ts";

const head = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
const MOVED = "checkout: HEAD here moved";

// --- the checkout record and the name of a working record ---------------------------------------------------------------

test("every command records itself in runtime/checkout; help, version and an uninitialised project leave no records", async (t) => {
  const dir = checkoutProject(t);
  const r = await jig(dir, ["task", "list", "--all"]);
  assert.equal(r.code, 0, r.err);
  assert.match(recText(dir, "checkout") ?? "", /^command: task list --all$/m);

  const bare = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: bare, env: cleanEnv({ HOME: bare }) });
  const status = await jig(bare, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.ok(status.out.includes("initialised: no"), status.out);
  assert.equal((await jig(bare, ["help"])).code, 0);
  assert.equal((await jig(bare, ["version"])).code, 0);
  assert.equal(fs.existsSync(path.join(bare, ".ai", "runtime")), false, "an uninitialised project got a runtime directory");
});

test("a working record is named by the task on HEAD, else by the task an argument names; no other argument names one", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  // `task new` only files the workspace; it never moves HEAD.
  assert.equal(head(dir), "main");
  const show = await jig(dir, ["task", "show", "T-1"]);
  assert.equal(show.code, 0, show.err);
  assert.match(recText(dir, "working/T-1") ?? "", /^command: task show T-1$/m);

  // A subcommand word is no task id just because its characters would pass: a workspace must exist.
  const other = checkoutProject(t);
  await jig(other, ["knowledge", "check"]);
  assert.equal(fs.existsSync(rec(other, "working")), false);

  // HEAD names the task of a started one, whatever the arguments say.
  const onHead = checkoutProject(t);
  await started(onHead, "T-1");
  fs.rmSync(rec(onHead, "working"), { recursive: true, force: true });
  const status = await jig(onHead, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.match(recText(onHead, "working/T-1") ?? "", /^command: status$/m);
});

test("a line break in the command is folded: the working record keeps one command line and takes no key from an argument", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await jig(dir, ["task", "show", "T-1", "--x\nended: forged"]);
  const body = recText(dir, "working/T-1") ?? "";
  assert.equal(body.split("\n").filter((l) => l.startsWith("command: ")).length, 1, body);
  assert.equal(body.split("\n").filter((l) => l.startsWith("ended:")).length, 0, body);
});

// --- the HEAD-moved notice ---------------------------------------------------------------------------------------------

test("the notice reports a moved HEAD on a command a session orients itself with, once, and leaves stdout the bare id", async (t) => {
  const dir = checkoutProject(t);
  await started(dir, "T-1");
  const real = head(dir);
  const stale = "command: task start T-1\nbranch_reported: bogus-branch\n";
  putRec(dir, "checkout", stale);

  let r = await jig(dir, ["task", "current"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "T-1\n");
  assert.ok(r.err.includes(`${MOVED} bogus-branch -> ${real} since you were told`), r.err);
  assert.match(recText(dir, "checkout") ?? "", new RegExp(`^branch_reported: ${real}$`, "m"));
  // Told: a second run is silent.
  r = await jig(dir, ["task", "current"]);
  assert.equal(r.out, "T-1\n");
  assert.ok(!r.err.includes(MOVED), r.err);

  // Only the commands a session orients itself with owe the notice (status, task current, task list); reading a task, its
  // artifacts or the knowledge does not, and leaves `branch_reported` where it was.
  for (const argv of [["status"], ["task", "current"], ["task", "list"]]) {
    putRec(dir, "checkout", stale);
    r = await jig(dir, argv);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes(`${MOVED} bogus-branch -> ${real}`), `jig ${argv.join(" ")} is a command a session orients itself with: ${r.err}`);
  }
  for (const argv of [["task", "show", "T-1"], ["task", "artifacts", "T-1"], ["knowledge", "check"]]) {
    putRec(dir, "checkout", stale);
    r = await jig(dir, argv);
    assert.ok(!r.err.includes(MOVED), `jig ${argv.join(" ")} does not orient a session and must stay quiet: ${r.err}`);
    assert.match(recText(dir, "checkout") ?? "", /^branch_reported: bogus-branch$/m);
  }
});

test("the status page's own redraw does not eat the notice owed to a neighbour", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const before = head(dir);
  // A page must exist for any redraw to run; writing it also tells the shared checkout file the branch we are on.
  const html = await jig(dir, ["status", "--html"]);
  assert.equal(html.code, 0, html.err);
  assert.ok(fs.existsSync(rec(dir, "status.html")));
  assert.match(recText(dir, "checkout") ?? "", new RegExp(`^branch_reported: ${before}$`, "m"));

  // `task start` moves HEAD, is not a command that orients, and ends in one redraw of the page: the re-entrant
  // `status --refresh` must not have answered for the neighbour.
  const start = await jig(dir, ["task", "start", "T-1"]);
  assert.equal(start.code, 0, start.err);
  const after = head(dir);
  assert.notEqual(before, after, "task start did not move HEAD");
  const r = await jig(dir, ["task", "current"]);
  assert.equal(r.out, "T-1\n");
  assert.ok(r.err.includes(`${MOVED} ${before} -> ${after} since you were told`), r.err);
});

test("the notice is personal to each session: the one that moved HEAD cannot consume it for the others", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);

  // Session A orients itself while HEAD is still the base branch.
  let r = await asSession(dir, "session-a", ["task", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.err.includes(MOVED), r.err);
  assert.ok(fs.existsSync(rec(dir, "told/session-a")));

  // Session B orients, then starts the task, which moves this checkout's HEAD.
  await asSession(dir, "session-b", ["task", "list"]);
  const start = await asSession(dir, "session-b", ["task", "start", "T-1"]);
  assert.equal(start.code, 0, start.err);

  // B gets one true line about a move it made itself.
  r = await asSession(dir, "session-b", ["task", "list"]);
  assert.ok(r.err.includes(`${MOVED} main -> task/T-1`), r.err);
  // A is still owed the message: B did not eat it.
  r = await asSession(dir, "session-a", ["task", "list"]);
  assert.ok(r.err.includes(`${MOVED} main -> task/T-1`), r.err);
  // Told once, told for good: for that session alone.
  r = await asSession(dir, "session-a", ["task", "list"]);
  assert.ok(!r.err.includes(MOVED), r.err);
});

// --- `jig status`: the "working here:" lines and the busy window -------------------------------------------------------

test("status names the live records of other work here, and not the task its reader sits on", async (t) => {
  const dir = checkoutProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "new", "T-2"]);
  putRec(dir, "working/T-2", "command: verify\n");
  putRec(dir, "working/some-other-session", "command: verify\n");

  const r = await jig(dir, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("working here: task T-2 (jig verify,"), r.out);
  assert.ok(r.out.includes("working here: another session (jig verify,"), r.out);
  // T-1's branch is HEAD here: the reader is sitting on it and is not told.
  assert.ok(!r.out.includes("working here: task T-1"), r.out);
});

test("a record older than the busy window is hidden and kept, a leftover temporary is no neighbour, a directory is read whole", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  putRec(dir, "working/T-2", "command: verify\n");
  ageRec(dir, "working/T-2");
  // A killed writer leaves a dotfile no reader may take for a record.
  putRec(dir, "working/.tmp.T-2.99999", "command: verify\n");
  let r = await jig(dir, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("working here:"), r.out);
  // Nothing here deletes a record past the window.
  assert.ok(fs.existsSync(rec(dir, "working/T-2")));

  // Eight records, four of them past the window: the four live ones are all that is reported.
  for (let i = 1; i <= 8; i++) putRec(dir, `working/bulk-${i}`, `command: verify-${i}\n`);
  for (let i = 1; i <= 4; i++) ageRec(dir, `working/bulk-${i}`);
  r = await jig(dir, ["status"]);
  const lines = r.out.split("\n").filter((l) => l.startsWith("working here:"));
  assert.equal(lines.length, 4, r.out);
  for (let i = 5; i <= 8; i++) assert.ok(lines.some((l) => l.startsWith(`working here: another session (jig verify-${i},`)), r.out);
  assert.ok(!r.out.includes("jig verify-1"), r.out);
  assert.ok(!r.out.includes("jig verify-4"), r.out);
});

test("checkout.busy_ttl in the config sets the busy window, and a value that is no duration falls back to the default", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "checkout.busy_ttl: 1s\n");
  putRec(dir, "working/T-2", "command: verify\n");
  ageRec(dir, "working/T-2");
  let r = await jig(dir, ["status"]);
  assert.ok(!r.out.includes("working here:"), r.out);

  const cfg = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/^checkout\.busy_ttl:.*$/m, "checkout.busy_ttl: 99999d"));
  r = await jig(dir, ["status"]);
  assert.ok(r.out.includes("working here: task T-2 (jig verify,"), r.out);

  // A mistyped setting must not take `jig status` down: a fresh record is within the 12h default and still shows.
  fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/^checkout\.busy_ttl:.*$/m, "checkout.busy_ttl: nonsense"));
  putRec(dir, "working/T-2", "command: verify\n");
  r = await jig(dir, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("working here: task T-2 (jig verify,"), r.out);
});

test("checkout.busy_ttl is a per-clone setting: set --local takes it, shows it local, refuses a value that is no duration", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  let r = await jig(dir, ["config", "set", "checkout.busy_ttl", "1s", "--local"]);
  assert.equal(r.code, 0, r.err + r.out);
  putRec(dir, "working/T-2", "command: verify\n");
  ageRec(dir, "working/T-2");
  r = await jig(dir, ["status"]);
  assert.ok(!r.out.includes("working here:"), r.out);

  r = await jig(dir, ["config", "show", "--local"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("checkout.busy_ttl: 1s"), r.out);
  assert.ok(!r.out.includes("ignored: checkout.busy_ttl"), r.out);

  r = await jig(dir, ["config", "set", "checkout.busy_ttl", "nonsense", "--local"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("not a duration"), r.out + r.err);
});

test("a session's own record is not a neighbour, and its id names the run's record", async (t) => {
  const dir = checkoutProject(t);
  // No task on HEAD and none named in the arguments, so the session id names the record.
  let r = await asSession(dir, "this-session-id", ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(rec(dir, "working/this-session-id")));
  assert.ok(!r.out.includes("working here:"), r.out);
  // Another session's record is exactly what the reader is owed.
  putRec(dir, "working/other-session-id", "command: verify\n");
  r = await asSession(dir, "this-session-id", ["status"]);
  assert.ok(r.out.includes("working here: another session (jig verify,"), r.out);
  assert.ok(!r.out.includes("this-session-id"), r.out);
});

test("the session id survives a manifest source that cannot be reached; where no runtime names sessions, status says so", async (t) => {
  const dir = checkoutProject(t);
  fs.writeFileSync(path.join(dir, ".ai", "manifest"), "jig.source: /nonexistent/jig-source\n---\n");
  let r = await asSession(dir, "session-x", ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(rec(dir, "working/session-x")));
  assert.ok(!r.out.includes("sessions: not observable"), r.out);

  const codex = checkoutProject(t);
  fs.appendFileSync(path.join(codex, ".ai", "config.yaml"), "adapters: [codex]\n");
  r = await asSession(codex, "session-x", ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("sessions: not observable (no active runtime names its sessions here)"), r.out);
  // With no name, the run leaves no record of its own.
  assert.equal(fs.existsSync(rec(codex, "working/session-x")), false);
});

test("a task living in another worktree is not work here: status does not name it and reading it does not re-declare it", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  const start = await jigTask(dir, ["start", "T-2", "--worktree"]);
  assert.equal(start.code, 0, start.err);
  // HEAD here never moved, and T-2's branch is checked out in its own tree.
  assert.equal(head(dir), "main");

  // `task start --worktree` recorded the work before the tree existed, so the record is stale from birth; the reader is
  // where that shows, and `jig status` must not print both halves of the contradiction.
  assert.ok(fs.existsSync(rec(dir, "working/T-2")));
  const r = await jig(dir, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("worktree="), r.out);
  assert.ok(!r.out.includes("working here: task T-2"), r.out);

  fs.rmSync(rec(dir, "working/T-2"));
  await jig(dir, ["task", "show", "T-2"]);
  assert.equal(fs.existsSync(rec(dir, "working/T-2")), false);
});

// --- "here" is never taken on hearsay ----------------------------------------------------------------------------------

test("a record goes where the command runs, whatever JIG_PROJECT, GIT_DIR or GIT_WORK_TREE name", async (t) => {
  const dir = checkoutProject(t);
  const elsewhere = path.join(tmpDir(t), "elsewhere");
  fs.mkdirSync(elsewhere);
  makeProject(elsewhere, "profiles: [generic]\n");

  let r = await jig(dir, ["task", "list"], { env: { JIG_PROJECT: elsewhere } });
  assert.equal(r.code, 0, r.err);
  assert.match(recText(dir, "checkout") ?? "", /^command: task list$/m);
  assert.equal(fs.existsSync(path.join(elsewhere, ".ai", "runtime")), false);

  fs.rmSync(rec(dir, "checkout"));
  r = await jig(dir, ["task", "list"], { env: { GIT_DIR: path.join(elsewhere, ".git"), GIT_WORK_TREE: elsewhere } });
  assert.equal(r.code, 0, r.err);
  assert.match(recText(dir, "checkout") ?? "", /^command: task list$/m);
  assert.equal(fs.existsSync(path.join(elsewhere, ".ai", "runtime")), false);
});
