// `jig queue list` and `jig queue next`, as text and as data, and what the command line refuses (cli/queue.ts,
// core/queue/{list,next}.ts). The command runs in-process on a project of files; the process runner is a fake
// (context-helpers.ts, `fakeGit`), so no test here runs git.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { fakeGit, knowledgeProject, task, write } from "./context-helpers.ts";
import type { FakeGitOpts, Result } from "./context-helpers.ts";
import { packageRoot } from "./helpers.ts";

const NOW = 1795788180; // 2026-11-27T14:03:00Z
const HEAD = "# jig queue 1 — x\n";

function jigQueue(cwd: string, args: readonly string[], env: Record<string, string> = {}, git?: FakeGitOpts): Promise<Result> {
  let out = "";
  let err = "";
  const exec: ExecFn = fakeGit(cwd, git).exec;
  return run({
    argv: ["queue", ...args],
    env: { HOME: cwd, JIG_NOW: String(NOW), ...env },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec,
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  }).then((code) => ({ code, out, err }));
}

function project(t: { after(fn: () => void): void }, queue: string | undefined): string {
  const dir = knowledgeProject(t);
  if (queue !== undefined) write(dir, ".ai/runtime/queue", queue);
  return dir;
}

const item = (ref: string, level: string, pos: number, pri: string): string => `item\t${ref}\t${level}\t${pos}\t${pri}\n`;
const dep = (sub: string, on: string, reason: string): string => `dep\t${sub}\t${on}\t${reason}\n`;

/** The data of a `--json` answer, after its envelope is checked. */
function data(r: Result): unknown {
  assert.equal(r.code, 0, r.err);
  const env = JSON.parse(r.out) as { schema: number; revision: number; generated_at: string; data: unknown };
  assert.equal(env.schema, 1);
  assert.equal(env.generated_at, "2026-11-27T14:03:00Z");
  return env.data;
}

test("list: no queue, or an empty one, is `queue: empty`; the bare command is the list", async (t) => {
  const none = project(t, undefined);
  assert.deepEqual(await jigQueue(none, []), { code: 0, out: "queue: empty\n", err: "" });
  assert.deepEqual(await jigQueue(none, ["list"]), { code: 0, out: "queue: empty\n", err: "" });
  assert.deepEqual(data(await jigQueue(none, ["list", "--json"])), { items: [] });
  const empty = project(t, HEAD);
  assert.equal((await jigQueue(empty, ["list"])).out, "queue: empty\n");
  assert.deepEqual(data(await jigQueue(empty, ["--json"])), { items: [] });
});

test("list shows the top level in order, each epic's tasks indented under it, priority and what waits", async (t) => {
  const dir = project(
    t,
    HEAD +
      item("task:b", "-", 200, "-") +
      item("task:a", "-", 100, "1") +
      item("epic:s", "-", 300, "-") +
      item("task:c", "epic:s", 100, "0") +
      item("task:orphan", "epic:gone", 100, "2") +
      dep("task:a", "task:b", "needs b") +
      dep("task:c", "task:a", "after a"),
  );
  assert.equal(
    (await jigQueue(dir, ["list"])).out,
    [
      "task:a  P1",
      "    waits for task:b: needs b",
      "task:b  -",
      "epic:s  -",
      "  task:c  P0",
      "      waits for task:a: after a",
      "epic:gone  (not queued)",
      "  task:orphan  P2",
      "",
    ].join("\n"),
  );
});

test("list --json is every item in the writer's order, as the object a write answers with", async (t) => {
  const dir = project(
    t,
    HEAD + item("task:b", "-", 200, "-") + item("epic:s", "-", 100, "-") + item("task:a", "epic:s", 100, "3") + dep("task:b", "task:a", 'a "q"\\') + "future\tkept\n",
  );
  assert.deepEqual(data(await jigQueue(dir, ["list", "--json"])), {
    items: [
      { ref: "epic:s", kind: "epic", id: "s", level: null, position: 100, priority: null, depends_on: [] },
      { ref: "task:b", kind: "task", id: "b", level: null, position: 200, priority: null, depends_on: [{ on: "task:a", reason: 'a "q"\\' }] },
      { ref: "task:a", kind: "task", id: "a", level: "epic:s", position: 100, priority: 3, depends_on: [] },
    ],
  });
});

test("list names a task another session holds, and since when", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1") + item("task:b", "-", 200, "1"));
  task(dir, "a", { status: "active" });
  task(dir, "b", { status: "ready" });
  for (const id of ["a", "b"]) {
    write(dir, `.ai/runtime/taken/${id}/other`, "checkout: /x/y\nsince: 2026-11-27T10:00:00Z\ncommand: context a\n");
    const old = new Date(Date.now() - 125_000);
    fs.utimesSync(path.join(dir, `.ai/runtime/taken/${id}/other`), old, old);
  }
  assert.equal(
    (await jigQueue(dir, ["list"])).out,
    "task:a  P1\n    taken by another session in /x/y, since 2026-11-27T10:00:00Z, last active 2m ago\ntask:b  P1\n",
  );
});

test("list and next refuse a queue of another format version, and say where it is", async (t) => {
  const dir = project(t, "# jig queue 2 — x\n" + item("task:a", "-", 100, "-"));
  // As the port names it: its own path form, forward slashes on Windows too.
  const file = `${dir.replaceAll("\\", "/")}/.ai/runtime/queue`;
  for (const sub of ["list", "next"]) {
    const r = await jigQueue(dir, [sub]);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.equal(r.err, `jig: error: queue: ${file} is in another format than this jig reads (1); upgrade jig\n`);
  }
  const j = await jigQueue(dir, ["next", "--json"]);
  assert.equal(j.code, 1);
  assert.equal(j.err, `jig: error: queue: ${file} is in another format than this jig reads (1); upgrade jig\n`);
  const env = JSON.parse(j.out) as { error: { code: string; message: string } };
  assert.deepEqual(env.error, { code: "failed", message: `queue: ${file} is in another format than this jig reads (1); upgrade jig` });
});

// --- next ---------------------------------------------------------------------------------------------------------------------

async function next(dir: string, git?: FakeGitOpts): Promise<string> {
  const r = await jigQueue(dir, ["next"], {}, git);
  assert.equal(r.code, 0, r.err);
  return r.out;
}

async function nextJson(dir: string, git?: FakeGitOpts): Promise<Record<string, unknown>> {
  return data(await jigQueue(dir, ["next", "--json"], {}, git)) as Record<string, unknown>;
}

test("next advises the most urgent priority, then the top-level position; `-` goes last", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "-") + item("task:b", "-", 200, "2") + item("task:c", "-", 300, "2") + item("task:d", "-", 400, "1"));
  for (const id of ["a", "b", "c", "d"]) task(dir, id, { status: "active" });
  assert.equal(await next(dir), "next: task:d — 4 of 4 on the top level, priority 1, not started\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n");
  write(dir, ".ai/workspace/tasks/d/state", "status: consolidated\n");
  assert.equal((await next(dir)).split("\n")[0], "next: task:b — 2 of 4 on the top level, priority 2, not started");
  assert.deepEqual(await nextJson(dir), {
    next: { ref: "task:b", kind: "task", id: "b", level: null, position: 200, priority: 2, started: false },
    reason: null,
    waiting: [],
    taken: [],
    in_progress: [],
    blocked: [],
    not_queued: 0,
    resume: [],
    slots: { limit: 2, building: 0, free: 2 },
    runner: "subagent",
    hotfix: [],
  });
});

test("next on an empty or missing queue says none, and counts the active tasks the queue does not know", async (t) => {
  const dir = project(t, undefined);
  assert.equal(await next(dir), "next: none — the queue holds no task to take\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n");
  task(dir, "x", { status: "active" });
  task(dir, "y", { status: "active", paused: "true" });
  task(dir, "z", { status: "ready" });
  assert.equal(
    await next(dir),
    "next: none — the queue holds no task to take\nnot queued: 1 task — jig queue set <id> --priority <p>\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n",
  );
  task(dir, "w", { status: "active" });
  assert.match(await next(dir), /not queued: 2 tasks — /);
  assert.equal((await nextJson(dir))["not_queued"], 2);
});

test("next leaves a started task, a paused one and one with a pause request out of the advice, and says why when nothing is left", async (t) => {
  const dir = project(
    t,
    HEAD + item("task:run", "-", 100, "1") + item("task:hold", "-", 200, "-") + item("task:ask", "-", 300, "-") + "request\ttask:ask\tpause\t2026-11-27T13:00:00Z\twhy\n",
  );
  task(dir, "run", { status: "active", branch: "task/run", base_commit: "abc" });
  task(dir, "hold", { status: "active", paused: "true" });
  task(dir, "ask", { status: "active" });
  assert.equal(await next(dir), "next: none — every queued task left is in progress\nin progress: task:run (P1)\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n");
  write(dir, ".ai/workspace/tasks/run/state", "status: consolidated\n");
  assert.equal(await next(dir), "next: none — every queued task is paused\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n");
  assert.equal((await nextJson(dir))["reason"], "paused");
});

test("next waits for a dependency that is not finished, names what to do, and is advised again once it is", async (t) => {
  const dir = project(
    t,
    HEAD +
      item("task:a", "-", 100, "1") +
      dep("task:a", "task:fresh", "r1") +
      dep("task:a", "task:gone", "r2") +
      dep("task:a", "task:open", "r3") +
      dep("task:a", "epic:nowhere", "r4") +
      dep("task:a", "task:done", "r5"),
  );
  task(dir, "a", { status: "active" });
  task(dir, "fresh", { status: "active" });
  task(dir, "open", { status: "active", branch: "b", base_commit: "c" });
  task(dir, "done", { status: "consolidated" });
  write(dir, ".ai/runtime/housekeeping.log", "--- run 2026-11-27T10:00:00Z forge=github\ntask=open remote=open pr=1\n");
  const text = await next(dir);
  assert.equal(
    text,
    [
      "next: none — every queued task waits for a dependency",
      "  task:a waits for task:fresh: not started — jig task start fresh",
      "  task:a waits for task:gone: broken — jig queue undepend task:a --on task:gone",
      "  task:a waits for task:open: open",
      "  task:a waits for epic:nowhere: unknown",
      "not queued: 2 tasks — jig queue set <id> --priority <p>",
      "runner: subagent (autopilot.runner)",
      "slots: 2 of 2 free (0 building)",
      "",
    ].join("\n"),
  );
  const j = await nextJson(dir);
  assert.deepEqual(
    (j["waiting"] as Array<Record<string, string>>).map((w) => [w["on"], w["state"]]),
    [["task:fresh", "unknown"], ["task:gone", "broken"], ["task:open", "open"], ["epic:nowhere", "unknown"]],
  );
  assert.equal(j["reason"], "waiting");
});

test("next reads an epic dependency by its roadmap, and a spec it does not have by the branch alone", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1") + dep("task:a", "epic:open", "r1") + dep("task:a", "epic:done", "r2") + dep("task:a", "epic:merged", "r3") + dep("task:a", "epic:unmerged", "r4"));
  task(dir, "a", { status: "active" });
  write(dir, ".ai/specs/open/roadmap.md", "Epic: epic/open\n");
  write(dir, ".ai/specs/done/roadmap.md", "Epic: epic/done — finished\n");
  const git = { refs: ["refs/heads/main", "refs/heads/epic/merged", "refs/heads/epic/unmerged"], answers: { "merge-base --is-ancestor refs/heads/epic/merged refs/heads/main": "" } };
  const j = await nextJson(dir, git);
  assert.deepEqual(
    (j["waiting"] as Array<Record<string, string>>).map((w) => [w["on"], w["state"]]),
    [["epic:open", "open"], ["epic:unmerged", "broken"]],
  );
  // an epic's own dependencies are inherited by its tasks
  const dir2 = project(t, HEAD + item("epic:s", "-", 100, "-") + dep("epic:s", "task:z", "first") + item("task:a", "epic:s", 100, "1"));
  task(dir2, "a", { status: "active" });
  task(dir2, "z", { status: "active", branch: "b", base_commit: "c" });
  assert.match(await next(dir2), /^next: none — every queued task waits for a dependency\n {2}epic:s waits for task:z: unknown — jig housekeeping\n/);
});

test("next blocks what a watcher cannot start: a stopped run, a stub, a release, a run that ended not merged", async (t) => {
  const dir = project(
    t,
    HEAD + item("task:stop", "-", 100, "1") + item("task:stub", "-", 200, "1") + item("task:rel", "-", 300, "1") + item("release-notes-x".replace(/^/, "task:"), "-", 400, "1") + item("task:nm", "-", 500, "1"),
  );
  task(dir, "stop", { status: "active", autopilot: "stopped" });
  task(dir, "stub", { status: "active" });
  write(dir, ".ai/workspace/tasks/stub/task.md", "# stub\n\n## Goal\n\n<!-- say what -->\n\n## Notes\n");
  task(dir, "rel", { status: "active", notes_through: "abc" });
  task(dir, "release-notes-x", { status: "active" });
  task(dir, "nm", { status: "active", autopilot: "done", branch: "b", base_commit: "c" });
  write(dir, ".ai/workspace/tasks/nm/autopilot", "2026-11-27T10:00:00Z\tstart\tgo\n2026-11-27T11:00:00Z\tend\tnot merged: waits\n");
  assert.equal(
    await next(dir),
    [
      "next: none — blocked by a stop of stop",
      "  task:stop is stopped: its autopilot run waits for a person — jig status",
      "  task:stub has no goal yet: task.md holds only the stub — jig task artifact write stub task --from <file>",
      "  task:rel raises the version: a release stays a person's — start it by hand",
      "  task:release-notes-x raises the version: a release stays a person's — start it by hand",
      "  task:nm ended not merged: its change waits for a person — jig status",
      "runner: subagent (autopilot.runner)",
      "slots: 2 of 2 free (0 building)",
      "",
    ].join("\n"),
  );
  assert.deepEqual((await nextJson(dir))["blocked"], [
    { ref: "task:stop", id: "stop", kind: "stopped" },
    { ref: "task:stub", id: "stub", kind: "stub" },
    { ref: "task:rel", id: "rel", kind: "version" },
    { ref: "task:release-notes-x", id: "release-notes-x", kind: "version" },
    { ref: "task:nm", id: "nm", kind: "not_merged" },
  ]);
  // housekeeping saw the change merged: no stop any more
  write(dir, ".ai/runtime/housekeeping.log", "--- run 2026-11-27T12:00:00Z forge=github\ntask=nm remote=merged pr=1\n");
  assert.match(await next(dir), /^next: none — every queued task left is in progress\n {2}task:stop is stopped.*\n {2}task:stub has[^]*\nin progress: task:nm \(P1\)\n/);
  assert.doesNotMatch(await next(dir), /ended not merged/);
});

test("next: a task that waits only for a stopped run is blocked behind it; an answered run is to resume", async (t) => {
  const dir = project(
    t,
    HEAD + item("task:dep", "-", 100, "2") + dep("task:dep", "task:stop", "r") + item("task:stop", "-", 200, "-") + item("task:again", "-", 300, "4") + item("task:early", "-", 400, "1"),
  );
  task(dir, "dep", { status: "active" });
  task(dir, "stop", { status: "active", autopilot: "stopped", branch: "b", base_commit: "c" });
  task(dir, "again", { status: "active", autopilot: "stopped", autopilot_answered: "2026-11-27T13:00:00Z", branch: "b", base_commit: "c" });
  task(dir, "early", { status: "active", autopilot: "stopped", autopilot_answered: "2026-11-27T13:30:00Z", branch: "b", base_commit: "c" });
  write(dir, ".ai/workspace/tasks/again/autopilot", "2026-11-27T12:00:00Z\tstop\tneeds you\n");
  assert.equal(
    await next(dir),
    [
      "next: none — blocked by a stop of stop",
      "  task:dep waits for task:stop: its autopilot run is stopped, waiting for an answer or a free slot — jig status",
      "  task:stop is stopped: its autopilot run waits for a person — jig status",
      "resume first: task:early (P1, answered 33 min ago), task:again (P4, answered 1 h ago)",
      "runner: subagent (autopilot.runner)",
      "slots: 2 of 2 free (0 building)",
      "",
    ].join("\n"),
  );
  assert.deepEqual((await nextJson(dir))["resume"], [
    { ref: "task:early", id: "early", priority: 1, stopped_at: null, answered_at: "2026-11-27T13:30:00Z" },
    { ref: "task:again", id: "again", priority: 4, stopped_at: "2026-11-27T12:00:00Z", answered_at: "2026-11-27T13:00:00Z" },
  ]);
});

test("next counts the slots by what agents are building, and reads a rejected autopilot.parallel as one", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1"));
  task(dir, "a", { status: "active" });
  task(dir, "b1", { status: "active", autopilot: "on" });
  task(dir, "b2", { status: "ready", autopilot: "on" });
  task(dir, "b3", { status: "active", autopilot: "on", knowledge_consolidated: "true" });
  task(dir, "b4", { status: "abandoned", autopilot: "on" });
  assert.equal((await next(dir)).split("\n").at(-2), "slots: 0 of 2 free (2 building)");
  write(dir, ".ai/config.local.yaml", "autopilot.parallel: 4\n");
  assert.deepEqual((await nextJson(dir))["slots"], { limit: 4, building: 2, free: 2 });
  for (const bad of ["0", "17", "x", "100", "-1"]) {
    write(dir, ".ai/config.local.yaml", `autopilot.parallel: ${bad}\n`);
    assert.deepEqual((await nextJson(dir))["slots"], { limit: 1, building: 2, free: 0 }, bad);
  }
});

test("next names a task another session holds, and never advises it", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1") + item("task:b", "-", 200, "2"));
  task(dir, "a", { status: "active" });
  task(dir, "b", { status: "active" });
  write(dir, ".ai/runtime/taken/a/other", "checkout: /x/y\nsince: 2026-11-27T10:00:00Z\ncommand: context a\n");
  write(dir, ".ai/runtime/taken/a/ended", "checkout: /q\nsince: s\ncommand: c\nended: 2026-11-27T10:00:00Z\n");
  write(dir, ".ai/runtime/taken/b/lapsed", "checkout: /z\nsince: s\ncommand: c\n");
  const old = new Date(Date.now() - 125_000);
  fs.utimesSync(path.join(dir, ".ai/runtime/taken/a/other"), old, old);
  const lapsed = new Date(Date.now() - 13 * 3600 * 1000);
  fs.utimesSync(path.join(dir, ".ai/runtime/taken/b/lapsed"), lapsed, lapsed);
  fs.utimesSync(path.join(dir, ".ai/runtime/taken/a/ended"), lapsed, lapsed);
  const text = await next(dir);
  assert.equal(text.split("\n")[0], "next: task:b — 2 of 2 on the top level, priority 2, not started");
  assert.match(text, /\n {2}task:a is taken by another session in \/x\/y, since 2026-11-27T10:00:00Z, last active 2m ago\n/);
  const taken = (await nextJson(dir))["taken"] as Array<Record<string, unknown>>;
  assert.equal(taken.length, 1);
  assert.deepEqual({ ...taken[0], idle_seconds: undefined }, { ref: "task:a", checkout: "/x/y", since: "2026-11-27T10:00:00Z", idle_seconds: undefined, command: "context a" });
  assert.ok(Number(taken[0]?.["idle_seconds"]) >= 125);
  write(dir, ".ai/workspace/tasks/b/state", "status: paused\n");
  assert.match(await next(dir), /^next: none — every queued task left is taken by another session\n {2}task:a is taken/);
});

// --- the command line ------------------------------------------------------------------------------------------------------

test("help prints the usage, in a project or not, and as the data of an envelope", async (t) => {
  const outside = knowledgeProject(t);
  for (const word of ["help", "-h", "--help"]) {
    const r = await jigQueue(outside, [word], {}, { notARepository: true });
    assert.equal(r.code, 0);
    assert.match(r.out, /^usage: jig queue \[list\] \[--json\] \| jig queue next \[--json\] \| .*<ref> is task:<id>, epic:<spec-id> or <id>\n$/);
    assert.equal(r.err, "");
  }
  const j = await jigQueue(outside, ["--json", "help"]);
  assert.match(j.out, /^\{"schema":1,"revision":\d+,"generated_at":"2026-11-27T14:03:00Z","data":usage: jig queue /);
});

test("an unknown subcommand and an unexpected argument are usage errors, before the project is asked for", async (t) => {
  const dir = knowledgeProject(t);
  const away = { notARepository: true };
  const unknown = await jigQueue(dir, ["frob"], {}, away);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /^jig: error: queue: unknown subcommand: frob; usage: jig queue \[list\]/);
  assert.equal((await jigQueue(dir, ["list", "x"], {}, away)).err, "jig: error: queue list: unexpected argument: x\n");
  assert.equal((await jigQueue(dir, ["next", "--json", "y"], {}, away)).err, "jig: error: queue next: unexpected argument: y\n");
  // with the reads, the project is asked for
  assert.equal((await jigQueue(dir, ["list"], {}, away)).err, "jig: error: not inside a git repository\n");
  const bare = fs.mkdtempSync(path.join(dir, "bare-"));
  fs.rmSync(path.join(bare, ".ai"), { recursive: true, force: true });
  const plain = fs.mkdtempSync(path.join(path.dirname(dir), "plain-"));
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
  assert.equal((await jigQueue(plain, ["next"])).err, "jig: error: project is not initialised; run: jig init\n");
});

test("--json: a refusal is an envelope with its code, and the message still reaches standard error", async (t) => {
  const dir = knowledgeProject(t);
  const r = await jigQueue(dir, ["--json", "frob"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /^jig: error: queue: unknown subcommand: frob; usage: /);
  const env = JSON.parse(r.out) as { schema: number; error: { code: string; message: string } };
  assert.equal(env.schema, 1);
  assert.equal(env.error.code, "usage");
  assert.match(env.error.message, /^queue: unknown subcommand: frob; usage: /);
  const bad = await jigQueue(dir, ["list", "--json"], { JIG_NOW: "x" });
  assert.equal(bad.code, 1);
  assert.equal((JSON.parse(bad.out) as { error: { code: string } }).error.code, "usage");
  assert.match(bad.err, /^jig: error: JIG_NOW must be seconds since the epoch, got 'x'\n/);
});

// --- more of what tests/queue.t.sh pins -------------------------------------------------------------------------------------

test("list ignores the lines of a kind it does not know; next and list read and change nothing", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1") + "future\tkept\tas it was\n" + "request\ttask:a\tpause\t2026-11-27T13:00:00Z\twhy\n");
  task(dir, "a", { status: "active" });
  const before = [fs.readFileSync(path.join(dir, ".ai/runtime/queue"), "utf8"), fs.existsSync(path.join(dir, ".ai/runtime/revision"))];
  assert.deepEqual((data(await jigQueue(dir, ["list", "--json"])) as { items: unknown[] }).items.length, 1);
  assert.equal((await jigQueue(dir, ["list"])).out, "task:a  P1\n");
  assert.equal((await next(dir)).split("\n")[0], "next: none — every queued task is paused");
  await nextJson(dir);
  assert.deepEqual([fs.readFileSync(path.join(dir, ".ai/runtime/queue"), "utf8"), fs.existsSync(path.join(dir, ".ai/runtime/revision"))], before);
});

test("from a worktree, list and next read the queue of the clone's main checkout", async (t) => {
  const main = knowledgeProject(t);
  write(main, ".ai/runtime/queue", HEAD + item("task:a", "-", 100, "2"));
  fs.mkdirSync(path.join(main, ".git", "worktrees", "wt"), { recursive: true });
  fs.writeFileSync(path.join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
  const wt = fs.mkdtempSync(path.join(path.dirname(main), "wt-"));
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${path.join(main, ".git", "worktrees", "wt")}\n`);
  write(wt, ".ai/config.yaml", "git.base_branch: main\n");
  task(wt, "a", { status: "active" });
  assert.equal((await jigQueue(wt, ["list"])).out, "task:a  P2\n");
  assert.match(await next(wt), /^next: task:a — 1 of 1 on the top level, priority 2, not started\n/);
});

test("next: a brief without the goal heading is not a stub; a started task with a stub is in progress, not blocked", async (t) => {
  const dir = project(t, HEAD + item("task:free", "-", 100, "1") + item("task:run", "-", 200, "1") + item("task:rel", "-", 300, "1"));
  task(dir, "free", { status: "active" });
  write(dir, ".ai/workspace/tasks/free/task.md", "# free\n\nJust prose, no heading.\n");
  task(dir, "run", { status: "active", branch: "task/run", base_commit: "abc" });
  write(dir, ".ai/workspace/tasks/run/task.md", "# run\n\n## Goal\n\n<!-- nothing -->\n");
  task(dir, "rel", { status: "active", autopilot: "done", branch: "b", base_commit: "c" });
  write(dir, ".ai/workspace/tasks/rel/autopilot", "2026-11-27T10:00:00Z\tstart\tgo\n2026-11-27T11:00:00Z\tend\tmerged: pr 12\n");
  assert.equal(
    await next(dir),
    "next: task:free — 1 of 3 on the top level, priority 1, not started\nin progress: task:run (P1), task:rel (P1)\nrunner: subagent (autopilot.runner)\nslots: 2 of 2 free (0 building)\n",
  );
});

test("next: a task whose record has lapsed, or ended, is offered; so is the caller's own", async (t) => {
  const dir = project(t, HEAD + item("task:lapsed", "-", 100, "1") + item("task:mine", "-", 200, "1"));
  task(dir, "lapsed", { status: "active" });
  task(dir, "mine", { status: "active" });
  write(dir, ".ai/runtime/taken/lapsed/other", "checkout: /x\nsince: s\ncommand: c\n");
  const lapsed = new Date(Date.now() - 13 * 3600 * 1000);
  fs.utimesSync(path.join(dir, ".ai/runtime/taken/lapsed/other"), lapsed, lapsed);
  write(dir, ".ai/runtime/taken/mine/me", "checkout: /x\nsince: s\ncommand: c\n");
  const env = { CLAUDE_CODE_SESSION_ID: "me" };
  const r = await jigQueue(dir, ["next"], env);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n")[0], "next: task:lapsed — 1 of 2 on the top level, priority 1, not started");
  assert.doesNotMatch(r.out, /taken by another session/);
});

test("next: an answered stop another session holds is no stop; one nobody answered is not to resume", async (t) => {
  const dir = project(t, HEAD + item("task:held", "-", 100, "1") + item("task:open", "-", 200, "1"));
  task(dir, "held", { status: "active", autopilot: "stopped", autopilot_answered: "2026-11-27T13:59:00Z", branch: "b", base_commit: "c" });
  task(dir, "open", { status: "active", autopilot: "stopped", branch: "b", base_commit: "c" });
  write(dir, ".ai/runtime/taken/held/other", "checkout: /x\nsince: s\ncommand: c\n");
  const r = await next(dir);
  assert.doesNotMatch(r, /resume first/);
  assert.match(r, /task:open is stopped/);
  assert.match(r, /task:held is taken by another session in \/x, since s, last active \d+s ago/);
});

test("next --json: the shape of a taken item, with `-` for a key the record does not hold", async (t) => {
  const dir = project(t, HEAD + item("task:a", "-", 100, "1"));
  task(dir, "a", { status: "active" });
  write(dir, ".ai/runtime/taken/a/other", "command: one\n");
  const j = await nextJson(dir);
  const taken = j["taken"] as Array<Record<string, unknown>>;
  assert.deepEqual({ ...taken[0], idle_seconds: 0 }, { ref: "task:a", checkout: null, since: null, idle_seconds: 0, command: "one" });
  assert.equal(j["reason"], "taken");
});
