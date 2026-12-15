// What a session's records do to the others: `task start` refuses an occupied checkout, and the taken records say which
// session works which task (core/checkout/occupants.ts, taken.ts, record.ts). Moved from tests/checkout.t.sh (task
// bash-tests-to-ts-6). The behaviour rests on adr-20260924-a-checkout-records-what-is-happening-in-it (the refusal, the
// busy window) and adr-20261030-a-task-another-session-works-on-is-not-advised (the taken records), and on
// adr-20261210-parity-is-retired-after-its-last-run (the records name the command that was run). Commands run in-process with
// the real git; a session is an id in the environment.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig, jigTask, ok, started, state, taskDir, writeFile } from "./task-helpers.ts";
import { linkScene, nestedProject } from "./task-worktree-helpers.ts";
import { ageRec, asSession, checkoutProject, putRec, rec, recText } from "./checkout-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { paths } from "../src/core/os/paths.ts";

const head = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
const said = (r: { out: string; err: string }): string => r.out + r.err;

// --- `task start` refuses an occupied checkout ---------------------------------------------------------------------------

test("start is refused while another session is here: the message names the task and the other road, nothing is created or deleted", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);

  let r = await asSession(dir, "session-a", ["task", "start", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(rec(dir, "working/T-1")));

  r = await asSession(dir, "session-b", ["task", "start", "T-2"]);
  assert.equal(r.code, 1);
  assert.ok(said(r).includes("this checkout is in use: task T-1 ran `jig task start T-1`"), said(r));
  assert.ok(said(r).includes("jig task start T-2 --worktree"), said(r));
  assert.ok(!said(r).includes("delete "), said(r));
  assert.ok(!said(r).includes("--force"), said(r));
  assert.equal(head(dir), "task/T-1");
  assert.ok(fs.existsSync(rec(dir, "working/T-1")));
  assert.ok(!/^branch:/m.test(state(dir, "T-2")), "a refused start recorded a branch");

  // Two records are refused for together, and the message says there are more: a second task holds the branch too.
  await ok(dir, ["task", "new", "T-3"]);
  fs.appendFileSync(path.join(taskDir(dir, "T-3"), "state"), "branch: task/T-1\n");
  putRec(dir, "working/T-3", "command: verify\n");
  r = await jig(dir, ["task", "start", "T-2"]);
  assert.equal(r.code, 1);
  assert.ok(said(r).includes("(and 1 more)"), said(r));
});

test("start is not refused by records that stand for no one: a task never started, this session's own, another's `task new`", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "task-a"]);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);
  putRec(dir, "working/T-1", "command: task show T-1\n");

  // `task new` in another session moves no HEAD and starts nothing: its record is named by the session.
  let r = await asSession(dir, "session-x", ["task", "new", "task-b"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(rec(dir, "working/session-x")));
  // The session's own record is not a neighbour, in the refusal as in the report.
  await asSession(dir, "session-a", ["status"]);
  assert.ok(fs.existsSync(rec(dir, "working/session-a")));

  r = await asSession(dir, "session-a", ["task", "start", "T-2"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(head(dir), "task/T-2");
  assert.ok(fs.existsSync(rec(dir, "working/session-x")));
});

test("start is not refused by a record past the busy window, and the record is kept", async (t) => {
  const dir = checkoutProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "new", "T-2"]);
  let r = await jig(dir, ["task", "start", "T-2"]);
  assert.equal(r.code, 1, "the fresh record of T-1 must refuse");
  ageRec(dir, "working/T-1");
  r = await jig(dir, ["task", "start", "T-2"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(head(dir), "task/T-2");
  assert.ok(fs.existsSync(rec(dir, "working/T-1")));
});

test("start is not refused by a task that is over (consolidated, abandoned, archived) or whose branch left this checkout", async (t) => {
  // A finished task's record says nothing about who is here now.
  const closed = checkoutProject(t);
  await started(closed, "T-1");
  await ok(closed, ["task", "new", "T-2"]);
  await ok(closed, ["task", "set", "T-1", "class", "T0"]);
  await ok(closed, ["task", "set", "T-1", "status", "ready"]);
  await ok(closed, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  await ok(closed, ["task", "set", "T-1", "status", "consolidated"]);
  assert.ok(fs.existsSync(rec(closed, "working/T-1")));
  assert.equal((await jig(closed, ["task", "start", "T-2"])).code, 0);

  // An abandoned task is over, and so is its record.
  const abandoned = checkoutProject(t);
  await started(abandoned, "T-1");
  await ok(abandoned, ["task", "new", "T-2"]);
  await ok(abandoned, ["task", "abandon", "T-1"]);
  assert.ok(fs.existsSync(rec(abandoned, "working/T-1")));
  assert.equal((await jig(abandoned, ["task", "start", "T-2"])).code, 0);

  // An archived task is out of the work too, whatever branch it still names.
  const archived = checkoutProject(t);
  await started(archived, "T-1");
  await ok(archived, ["task", "new", "T-2"]);
  await ok(archived, ["task", "archive", "T-1"]);
  assert.ok(fs.existsSync(rec(archived, "working/T-1")));
  assert.equal((await jig(archived, ["task", "start", "T-2"])).code, 0);

  // One session that finishes a task, goes back to the base and starts the next is not occupying the tree.
  const left = checkoutProject(t);
  await started(left, "T-1");
  await ok(left, ["task", "set", "T-1", "class", "T0"]);
  await ok(left, ["task", "set", "T-1", "status", "ready"]);
  git(left, "checkout", "-q", "main");
  await ok(left, ["task", "new", "T-2"]);
  assert.ok(fs.existsSync(rec(left, "working/T-1")));
  const r = await jig(left, ["task", "start", "T-2"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(head(left), "task/T-2");
});

test("start in a worktree is not refused by an occupied checkout, which it leaves as it was", linkScene, async (t) => {
  const dir = nestedProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "new", "T-2"]);
  const r = await jigTask(dir, ["start", "T-2", "--worktree"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(head(dir), "task/T-1");
});

test("start on a branch the project shares is not refused: there is no HEAD to take over", async (t) => {
  const dir = checkoutProject(t);
  const cfg = path.join(dir, ".ai", "config.yaml");
  fs.appendFileSync(cfg, "git.branch_per_task: false\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "one branch");
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);
  fs.appendFileSync(path.join(taskDir(dir, "T-1"), "state"), "branch: main\n");
  putRec(dir, "working/T-1", "command: verify\n");
  const r = await jig(dir, ["task", "start", "T-2"]);
  assert.equal(r.code, 0, r.err);
});

// --- which session has taken which task ----------------------------------------------------------------------------------

const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

test("a command that works a task takes it: the record names the checkout, the command and the start, and keeps the start while live", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const disc = path.join(tmpDir(t), "disc.md");
  fs.writeFileSync(disc, "# Discovery\n");
  const file = "taken/T-1/session-a";

  const r = await asSession(dir, "session-a", ["task", "artifact", "write", "T-1", "discovery", "--from", disc]);
  assert.equal(r.code, 0, said(r));
  const body = recText(dir, file) ?? "";
  assert.ok(body.includes(`checkout: ${paths.fromOs(dir)}\n`), body);
  assert.ok(body.includes(`command: task artifact write T-1 discovery --from ${disc}\n`), body);
  assert.match(/^since: (.*)$/m.exec(body)?.[1] ?? "", UTC);

  // `since` stays while the record is live...
  putRec(dir, file, body.replace(/^since: .*$/m, "since: 2026-01-01T00:00:00Z"));
  await asSession(dir, "session-a", ["context", "resolve", "--task", "T-1"]);
  let now = recText(dir, file) ?? "";
  assert.ok(now.includes("since: 2026-01-01T00:00:00Z"), now);
  assert.ok(now.includes("command: context resolve --task T-1"), now);
  // ...and starts again once it has lapsed.
  ageRec(dir, file);
  await asSession(dir, "session-a", ["task", "set", "T-1", "class", "T1"]);
  now = recText(dir, file) ?? "";
  assert.ok(now.includes("command: task set T-1 class T1"), now);
  assert.ok(!now.includes("since: 2026-01-01T00:00:00Z"), now);
});

test("reading, filing and ordering a task take nothing, nor does the goal of a task nobody started; without a session id nothing is taken", async (t) => {
  const dir = checkoutProject(t);
  await asSession(dir, "session-a", ["task", "new", "T-1"]);
  for (const argv of [["task", "show", "T-1"], ["task", "route", "T-1"], ["task", "findings", "T-1"], ["queue", "set", "T-1", "--priority", "1"]]) {
    await asSession(dir, "session-a", argv);
  }
  assert.equal(fs.existsSync(rec(dir, "taken/T-1/session-a")), false);

  // Writing the goal of a task nobody started is filing it; reading a document is reading.
  const goal = path.join(tmpDir(t), "goal.md");
  fs.writeFileSync(goal, "## Goal\n\nDo it.\n");
  for (const argv of [["task", "artifact", "write", "T-1", "task", "--from", goal], ["task", "artifact", "append", "T-1", "task", "--from", goal], ["task", "artifact", "read", "T-1", "task"]]) {
    const r = await asSession(dir, "session-a", argv);
    assert.equal(r.code, 0, said(r));
  }
  assert.equal(fs.existsSync(rec(dir, "taken/T-1/session-a")), false);

  // No session id: a record that cannot say whose it is is not written, whatever the command works.
  const disc = path.join(tmpDir(t), "disc.md");
  fs.writeFileSync(disc, "# Discovery\n");
  const r = await jig(dir, ["task", "artifact", "write", "T-1", "discovery", "--from", disc]);
  assert.equal(r.code, 0, said(r));
  assert.equal(fs.existsSync(rec(dir, "taken/T-1")), false);
});

test("the goal of a started task is working it", async (t) => {
  const dir = checkoutProject(t);
  await started(dir, "T-1");
  const goal = path.join(tmpDir(t), "goal.md");
  fs.writeFileSync(goal, "## Goal\n\nDo it.\n");
  const r = await asSession(dir, "session-a", ["task", "artifact", "append", "T-1", "task", "--from", goal]);
  assert.equal(r.code, 0, said(r));
  assert.ok((recText(dir, "taken/T-1/session-a") ?? "").includes("command: task artifact append T-1 task"));
});

test("closing and approving a task from a session, checked against the caller's revision, lands and takes nothing", async (t) => {
  // A close (#389): the taken record's write used to raise the revision before the command's own claim of it.
  const dir = checkoutProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  const revision = (): Promise<number> => ok(dir, ["queue", "list", "--json"]).then((o) => (JSON.parse(o) as { revision: number }).revision);
  let r = await asSession(dir, "session-a", ["task", "set", "T-1", "status", "consolidated", "--revision", String(await revision()), "--json"]);
  assert.equal(r.code, 0, said(r));
  assert.ok(r.out.includes('"status":"consolidated"'), r.out);
  assert.equal(fs.existsSync(rec(dir, "taken/T-1/session-a")), false);

  // An approval (#590): the person's decision, not taking the task; Jig UI inherits an agent session's id.
  const gate = checkoutProject(t);
  await ok(gate, ["task", "new", "T-1", "--class", "T3", "--goal", "approve my design"]);
  writeFile(gate, ".ai/workspace/tasks/T-1/design.md", "# Design\n\nThe design.\n");
  const rev = await ok(gate, ["queue", "list", "--json"]).then((o) => (JSON.parse(o) as { revision: number }).revision);
  r = await asSession(gate, "session-a", ["task", "gate", "T-1", "approved", "--revision", String(rev), "--json"]);
  assert.equal(r.code, 0, said(r));
  assert.ok(!r.out.includes("stale-revision"), r.out);
  assert.ok(state(gate, "T-1").includes("gate: approved"), state(gate, "T-1"));
  assert.equal(fs.existsSync(rec(gate, "taken/T-1/session-a")), false);
});

test("a taken record from a worktree lands in the main checkout, naming the worktree as the checkout", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const wt = path.join(path.dirname(dir), "wtrec");
  git(dir, "worktree", "add", "-q", "-b", "side-rec", wt);
  fs.mkdirSync(path.join(wt, ".ai", "workspace"), { recursive: true });
  fs.symlinkSync(path.join(dir, ".ai", "workspace", "tasks"), path.join(wt, ".ai", "workspace", "tasks"));
  const disc = path.join(tmpDir(t), "disc.md");
  fs.writeFileSync(disc, "# Discovery\n");

  const r = await asSession(wt, "session-w", ["task", "artifact", "write", "T-1", "discovery", "--from", disc]);
  assert.equal(r.code, 0, said(r));
  const body = recText(dir, "taken/T-1/session-w") ?? "";
  assert.ok(body.includes(`checkout: ${fs.realpathSync(wt)}\n`), body);
  assert.equal(fs.existsSync(path.join(wt, ".ai", "runtime", "taken")), false);
});

test("a taken record folds tabs and line breaks of the command, and `queue next --json` reports it to another session", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["queue", "set", "T-1", "--priority", "1"]);
  // One argument with a tab and a line break: in the record a line break would start a key of its own, and in the lines
  // `queue next` reads a tab would start a field of its own.
  await asSession(dir, "session-a", ["task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "one\ttwo\nthree"]);
  const body = recText(dir, "taken/T-1/session-a") ?? "";
  assert.ok(body.includes("command: task finding add T-1 --severity P3 --where - --summary one two three\n"), body);
  assert.equal(body.split("\n").filter((l) => l !== "").length, 3, body);
  assert.ok(!body.includes("\t"), body);

  const r = await asSession(dir, "session-b", ["queue", "next", "--json"]);
  assert.equal(r.code, 0, said(r));
  assert.ok(r.out.includes('"taken":[{"ref":"task:T-1",'), r.out);
  assert.ok(r.out.includes('"command":"task finding add T-1 --severity P3 --where - --summary one two three"}'), r.out);
});
