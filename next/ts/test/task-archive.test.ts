// `jig task archive` and `jig task unarchive`, in their text forms and under `--json`: what an archive keeps and records, the
// status an unarchive returns, the refusals with their codes, what `task set` may not do to an archive, how the listing hides
// the archive and points at it, and the actions table of an archived task. Moved from tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on adr-20261027-a-task-nobody-finished-is-archived-not-purged (an archive keeps
// the workspace and the reason; only unarchive moves it back) and conventions/json-output.md (one envelope, one claim
// against the revision the caller read).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./park-helpers.ts";
import { agree, codeOf, dataOf, filed, noTmp, revisionOf, taskObject } from "./task-archive-helpers.ts";
import { jigTask, ok, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";

const TODAY = "2026-11-27";

/** A project whose tasks are written straight to their state files (`task_setup_clean` and `fixture_task`). */
function fixtures(t: { after(fn: () => void): void }, ...tasks: Array<[string, string, Record<string, string>?]>): string {
  const dir = taskProject(t);
  for (const [id, status, extra] of tasks) fixtureTask(dir, id, "", status, extra);
  return dir;
}

// --- text form -----------------------------------------------------------------------------------------------------------

test("an archive keeps the workspace and records why, from where and when", async (t) => {
  const dir = fixtures(t, ["old-1", "active", { updated_at: "2026-01-01" }]);
  await ok(dir, ["task", "archive", "old-1"]);
  assert.equal(stateValue(dir, "old-1", "status"), "archived");
  assert.equal(stateValue(dir, "old-1", "archived_reason"), "manual");
  assert.equal(stateValue(dir, "old-1", "archived_from"), "active");
  assert.equal(stateValue(dir, "old-1", "archived_at"), TODAY);
  assert.ok(fs.existsSync(path.join(taskDir(dir, "old-1"), "state")));
});

test("an unarchive returns the status the task had, drops the archive's record and refreshes updated_at", async (t) => {
  const dir = fixtures(t, ...["active", "ready", "abandoned"].map((s): [string, string, Record<string, string>] => [`from-${s}`, s, { updated_at: "2026-01-01" }]));
  for (const from of ["active", "ready", "abandoned"]) {
    const id = `from-${from}`;
    await ok(dir, ["task", "archive", id]);
    assert.equal(stateValue(dir, id, "archived_from"), from);
    await ok(dir, ["task", "unarchive", id]);
    assert.equal(stateValue(dir, id, "status"), from);
    for (const key of ["archived_at", "archived_reason", "archived_from"]) assert.equal(stateValue(dir, id, key), undefined, `${id}: ${key}`);
    assert.equal(stateValue(dir, id, "updated_at"), TODAY);
  }
});

test("the refusals of an archive and an unarchive: a finished task, an archived one, a live one, no id", async (t) => {
  const dir = fixtures(t, ["done-1", "consolidated"], ["old-1", "active"], ["live-1", "active"]);
  const refuse = async (args: string[], message: string): Promise<void> => {
    const r = await jigTask(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(message), `${args.join(" ")}: ${r.err}`);
  };
  await refuse(["archive", "done-1"], "task archive: task done-1 is consolidated");
  await ok(dir, ["task", "archive", "old-1"]);
  await refuse(["archive", "old-1"], "already archived");
  await refuse(["unarchive", "live-1"], "task unarchive: task live-1 is not archived");
  await refuse(["archive"], "usage: jig task archive <id>");
  await refuse(["unarchive"], "usage: jig task unarchive <id>");
});

test("task set cannot write or move an archive, and an archived task cannot be abandoned", async (t) => {
  const dir = fixtures(t, ["live-1", "active"]);
  let r = await jigTask(dir, ["set", "live-1", "status", "archived"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("jig task archive live-1"), r.err);
  assert.equal(stateValue(dir, "live-1", "status"), "active");
  for (const key of ["archived_at", "archived_reason", "archived_from"]) {
    assert.equal((await jigTask(dir, ["set", "live-1", key, "x"])).code, 1, key);
  }
  await ok(dir, ["task", "archive", "live-1"]);
  r = await jigTask(dir, ["set", "live-1", "status", "active"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("jig task unarchive live-1"), r.err);
  assert.equal((await jigTask(dir, ["abandon", "live-1"])).code, 1);
  assert.equal(stateValue(dir, "live-1", "status"), "archived");
});

test("the listing hides the archive and points at it, and `--status archived` shows it with its record", async (t) => {
  const dir = fixtures(t, ["live-1", "active"], ["old-1", "active"], ["gone-1", "abandoned"]);
  await ok(dir, ["task", "archive", "old-1"]);
  let r = await jigTask(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("live-1"), r.out);
  assert.ok(!r.out.includes("old-1"), r.out);
  assert.ok(r.out.includes("(1 finished; jig task list --all)"), r.out);
  assert.ok(r.out.includes("archived: 1 (jig task list --status archived)"), r.out);

  r = await jigTask(dir, ["list", "--status", "archived"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("old-1 class="), r.out);
  assert.ok(r.out.includes("status=archived"), r.out);
  assert.ok(r.out.includes(`archived_at=${TODAY} archived_reason=manual`), r.out);
  assert.ok(!r.out.includes("live-1"), r.out);

  // Only the archive exists: the listing still says so.
  fs.rmSync(taskDir(dir, "live-1"), { recursive: true });
  fs.rmSync(taskDir(dir, "gone-1"), { recursive: true });
  r = await jigTask(dir, ["list"]);
  assert.ok(r.out.includes("no live tasks"), r.out);
  assert.ok(r.out.includes("archived: 1 (jig task list --status archived)"), r.out);
});

test("the JSON listing counts the archive apart from what it hides and carries the archive's record", async (t) => {
  const dir = fixtures(t, ["live-1", "active"], ["gone-1", "abandoned"], ["old-1", "ready"]);
  await ok(dir, ["task", "archive", "old-1"]);
  const list = async (...extra: string[]): Promise<{ out: string; ids: string }> => {
    const r = await jigTask(dir, ["list", "--json", ...extra]);
    assert.equal(r.code, 0, r.err);
    const tasks = (JSON.parse(r.out) as { data: { tasks: Array<{ id: string }> } }).data.tasks;
    return { out: r.out, ids: tasks.map((x) => x.id).join(" ") };
  };
  // hidden is every task left out; archived is the part of it in the archive.
  let l = await list();
  assert.ok(l.out.includes('"hidden":2,"archived":1,'), l.out);
  assert.equal(l.ids, "live-1");
  assert.ok(l.out.includes('"archived_at":null,"archived_reason":null,"archived_from":null'), l.out);
  l = await list("--status", "archived");
  assert.equal(l.ids, "old-1");
  assert.ok(l.out.includes('"status":"archived"'), l.out);
  assert.ok(l.out.includes(`"archived_at":"${TODAY}","archived_reason":"manual","archived_from":"ready"`), l.out);
  l = await list("--all");
  assert.ok(l.out.includes('"hidden":0,"archived":0,'), l.out);
});

test("the actions of an archived task are only unarchive, or its pause request's cancel and unarchive", async (t) => {
  const dir = fixtures(t, ["old-1", "active"], ["old-2", "active"]);
  await ok(dir, ["task", "archive", "old-1"]);
  await agree(t, dir, "old-1", "unarchive");
  await ok(dir, ["queue", "request", "old-2", "pause"]);
  await ok(dir, ["task", "archive", "old-2"]);
  await agree(t, dir, "old-2", "cancel-pause-request unarchive");
});

// --- --json --------------------------------------------------------------------------------------------------------------

test("archive --json and unarchive --json answer with the task, raise the revision by two and write the state the text form writes", async (t) => {
  const dir = await filed(t, "T-1");
  let before = await revisionOf(dir);
  let r = await jigTask(dir, ["archive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.deepEqual(dataOf(r), { task: await taskObject(dir, "T-1") });
  assert.ok(r.out.includes('"status":"archived"'), r.out);
  assert.equal(stateValue(dir, "T-1", "archived_from"), "active");
  assert.equal(stateValue(dir, "T-1", "archived_reason"), "manual");
  assert.equal(stateValue(dir, "T-1", "archived_at"), TODAY);
  noTmp(dir, "T-1");
  assert.equal(await revisionOf(dir), before + 2, "an archive must raise the revision by two");

  before = await revisionOf(dir);
  r = await jigTask(dir, ["unarchive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(dataOf(r), { task: await taskObject(dir, "T-1") });
  assert.ok(r.out.includes('"status":"active"'), r.out);
  assert.ok(r.err.includes("not queued: T-1"), r.err);
  assert.doesNotMatch(state(dir, "T-1"), /archived_/);
  noTmp(dir, "T-1");
  assert.equal(await revisionOf(dir), before + 2, "an unarchive must raise the revision by two");
});

test("archive --json of a queued task says on stderr that it left the queue", async (t) => {
  const dir = await filed(t, "T-1");
  await ok(dir, ["queue", "set", "T-1", "--priority", "1"]);
  const r = await jigTask(dir, ["archive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  dataOf(r);
  assert.ok(r.err.includes("task archive: task:T-1 left the queue"), r.err);
  assert.ok(r.out.includes('"status":"archived"'), r.out);
});

test("unarchive --json returns an abandoned task to abandoned, with no hint that it is not queued", async (t) => {
  const dir = await filed(t, "T-1");
  await ok(dir, ["task", "abandon", "T-1"]);
  let r = await jigTask(dir, ["archive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "archived_from"), "abandoned");
  r = await jigTask(dir, ["unarchive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"status":"abandoned"'), r.out);
  assert.ok(!r.err.includes("not queued"), r.err);
});

test("archive and unarchive --json refusals carry their codes, and the text forms say the same with the command's name in front", async (t) => {
  const dir = await filed(t, "T-1", "T-2");
  fixtureTask(dir, "T-9", "task/T-9", "consolidated");
  const refuse = async (code: string, ...args: string[]): Promise<string> => {
    const r = await jigTask(dir, [...args, "--json"]);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(codeOf(r), code, `${args.join(" ")}: ${r.out}`);
    return r.out;
  };
  assert.ok((await refuse("wrong-status", "archive", "T-9")).includes("task T-9 is consolidated; only an unfinished task is archived"));
  assert.equal(stateValue(dir, "T-9", "status"), "consolidated");
  assert.ok((await refuse("not-archived", "unarchive", "T-1")).includes("task T-1 is not archived"));
  await ok(dir, ["task", "archive", "T-2"]);
  assert.ok((await refuse("already-archived", "archive", "T-2")).includes("task T-2 is already archived"));
  await refuse("not-found", "archive", "NOPE");
  await refuse("not-found", "unarchive", "NOPE");
  await refuse("usage", "archive");
  await refuse("usage", "archive", "T-1", "extra");
  await refuse("usage", "unarchive", "T-2", "--revision", "08");
  await refuse("usage", "unarchive", "T-2", "--revision");
  await refuse("usage", "archive", "bad!id");
  await refuse("usage", "archive", "T-1", "--bogus");

  for (const [args, message] of [
    [["archive", "T-9"], "task archive: task T-9 is consolidated; only an unfinished task is archived"],
    [["unarchive", "T-1"], "task unarchive: task T-1 is not archived"],
    [["archive", "T-2"], "task archive: task T-2 is already archived"],
  ] as const) {
    const r = await jigTask(dir, [...args]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes(message), r.err);
  }
});

test("archive and unarchive against a stale revision write nothing and move nothing", async (t) => {
  const dir = await filed(t, "T-1");
  const now = await revisionOf(dir);
  const old = String(now + 7);
  let before = state(dir, "T-1");
  let r = await jigTask(dir, ["archive", "T-1", "--revision", old, "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "stale-revision", r.out);
  assert.equal(state(dir, "T-1"), before, "a refused archive changed the state");
  noTmp(dir, "T-1");
  r = await jigTask(dir, ["archive", "T-1", "--revision", old]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`the clone changed since revision ${old}`), r.err);
  assert.equal(await revisionOf(dir), now, "a refused archive moved the revision");

  await ok(dir, ["task", "archive", "T-1"]);
  before = state(dir, "T-1");
  const stale = String((await revisionOf(dir)) + 7);
  r = await jigTask(dir, ["unarchive", "T-1", "--revision", stale, "--json"]);
  assert.equal(codeOf(r), "stale-revision", r.out);
  assert.equal(state(dir, "T-1"), before, "a refused unarchive changed the state");
  noTmp(dir, "T-1");
  r = await jigTask(dir, ["unarchive", "T-1", "--revision", stale]);
  assert.equal(r.code, 1);
  assert.equal(stateValue(dir, "T-1", "status"), "archived");
  r = await jigTask(dir, ["unarchive", "T-1", "--revision", String(await revisionOf(dir))]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "status"), "active");
});

test("unarchive takes the absorbed_into record away", async (t) => {
  const dir = await filed(t, "T-1", "T-2");
  fs.appendFileSync(path.join(taskDir(dir, "T-1"), "state"), "absorbed_into: T-2\n");
  await ok(dir, ["task", "archive", "T-1"]);
  const r = await jigTask(dir, ["unarchive", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(state(dir, "T-1"), /absorbed_into/);
});
