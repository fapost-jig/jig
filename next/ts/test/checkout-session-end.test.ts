// The end of a session through the dispatcher's hidden hook word, as the runtime's hook script runs it: the records the
// session made stop counting, a neighbour's do not, and a session that goes on takes its records back. Moved from
// tests/checkout.t.sh at v0.51.2 (task bash-tests-to-ts-6); session-hooks.test.ts holds the mark and the hook's own run
// without the dispatcher. The behaviour rests on adr-20260924-a-checkout-records-what-is-happening-in-it (amendment of
// 2026-11-16: records are marked `ended:`, never deleted).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { jig, ok } from "./task-helpers.ts";
import { asSession, checkoutProject, putRec, rec, recText } from "./checkout-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { paths } from "../src/core/os/paths.ts";
import { SESSION_END_HOOK } from "../src/core/checkout/end.ts";

/** The hook as the runtime runs it: the JSON on stdin, nothing expected on stdout or stderr. */
async function endHook(dir: string, session: string, from = dir, payloadCwd: string | undefined = dir): Promise<void> {
  const payload = JSON.stringify({ session_id: session, ...(payloadCwd === undefined ? {} : { cwd: payloadCwd }) });
  const r = await jig(from, [SESSION_END_HOOK], { stdin: payload });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out + r.err, "");
}

test("a session's end hides its work records and leaves a neighbour's live", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-2"]);
  // One record named by the session, one named by a task it worked on.
  await asSession(dir, "gone-session", ["status"]);
  await asSession(dir, "gone-session", ["task", "show", "T-2"]);
  assert.ok((recText(dir, "working/T-2") ?? "").includes("session: gone-session"));
  // A neighbour's records, one of them a task's.
  putRec(dir, "working/T-9", "command: verify\nsession: neighbour\n");
  putRec(dir, "working/neighbour", "command: verify\n");

  let r = await asSession(dir, "live-session", ["status"]);
  assert.ok(r.out.includes("working here: task T-2 (jig task show T-2,"), r.out);
  assert.ok(r.out.includes("working here: another session ("), r.out);

  await endHook(dir, "gone-session");
  assert.ok((recText(dir, "working/T-2") ?? "").includes("ended: "));
  assert.ok((recText(dir, "working/gone-session") ?? "").includes("ended: "));
  assert.ok(!(recText(dir, "working/T-9") ?? "").includes("ended:"));
  assert.ok(!(recText(dir, "working/neighbour") ?? "").includes("ended:"));

  r = await asSession(dir, "live-session", ["status"]);
  assert.ok(!r.out.includes("working here: task T-2"), r.out);
  assert.ok(r.out.includes("working here: another session (jig verify,"), r.out);
});

test("a resumed session is live again: its next command rewrites its records without the mark", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-3"]);
  await asSession(dir, "same-session", ["status"]);
  await endHook(dir, "same-session");
  assert.ok((recText(dir, "working/same-session") ?? "").includes("ended: "));
  // The same id comes back: its next command rewrites the record whole.
  await asSession(dir, "same-session", ["status"]);
  assert.ok(!(recText(dir, "working/same-session") ?? "").includes("ended:"));
  const r = await asSession(dir, "another", ["status"]);
  assert.ok(r.out.includes("working here: another session ("), r.out);

  // The task it took comes back on any command, not only one that works the task.
  await asSession(dir, "s1", ["task", "start", "T-3"]);
  await endHook(dir, "s1");
  assert.ok((recText(dir, "taken/T-3/s1") ?? "").includes("ended: "));
  await asSession(dir, "s1", ["status"]);
  assert.ok(!(recText(dir, "taken/T-3/s1") ?? "").includes("ended:"));
});

test("a session's end releases the task it took: `queue next` stops reporting it as taken", async (t) => {
  const dir = checkoutProject(t);
  await ok(dir, ["task", "new", "T-3"]);
  await ok(dir, ["queue", "set", "T-3", "--priority", "2"]);
  const start = await asSession(dir, "gone-session", ["task", "start", "T-3"]);
  assert.equal(start.code, 0, start.err);
  assert.ok(fs.existsSync(rec(dir, "taken/T-3/gone-session")));

  let r = await asSession(dir, "other-session", ["queue", "next"]);
  assert.ok(r.out.includes("taken"), r.out);

  await endHook(dir, "gone-session");
  assert.ok((recText(dir, "taken/T-3/gone-session") ?? "").includes("ended: "));
  r = await asSession(dir, "other-session", ["queue", "next"]);
  assert.ok(!r.out.includes("taken"), r.out);
});

test("the hook is silent without a session or a project, and marks from the checkout the payload names", async (t) => {
  const dir = checkoutProject(t);
  await asSession(dir, "gone-session", ["status"]);
  const before = fs.readdirSync(rec(dir, "working")).sort();
  // No session id in the payload and none in the environment, whatever the working directory.
  await endHook(dir, "", dir);
  const noSession = await jig(dir, [SESSION_END_HOOK], { stdin: "{}" });
  assert.equal(noSession.code, 0);
  assert.equal(noSession.out + noSession.err, "");
  // A payload whose checkout does not exist, run from outside any project.
  const elsewhere = tmpDir(t);
  const r = await jig(elsewhere, [SESSION_END_HOOK], { stdin: '{"session_id":"gone-session","cwd":"/nonexistent/jig"}' });
  assert.equal(r.code, 0);
  assert.equal(r.out + r.err, "");
  assert.equal(recText(dir, "working/gone-session"), "command: status\n");
  assert.deepEqual(fs.readdirSync(rec(dir, "working")).sort(), before);

  // Run from `/`-like elsewhere, the payload's checkout is the one marked.
  // The payload's `cwd` is plain JSON text (hookString reads no backslash), so on Windows it is the internal `C:/...` spelling.
  await endHook(dir, "gone-session", elsewhere, paths.fromOs(dir));
  assert.ok((recText(dir, "working/gone-session") ?? "").includes("ended: "));
});
