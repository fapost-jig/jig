// The two session hooks' runs in the port (core/housekeeping/session-hook.ts, core/checkout/end.ts): the payload's plain
// strings, the `ended:` mark and the records it lands on, and the cadence that decides whether housekeeping is due. Ported
// from tests/checkout.t.sh and tests/housekeeping.t.sh at v0.51.2, whose hook tests ran the bash hooks; the hooks as the
// runtime runs them are tests/session-hooks-ts.t.sh.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { JigCtx, LooseProject } from "../src/core/context.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { checkoutEnd, markEnded, sessionEndHook } from "../src/core/checkout/end.ts";
import { hookString } from "../src/core/hooks.ts";
import { cadenceDays, housekeepingDue, sessionHook } from "../src/core/housekeeping/session-hook.ts";
import { ctxFor, makeProject, tmpDir } from "./helpers.ts";

const KEYS = { local: new Set(["housekeeping.cadence", "checkout.busy_ttl"]), localOnly: new Set<string>() };
const NOW = 1767225600; // 2026-01-01T00:00:00Z

function project(t: Parameters<typeof tmpDir>[0], config = "git.base_branch: main\n"): JigCtx {
  const root = makeProject(tmpDir(t, "jig-session-hooks-"), config);
  return { ...ctxFor(root), clock: fixedClock(NOW), keys: KEYS, lib: undefined };
}

function loose(ctx: JigCtx, cwd = ctx.root): LooseProject {
  return { base: { root: cwd, exec: ctx.exec, clock: ctx.clock, env: ctx.env }, root: ctx.root, keys: ctx.keys, lib: undefined, initialised: true };
}

function write(file: string, body: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

const read = (file: string): string => fs.readFileSync(file, "utf8");

test("the payload's session id and cwd: top-level strings, decoded as JSON decodes them", () => {
  const p = '{"session_id":"abc-1","transcript_path":"/t","cwd":"/work/shop","hook_event_name":"SessionEnd"}';
  assert.equal(hookString(p, "session_id"), "abc-1");
  assert.equal(hookString(p, "cwd"), "/work/shop");
  assert.equal(hookString('{"session_id" : \n "x"}', "session_id"), "x");
  assert.equal(hookString('{"session_id":"a\\"b"}', "session_id"), 'a"b');
  assert.equal(hookString('{"session_id":"a\\\\b"}', "session_id"), "a\\b");
  // A Windows working directory, as the runtime's JSON spells it.
  assert.equal(hookString(JSON.stringify({ cwd: "C:\\Users\\me\\proj" }), "cwd"), "C:\\Users\\me\\proj");
  assert.equal(hookString('{"cwd":"C:\\\\Users\\\\me\\\\proj","x":"y"}', "cwd"), "C:\\Users\\me\\proj");
  assert.equal(hookString('{"cwd":"\\u0041\\/b"}', "cwd"), "A/b");
  // Not a valid string, not closed, or decoding to a control character: nothing.
  assert.equal(hookString('{"cwd":"a\\xb"}', "cwd"), undefined);
  assert.equal(hookString('{"cwd":"a\\"}', "cwd"), undefined);
  assert.equal(hookString('{"cwd":"a\\nb"}', "cwd"), undefined);
  assert.equal(hookString('{"cwd":"a\\u0000b"}', "cwd"), undefined);
  assert.equal(hookString('{"session_id":""}', "session_id"), undefined);
  assert.equal(hookString('{"session_id":7}', "session_id"), undefined);
  assert.equal(hookString("{}", "session_id"), undefined);
});

test("the mark: added once, and never to a record another session took over", (t) => {
  const ctx = project(t);
  const working = path.join(ctx.root, ".ai", "runtime", "working");
  // The window between the check of `session:` and the rewrite: the record now names a live neighbour.
  const taken = write(path.join(working, "T-9"), "command: verify\nsession: neighbour\n");
  assert.equal(markEnded(ctx, taken, "gone-session"), false);
  assert.equal(read(taken), "command: verify\nsession: neighbour\n");
  assert.equal(markEnded(ctx, taken, "neighbour"), true);
  assert.equal(read(taken), "command: verify\nsession: neighbour\nended: 2026-01-01T00:00:00Z\n");
  // Marked already: left as it is.
  assert.equal(markEnded({ clock: fixedClock(NOW + 60) }, taken, "neighbour"), false);
  assert.equal(read(taken), "command: verify\nsession: neighbour\nended: 2026-01-01T00:00:00Z\n");
  // A record named by the id carries no `session:` and passes; a record with no newline at its end keeps its line.
  const own = write(path.join(working, "gone-session"), "command: status");
  assert.equal(markEnded(ctx, own, "gone-session"), true);
  assert.equal(read(own), "command: status\nended: 2026-01-01T00:00:00Z\n");
  assert.equal(markEnded(ctx, path.join(working, "absent"), "x"), false);
  assert.deepEqual(fs.readdirSync(working).sort(), ["T-9", "gone-session"]);
});

test("the end of a session marks its own working and taken records, and nobody else's", (t) => {
  const ctx = project(t);
  const runtime = path.join(ctx.root, ".ai", "runtime");
  const own = write(path.join(runtime, "working", "gone-session"), "command: status\n");
  const task = write(path.join(runtime, "working", "T-2"), "command: task show T-2\nsession: gone-session\n");
  const other = write(path.join(runtime, "working", "T-9"), "command: verify\nsession: neighbour\n");
  const neighbour = write(path.join(runtime, "working", "neighbour"), "command: verify\n");
  const takenOwn = write(path.join(runtime, "taken", "T-3", "gone-session"), "checkout: /x\nsince: s\ncommand: c\n");
  const takenOther = write(path.join(runtime, "taken", "T-3", "neighbour"), "checkout: /x\nsince: s\ncommand: c\n");
  checkoutEnd(ctx, "gone-session");
  for (const f of [own, task, takenOwn]) assert.match(read(f), /\nended: 2026-01-01T00:00:00Z\n$/, f);
  for (const f of [other, neighbour, takenOther]) assert.doesNotMatch(read(f), /ended:/, f);
  // The taken record's mark raised the clone's revision.
  assert.ok(fs.existsSync(path.join(runtime, "revision")), "the revision was not raised");
  // An id that is not one is no session: nothing is read or written for it.
  const before = read(neighbour);
  checkoutEnd(ctx, "../neighbour");
  checkoutEnd(ctx, "");
  assert.equal(read(neighbour), before);
});

test("the hook's run: the checkout from the payload's cwd, nothing without a session or a project", async (t) => {
  const ctx = project(t);
  const own = write(path.join(ctx.root, ".ai", "runtime", "working", "gone-session"), "command: status\n");
  const elsewhere = tmpDir(t, "jig-session-hooks-elsewhere-");
  // The payload names directories in the OS's own spelling, as the runtime does (backslashes on Windows).
  // No session id in the payload, and no adapter that names one: nothing.
  await sessionEndHook(loose(ctx, elsewhere), JSON.stringify({ cwd: ctx.root }));
  assert.equal(read(own), "command: status\n");
  // A directory that does not exist, or one outside any project: nothing.
  await sessionEndHook(loose(ctx), '{"session_id":"gone-session","cwd":"/nonexistent/jig"}');
  assert.equal(read(own), "command: status\n", "a cwd that does not exist");
  await sessionEndHook(loose(ctx), JSON.stringify({ session_id: "gone-session", cwd: elsewhere }));
  assert.equal(read(own), "command: status\n", "a cwd outside any project");
  // Run from elsewhere, the payload's cwd names the checkout.
  await sessionEndHook(loose(ctx, elsewhere), JSON.stringify({ session_id: "gone-session", cwd: ctx.root }));
  assert.equal(read(own), "command: status\nended: 2026-01-01T00:00:00Z\n");
  // Without a cwd, the hook's own directory.
  const again = write(path.join(ctx.root, ".ai", "runtime", "working", "other-session"), "command: status\n");
  await sessionEndHook(loose(ctx), '{"session_id":"other-session"}');
  assert.match(read(again), /ended: /);
});

test("the cadence: whole days, `<n>d` or `<n>`, anything else one day", () => {
  assert.equal(cadenceDays("1d"), 1);
  assert.equal(cadenceDays("3d"), 3);
  assert.equal(cadenceDays("7"), 7);
  assert.equal(cadenceDays("0d"), 0);
  for (const bad of ["", "d", "12h", "1dd", "-1d", "x"]) assert.equal(cadenceDays(bad), 1, bad);
});

test("housekeeping is due when it never ran or its last run is a cadence old", (t) => {
  const ctx = project(t, "git.base_branch: main\nhousekeeping.cadence: 3d\n");
  assert.equal(housekeepingDue(ctx), true);
  const stamp = write(path.join(ctx.root, ".ai", "runtime", "last-housekeeping"), "");
  const at = (days: number): number => fs.statSync(stamp).mtimeMs + days * 86400 * 1000;
  assert.equal(housekeepingDue(ctx, at(0)), false);
  assert.equal(housekeepingDue(ctx, at(2.9)), false);
  assert.equal(housekeepingDue(ctx, at(3)), true);
  fs.writeFileSync(path.join(ctx.root, ".ai", "config.local.yaml"), "housekeeping.cadence: 1d\n");
  assert.equal(housekeepingDue(ctx, at(1)), true);
  assert.equal(housekeepingDue(ctx, at(0.5)), false);
});

test("the session start's run writes nothing and starts no git when housekeeping is not due", async (t) => {
  const ctx = project(t);
  write(path.join(ctx.root, ".ai", "runtime", "last-housekeeping"), "");
  const before = fs.readdirSync(path.join(ctx.root, ".ai", "runtime"), { recursive: true }).sort();
  // The idle path reads files only (ADR-0038): any program it started would fail the test.
  const calls: string[] = [];
  const noExec: ExecFn = (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    return Promise.reject(new Error("no program on the idle path"));
  };
  const base = { root: ctx.root, exec: noExec, clock: ctx.clock, env: ctx.env };
  await sessionHook(base, KEYS, undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, ".ai", "runtime"), { recursive: true }).sort(), before);
  // Not a project of Jig's: nothing either.
  await sessionHook({ ...base, root: tmpDir(t, "jig-session-hooks-plain-") }, KEYS, undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, ".ai", "runtime"), { recursive: true }).sort(), before);
});
