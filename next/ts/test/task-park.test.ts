// Taking a parked task back and shipping its fix (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-
// status): `task resume` of a task parked at the staging branch, what the actions table, autopilot and `task current` say of
// it, and `park_resumed_at`, which only a resume writes and only a ship removes. Moved from tests/task.t.sh and, for the
// rows that only the 0.51.2 replay held, from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Park } from "./park-helpers.ts";
import { stateValue } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";

const RESUMED = "park_resumed_at: 2026-11-12T10:00:00Z\n";
const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];

const stateOf = (s: Ship): string => fs.readFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), "utf8");

/** The `parked` value of T-1 in a listing, as JSON text. */
async function parkedOf(s: Ship): Promise<string> {
  const r = await s.run("task", "list", "--json");
  const row = (JSON.parse(r.out) as { data: { tasks: Array<{ id: string; parked: unknown }> } }).data.tasks.find((x) => x.id === "T-1");
  return JSON.stringify(row?.parked);
}

test("resume of a parked task says which parking it took the task back from as JSON, and a task paused while parked is parked again after the pause", async (t) => {
  const p = new Park(t);
  let r = await p.jig("task", "resume", "on", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"resume":{"paused_days":0,"stash":null,"uncommitted":null,"overlap":null,"parked":"signal","checkout":{"branch":"main","task_branch":"task/on","path":null,"ready":false}}'), r.out);
  assert.ok(r.out.includes('"status":"active"'), r.out);
  assert.ok(r.out.includes('"parked":null'), r.out);

  assert.equal((await p.jig("task", "pause", "promoted")).code, 0);
  r = await p.jig("task", "resume", "promoted");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.all.includes("resumed promoted (paused"), r.all);
  assert.ok(r.all.includes("still parked (signal): jig task resume promoted again to fix it"), r.all);
  assert.match(p.state("promoted"), /status: ready/);
  r = await p.jig("task", "resume", "promoted", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"parked":"signal","checkout":{'), r.out);
  assert.match(p.state("promoted"), /status: active/);
});

test("the actions table offers resume to a parked task and withholds it from one neither paused nor parked with the command's own words", async (t) => {
  const p = new Park(t);
  const l = await p.list();
  const resume = (id: string): unknown => l.data?.tasks.find((x) => x.id === id)?.actions.find((a) => a.id === "resume");
  assert.deepEqual(resume("on"), { id: "resume", command: "jig task resume on", offered: true, reason: null });
  assert.deepEqual(resume("behind"), { id: "resume", command: "jig task resume behind", offered: false, reason: "task resume: not paused or parked: behind" });
});

test("autopilot stops at the staging branch: no run starts on a parked task and no stage is entered until a person resumes it", async (t) => {
  const p = new Park(t);
  let r = await p.jig("task", "autopilot", "on", "start");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task autopilot start: on is parked (signal): it waits at the staging branch; a person resumes it for a fix with jig task resume on"), r.all);
  assert.ok(!/^autopilot:/m.test(p.state("on")), "a refused start wrote a run");
  p.appendState("promoted", "autopilot: on\n");
  r = await p.jig("task", "autopilot", "promoted", "stage", "implement");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task autopilot stage: promoted is parked (signal)"), r.all);
  assert.equal((await p.jig("task", "resume", "on")).code, 0);
  r = await p.jig("task", "autopilot", "on", "start");
  assert.equal(r.code, 0, r.all);
});

test("a task a person took back for a fix stays out of parking when it is ready again, through the fix's own verify, for a listing and for an autopilot run", async (t) => {
  const p = new Park(t);
  assert.equal((await p.jig("task", "resume", "on")).code, 0);
  assert.match(p.state("on"), /park_resumed_at: 20/);
  p.rewriteState("on", (s) => s.replace(/^status: active$/m, "status: ready"));
  const all = await p.parkedAll();
  assert.equal(all.get("on"), "null");
  assert.equal(all.get("promoted"), '{"reason":"signal","hint":null,"review":null}');
  p.git("checkout", "-q", "task/on");
  let r = await p.jig("task", "current");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trimEnd(), "on");
  r = await p.jig("task", "autopilot", "on", "start");
  assert.equal(r.code, 0, r.all);
  r = await p.jig("task", "autopilot", "on", "stage", "verify");
  assert.equal(r.code, 0, r.all);
});

test("only `jig task resume` writes park_resumed_at: task set refuses the key", async (t) => {
  const p = new Park(t);
  const r = await p.jig("task", "set", "on", "park_resumed_at", "2026-11-12T10:00:00Z");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task set: key is not writable: park_resumed_at"), r.all);
});

test("a task parked at staging is no current task until it is resumed, and a second resume says it is not paused or parked", async (t) => {
  const p = new Park(t);
  p.git("checkout", "-q", "task/on");
  let r = await p.jig("task", "current");
  assert.equal(r.code, 1, r.all);
  r = await p.jig("task", "resume", "on");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.all.includes("resumed on from parked (signal): fix it, jig verify, then jig task ship on"), r.all);
  assert.match(p.state("on"), /status: active/);
  r = await p.jig("task", "current");
  assert.equal(r.code, 0, r.all);
  assert.equal(r.out.trimEnd(), "on");
  // Resumed, it is neither paused nor parked any more.
  r = await p.jig("task", "resume", "on");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task resume: not paused or parked: on"), r.all);
});

test("a parked task being fixed in this checkout still holds it: a start is refused until the fix is shipped", async (t) => {
  const p = new Park(t);
  p.git("checkout", "-q", "task/on");
  fs.mkdirSync(p.file(".ai/runtime/working"), { recursive: true });
  fs.writeFileSync(p.file(".ai/runtime/working/on"), "command: task ship on\n");
  assert.equal((await p.jig("task", "new", "next")).code, 0);
  assert.equal((await p.jig("task", "resume", "on")).code, 0);
  let r = await p.jig("task", "start", "next");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("this checkout is in use: task on"), r.all);
  // Verified again, and not shipped yet: still the fix being worked on here.
  p.rewriteState("on", (s) => s.replace(/^status: active$/m, "status: ready"));
  r = await p.jig("task", "start", "next");
  assert.equal(r.code, 1, r.all);
  // Shipped (the ship drops the record): parked again, and the checkout is free.
  p.rewriteState("on", (s) => s.replace(/^park_resumed_at:.*\n/m, ""));
  r = await p.jig("task", "start", "next");
  assert.equal(r.code, 0, r.all);
  assert.equal(p.git("symbolic-ref", "--short", "HEAD").trim(), "task/next");
});

test("the ship that sends the fix into the staging branch drops park_resumed_at, and the task is parked again for review, its new pull request open", async (t) => {
  const s = await shipSetup(t, "pr");
  fs.appendFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), RESUMED);
  assert.equal(await parkedOf(s), "null");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!/^park_resumed_at:/m.test(stateOf(s)), "the ship kept park_resumed_at");
  // The ship recorded its pull request with no review read: parked for review, and not a landing until the forge says approved.
  assert.equal(await parkedOf(s), '{"reason":"review","hint":null,"review":null}');
});

/** `_ship_resumed_hands_over <level>`: below `push` the ship hands the commit or the push to the person. */
async function handsOver(t: { after(fn: () => void): void }, level: "none" | "commit"): Promise<void> {
  const s = await shipSetup(t, level);
  fs.appendFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), `pr_url: https://github.com/example/example/pull/7\n${RESUMED}`);
  assert.equal(await parkedOf(s), "null");
  const r = await s.run(...SHIP);
  if (level === "none") assert.equal(r.code, 3, r.all);
  else {
    assert.equal(r.code, 0, r.all);
    assert.ok(r.all.includes("stopped at commit: push is the human's"), r.all);
  }
  assert.ok(!/^park_resumed_at:/m.test(stateOf(s)), `a ship at ${level} kept park_resumed_at`);
  assert.equal(await parkedOf(s), '{"reason":"review","hint":null,"review":null}');
}

test("a ship at none hands the push to the person: the record goes all the same, and the task, its pull request into staging still open, is parked again", (t) => handsOver(t, "none"));

test("a ship at commit hands the push to the person: the record goes all the same, and the task, its pull request into staging still open, is parked again", (t) => handsOver(t, "commit"));

test("a ship at none stopped by a blocking finding keeps park_resumed_at, and the task stays unparked", async (t) => {
  const s = await shipSetup(t, "none");
  fs.appendFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), `pr_url: https://github.com/example/example/pull/7\n${RESUMED}`);
  const f = await s.run("task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "still broken");
  assert.equal(f.code, 0, f.all);
  const r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.equal(stateValue(s.dir, "T-1", "park_resumed_at"), "2026-11-12T10:00:00Z");
  assert.equal(await parkedOf(s), "null");
});

test("a draft ship keeps park_resumed_at: the fix is not sent for review yet", async (t) => {
  const s = await shipSetup(t, "pr");
  fs.appendFileSync(path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state"), RESUMED);
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.equal(stateValue(s.dir, "T-1", "park_resumed_at"), "2026-11-12T10:00:00Z");
});
