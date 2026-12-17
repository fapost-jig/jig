// Moves the "a task another session has taken" scenarios of the v0.51.2 tests/queue.t.sh (test_queue_next_skips_a_task_another_
// session_has_taken to test_queue_next_does_not_advise_a_parked_task): a session takes a task by a command that works on it
// (`jig task artifact write`, as the bash tests did; `jig context resolve`), `jig queue next` and `jig queue list` do not offer it to anyone else, and
// a parked task (status ready) is not advised. The taking runs the real commands on a real repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jig, git, writeFile } from "./task-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { portPath } from "./helpers.ts";
import { project } from "./queue-cmd-helpers.ts";
import { fok, has, lacks, nextJson, nextText, qtask, realProject, rev, rj, rnext, rnextJson, rq } from "./queue-next-helpers.ts";

/** `_qt_take`: the session works the task by writing its discovery (`jig task artifact write`). */
async function take(dir: string, id: string, session: string): Promise<void> {
  writeFile(dir, ".disc.md", "# Discovery\n");
  const r = await jig(dir, ["task", "artifact", "write", id, "discovery", "--from", path.join(dir, ".disc.md")], { env: { CLAUDE_CODE_SESSION_ID: session } });
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(record(dir, id, session)), `${session} did not take ${id}: ${r.err}`);
}

const record = (dir: string, id: string, session: string): string => path.join(dir, ".ai/runtime/taken", id, session);
const age = (file: string, iso: string): void => fs.utimesSync(file, new Date(iso), new Date(iso));

test("a task artifact write takes the task; a read, the close and the goal of a task nobody started do not", async (t) => {
  const dir = realProject(t, "a");
  qtask(dir, "a", "started", "active", { branch: "task/a" });
  writeFile(dir, ".disc.md", "# Discovery\n");
  await rj(dir, ["task", "artifact", "write", "a", "discovery", "--from", path.join(dir, ".disc.md")], { CLAUDE_CODE_SESSION_ID: "other-session" });
  assert.ok(fs.existsSync(record(dir, "a", "other-session")));
  has(fs.readFileSync(record(dir, "a", "other-session"), "utf8"), "command: task artifact write a discovery --from ");
  // Reading a document takes nothing.
  await rj(dir, ["task", "artifact", "read", "a", "discovery"], { CLAUDE_CODE_SESSION_ID: "reader" });
  assert.equal(fs.existsSync(record(dir, "a", "reader")), false);
  // Setting a field works the task; the close does not take it.
  await rj(dir, ["task", "set", "a", "class", "T1"], { CLAUDE_CODE_SESSION_ID: "setter" });
  assert.ok(fs.existsSync(record(dir, "a", "setter")));
  await jig(dir, ["task", "set", "a", "status", "consolidated"], { env: { CLAUDE_CODE_SESSION_ID: "closer" } });
  assert.equal(fs.existsSync(record(dir, "a", "closer")), false);
  // The goal of a task nobody started is filing it; the goal of a started task is working it.
  qtask(dir, "b", "new", "active");
  writeFile(dir, ".goal.md", "# b\n\nThe goal.\n");
  await rj(dir, ["task", "artifact", "write", "b", "task", "--from", path.join(dir, ".goal.md")], { CLAUDE_CODE_SESSION_ID: "filer" });
  assert.equal(fs.existsSync(record(dir, "b", "filer")), false);
  await rj(dir, ["task", "artifact", "write", "a", "task", "--from", path.join(dir, ".goal.md")], { CLAUDE_CODE_SESSION_ID: "worker" });
  assert.ok(fs.existsSync(record(dir, "a", "worker")));
});

test("next skips a task another session has taken, names it and its command, and the listing says the same", async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "set", "b", "--priority", "2");
  await take(dir, "a", "other-session");
  assert.ok(fs.existsSync(record(dir, "a", "other-session")));
  const me = { CLAUDE_CODE_SESSION_ID: "this-session" };
  const text = await rnext(dir, me);
  const here = portPath(dir);
  const since = /^since: (.*)$/m.exec(fs.readFileSync(record(dir, "a", "other-session"), "utf8"))?.[1] ?? "";
  has(text, "next: task:b — 2 of 2 on the top level, priority 2, not started");
  has(text, `  task:a is taken by another session in ${here}, since ${since}, last active `);
  lacks(text, "other-session");
  const json = await rnextJson(dir, me);
  has(json, '"next":{"ref":"task:b",');
  has(json, `"taken":[{"ref":"task:a","checkout":${JSON.stringify(here)},"since":"${since}","idle_seconds":`);
  has(json, '"command":"task artifact write a discovery --from ');
  lacks(json, "other-session");
  // The listing says the same of the task.
  const list = (await rj(dir, ["queue", "list"], me)).out;
  has(list, `task:a  P1\n    taken by another session in ${here}, since ${since}`);
  lacks(list, "task:b  P2\n    taken");
});

test("next says none when every task left is taken by another session", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  await take(dir, "a", "other-session");
  // A caller the runtime does not name holds nothing, so the record is another's.
  const text = await rnext(dir);
  has(text, "next: none — every queued task left is taken by another session");
  has(text, "  task:a is taken by another session in ");
  has(await rnextJson(dir), '"next":null,"reason":"taken","waiting":[],"taken":[{"ref":"task:a",');
});

test("next offers the caller's own task; the newest live record holds the task", async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "set", "b", "--priority", "2");
  await take(dir, "a", "this-session");
  const me = { CLAUDE_CODE_SESSION_ID: "this-session" };
  let text = await rnext(dir, me);
  has(text, "next: task:a — 1 of 2 on the top level, priority 1, not started");
  lacks(text, "is taken");
  has(await rnextJson(dir, me), '"taken":[]');
  // The newest live record holds the task: another session worked it since...
  await take(dir, "a", "other-session");
  age(record(dir, "a", "this-session"), "2026-01-01T00:00:00Z");
  text = await rnext(dir, me);
  has(text, "next: task:b — ");
  has(text, "  task:a is taken by another session");
  // ...and working it again takes it back.
  await take(dir, "a", "this-session");
  age(record(dir, "a", "other-session"), "2026-01-01T00:00:00Z");
  has(await rnext(dir, me), "next: task:a — ");
});

test("next offers a task whose record has lapsed", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  await take(dir, "a", "other-session");
  // Older than checkout.busy_ttl (12 hours by default).
  age(record(dir, "a", "other-session"), "2020-01-01T00:00:00Z");
  const me = { CLAUDE_CODE_SESSION_ID: "this-session" };
  const text = await rnext(dir, me);
  has(text, "next: task:a — 1 of 1 on the top level, priority 1, not started");
  lacks(text, "is taken");
  lacks((await rj(dir, ["queue", "list"], me)).out, "taken by");
});

test("next from a worktree sees a task taken in the main checkout", { ...noSymlinks }, async (t) => {
  const dir = realProject(t, "a", "b");
  await rq(dir, "set", "a", "--priority", "1");
  await rq(dir, "set", "b", "--priority", "2");
  await take(dir, "a", "other-session");
  const wt = `${dir}.wttaken`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", "-b", "side-taken", wt);
  fs.mkdirSync(path.join(wt, ".ai/workspace"), { recursive: true });
  fs.symlinkSync(path.join(dir, ".ai/workspace/tasks"), path.join(wt, ".ai/workspace/tasks"), "dir");
  const r = await jig(wt, ["queue", "next"], { env: { CLAUDE_CODE_SESSION_ID: "this-session" } });
  assert.equal(r.code, 0, r.err);
  has(r.out, "next: task:b — ");
  has(r.out, `  task:a is taken by another session in ${portPath(dir)}, since `);
});

test("next --json: the shape of a taken item, and null for a key the record does not hold", async (t) => {
  const dir = project(t, []);
  qtask(dir, "a", "new");
  qtask(dir, "b", "new");
  await fok(dir, ["set", "a", "--priority", "1"]);
  await fok(dir, ["set", "b", "--priority", "2"]);
  writeFile(dir, ".ai/runtime/taken/a/s1", "checkout: /x/shop\nsince: 2026-10-30T15:09:12Z\ncommand: task set a class T1\n");
  // A record without its keys: each one the record does not hold reads null.
  writeFile(dir, ".ai/runtime/taken/b/s2", "other: 1\n");
  const json = (await nextJson(dir)).replace(/"idle_seconds":[0-9]*/g, '"idle_seconds":N');
  has(
    json,
    '"next":null,"reason":"taken","waiting":[],"taken":[{"ref":"task:a","checkout":"/x/shop","since":"2026-10-30T15:09:12Z","idle_seconds":N,"command":"task set a class T1"},{"ref":"task:b","checkout":null,"since":null,"idle_seconds":N,"command":null}],"in_progress":[],"blocked":[],"not_queued":0,"resume":[],"slots":{"limit":2,"building":0,"free":2},"runner":"subagent","hotfix":[]}}',
  );
  has(await nextText(dir), "  task:b is taken by another session, last active ");
});

test("next sees a new taken record as a new revision", async (t) => {
  const dir = realProject(t, "a");
  await rq(dir, "set", "a", "--priority", "1");
  const before = rev(dir);
  // `context resolve` writes no task state: only the taken record changes.
  await jig(dir, ["context", "resolve", "--task", "a"], { env: { CLAUDE_CODE_SESSION_ID: "other-session" } });
  assert.ok(fs.existsSync(record(dir, "a", "other-session")));
  assert.ok(rev(dir) > before, `the revision did not rise from ${before} to ${rev(dir)}`);
});

test("next does not advise a parked task: it is ready, not active, and not counted as unqueued", async (t) => {
  const dir = project(t, []);
  // The staging flow's five tasks (on, behind, promoted, never, fresh), parked at the staging branch.
  for (const id of ["on", "behind", "promoted", "never", "fresh"]) qtask(dir, id, "started", "ready", { class: "T2" });
  await fok(dir, ["set", "on", "--priority", "1"]);
  const json = await nextJson(dir);
  has(json, '"next":null,"reason":"empty"');
  has(json, '"not_queued":0');
});
