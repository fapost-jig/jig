// The writes of `jig queue` (`set`, `move`, `depend`, `undepend`, `remove`, `request`, `cancel`, `prune`) and what they
// refuse (cli/queue.ts, core/queue/{change,prune,refs}.ts). The command runs in-process on a project of files; the
// process runner is a fake (context-helpers.ts, `fakeGit`), so no test here runs git. The status page is not redrawn.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { revisionRead } from "../src/core/storage/revision.ts";
import { fakeGit, knowledgeProject, task, write } from "./context-helpers.ts";
import type { Result } from "./context-helpers.ts";
import { packageRoot } from "./helpers.ts";

const NOW = 1795788180; // 2026-11-27T14:03:00Z
const AT = "2026-11-27T14:03:00Z";
const HEAD = "# jig queue 1 — written by `jig queue` only; do not edit by hand\n";

function jigQueue(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<Result> {
  let out = "";
  let err = "";
  return run({
    argv: ["queue", ...args],
    env: { HOME: cwd, JIG_NOW: String(NOW), ...env },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    exec: fakeGit(cwd).exec,
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  }).then((code) => ({ code, out, err }));
}

const item = (ref: string, level: string, pos: number, pri: string): string => `item\t${ref}\t${level}\t${pos}\t${pri}\n`;
const dep = (sub: string, on: string, reason: string): string => `dep\t${sub}\t${on}\t${reason}\n`;

/** A project with tasks `ids` active and, when given, a queue. */
function project(t: { after(fn: () => void): void }, ids: readonly string[], queue?: string): string {
  const dir = knowledgeProject(t);
  for (const id of ids) task(dir, id, { status: "active" });
  if (queue !== undefined) write(dir, ".ai/runtime/queue", queue);
  return dir;
}

const queueText = (dir: string): string => fs.readFileSync(path.join(dir, ".ai/runtime/queue"), "utf8");
const queueExists = (dir: string): boolean => fs.existsSync(path.join(dir, ".ai/runtime/queue"));
const rev = (dir: string): number => revisionRead(dir);

async function ok(dir: string, args: readonly string[]): Promise<string> {
  const r = await jigQueue(dir, args);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  return r.out;
}

async function refused(dir: string, args: readonly string[], message: string): Promise<void> {
  const before = queueExists(dir) ? queueText(dir) : undefined;
  const revBefore = rev(dir);
  const r = await jigQueue(dir, args);
  assert.deepEqual(r, { code: 1, out: "", err: `jig: error: ${message}\n` });
  assert.equal(queueExists(dir) ? queueText(dir) : undefined, before, "a refused write leaves the queue as it was");
  assert.equal(rev(dir), revBefore, "a refused write raises no revision");
}

/** The code of the envelope a `--json` refusal prints. */
async function jsonCode(dir: string, args: readonly string[]): Promise<string> {
  const r = await jigQueue(dir, [...args, "--json"]);
  assert.equal(r.code, 1);
  return (JSON.parse(r.out) as { error: { code: string } }).error.code;
}

// --- set ----------------------------------------------------------------------------------------------------------------------

test("set files a task at the place its priority gives and says where it stands", async (t) => {
  const dir = project(t, ["a", "b", "c"]);
  assert.equal(await ok(dir, ["set", "a", "--priority", "2"]), "queue: task:a at 100 on the top level, priority 2\n");
  assert.equal(await ok(dir, ["set", "task:b", "--priority", "1"]), "queue: task:b at 50 on the top level, priority 1\n");
  assert.equal(await ok(dir, ["set", "c", "--priority", "none"]), "queue: task:c at 200 on the top level, priority none\n");
  assert.equal(queueText(dir), HEAD + item("task:b", "-", 50, "1") + item("task:a", "-", 100, "2") + item("task:c", "-", 200, "-"));
  assert.ok(rev(dir) > 0);
});

test("set with the same priority leaves the place alone; a changed priority moves the item", async (t) => {
  const dir = project(t, ["a", "b"], HEAD + item("task:a", "-", 100, "2") + item("task:b", "-", 200, "2"));
  await ok(dir, ["set", "b", "--priority", "2"]);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "2") + item("task:b", "-", 200, "2"));
  assert.equal(await ok(dir, ["set", "b", "--priority", "1"]), "queue: task:b at 50 on the top level, priority 1\n");
});

test("set refuses what is not a priority, and a missing one", async (t) => {
  const dir = project(t, ["a"]);
  await refused(dir, ["set", "a"], "queue set: --priority is required");
  await refused(dir, ["set", "a", "--priority", "6"], "queue set: --priority is 0 (most urgent) to 5, or none: 6");
  await refused(dir, ["set", "a", "--priority", "high"], "queue set: --priority is 0 (most urgent) to 5, or none: high");
  await refused(dir, ["set", "a", "--priority"], "queue: --priority requires a value");
  assert.equal(await jsonCode(dir, ["set", "a"]), "usage");
});

// --- references -----------------------------------------------------------------------------------------------------------------

test("a reference to nothing, or that is not one, is refused before anything is written", async (t) => {
  const dir = project(t, ["a"]);
  await refused(dir, ["set", "ghost", "--priority", "1"], "queue: no task ghost in this clone");
  await refused(dir, ["set", "epic:nope", "--priority", "1"], "queue: no spec nope in this checkout");
  write(dir, ".ai/specs/plain/roadmap.md", "# roadmap\n");
  await refused(dir, ["set", "epic:plain", "--priority", "1"], "queue: spec plain declares no epic (one Epic: line in its roadmap)");
  await refused(dir, ["set", "bug:1", "--priority", "1"], "queue: <ref> is not task:<id>, epic:<id> or <id>: bug:1");
  await refused(dir, ["set", "task:../x", "--priority", "1"], "queue: <ref> is not a valid id: task:../x");
  await refused(dir, ["set", ".x", "--priority", "1"], "queue: <ref> is not a valid id: .x");
  assert.equal(await jsonCode(dir, ["set", "ghost", "--priority", "1"]), "not-found");
  assert.equal(await jsonCode(dir, ["set", "bug:1", "--priority", "1"]), "usage");
});

test("an epic is filed by its spec; a task goes on the level of its spec's open epic", async (t) => {
  const dir = project(t, ["a", "b", "c", "d"]);
  write(dir, ".ai/specs/s/roadmap.md", "# roadmap\nEpic: epic/s\n");
  write(dir, ".ai/specs/done/roadmap.md", "# roadmap\nEpic: epic/done — finished\n");
  write(dir, ".ai/workspace/tasks/a/task.md", "# a\nSpec: .ai/specs/s/ - Phase 1\n");
  write(dir, ".ai/workspace/tasks/b/task.md", "# b\nSpec: .ai/specs/done/\n");
  write(dir, ".ai/workspace/tasks/c/task.md", "# c\nSpec: .ai/specs/elsewhere/\n");
  assert.equal(await ok(dir, ["set", "epic:s", "--priority", "1"]), "queue: epic:s at 100 on the top level, priority 1\n");
  assert.equal(await ok(dir, ["set", "a", "--priority", "1"]), "queue: task:a at 100 on epic:s, priority 1\n");
  assert.equal(await ok(dir, ["set", "b", "--priority", "1"]), "queue: task:b at 200 on the top level, priority 1\n");
  assert.equal(await ok(dir, ["set", "c", "--priority", "1"]), "queue: task:c at 300 on the top level, priority 1\n");
});

test("a task whose record makes its level a guess is refused", async (t) => {
  const dir = project(t, ["a", "b"]);
  write(dir, ".ai/specs/s/roadmap.md", "# roadmap\nEpic: epic/s\nEpic: epic/t\n");
  write(dir, ".ai/specs/u/roadmap.md", "# roadmap\n");
  write(dir, ".ai/workspace/tasks/a/task.md", "# a\nSpec: .ai/specs/s/\n");
  write(dir, ".ai/workspace/tasks/b/task.md", "# b\nSpec: .ai/specs/u/\nSpec: .ai/specs/s/\n");
  await refused(dir, ["set", "a", "--priority", "1"], "queue: spec s declares more than one epic; keep one Epic: line");
  await refused(dir, ["set", "b", "--priority", "1"], "queue: task b links to more than one spec; keep one Spec: line");
});

// --- move -----------------------------------------------------------------------------------------------------------------------

test("move puts an item at the top, the bottom, before or after another, taking a gap before it respaces", async (t) => {
  const dir = project(t, ["a", "b", "c"], HEAD + item("task:a", "-", 100, "-") + item("task:b", "-", 200, "-") + item("task:c", "-", 300, "-"));
  assert.equal(await ok(dir, ["move", "c", "--top"]), "queue: task:c at 50 on the top level, priority none\n");
  assert.equal(await ok(dir, ["move", "a", "--bottom"]), "queue: task:a at 300 on the top level, priority none\n");
  assert.equal(await ok(dir, ["move", "a", "--before", "b"]), "queue: task:a at 125 on the top level, priority none\n");
  assert.equal(await ok(dir, ["move", "c", "--after", "task:b"]), "queue: task:c at 300 on the top level, priority none\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 125, "-") + item("task:b", "-", 200, "-") + item("task:c", "-", 300, "-"));
  // No room between two neighbours: the whole level is respaced in the same write.
  write(dir, ".ai/runtime/queue", HEAD + item("task:a", "-", 1, "-") + item("task:b", "-", 2, "-") + item("task:c", "-", 3, "-"));
  assert.equal(await ok(dir, ["move", "c", "--before", "b"]), "queue: task:c at 200 on the top level, priority none\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-") + item("task:c", "-", 200, "-") + item("task:b", "-", 300, "-"));
});

test("move and depend add a new item at the bottom", async (t) => {
  const dir = project(t, ["a", "b", "c"], HEAD + item("task:a", "-", 100, "-"));
  assert.equal(await ok(dir, ["move", "b", "--top"]), "queue: task:b at 50 on the top level, priority none\n");
  assert.equal(await ok(dir, ["depend", "c", "--on", "a", "--reason", "r"]), "queue: task:c waits for task:a\n");
  assert.equal(queueText(dir), HEAD + item("task:b", "-", 50, "-") + item("task:a", "-", 100, "-") + item("task:c", "-", 200, "-") + dep("task:c", "task:a", "r"));
});

test("move refuses what it cannot place against", async (t) => {
  const dir = project(t, ["a", "b", "c"], HEAD + item("task:a", "-", 100, "-") + item("task:b", "epic:s", 100, "-"));
  write(dir, ".ai/specs/s/roadmap.md", "# roadmap\nEpic: epic/s\n");
  await refused(dir, ["move", "a"], "queue move: give one of --before, --after, --top, --bottom");
  await refused(dir, ["move", "a", "--top", "--bottom"], "queue move: give one of --before, --after, --top, --bottom");
  await refused(dir, ["move", "a", "--before", "b", "--top"], "queue move: give one of --before, --after, --top, --bottom");
  await refused(dir, ["move", "a", "--before", "a"], "queue move: task:a cannot be placed against or depend on itself");
  await refused(dir, ["move", "a", "--before", "c"], "queue move: task:c is not in the queue");
  await refused(dir, ["move", "a", "--after", "b"], "queue move: task:b is on another level of the queue than task:a");
  await refused(dir, ["move", "a", "--after", "ghost"], "queue: no task ghost in this clone");
  await refused(dir, ["move", "a", "--before"], "queue: --before requires a value");
  assert.equal(await jsonCode(dir, ["move", "a", "--before", "c"]), "not-found");
  assert.equal(await jsonCode(dir, ["move", "a", "--after", "b"]), "usage");
});

// --- depend, undepend, remove -------------------------------------------------------------------------------------------------

test("depend files what waits for what, with a reason on one line", async (t) => {
  const dir = project(t, ["a", "b"]);
  assert.equal(await ok(dir, ["depend", "a", "--on", "b", "--reason", "needs\tthe\nlibrary\r"]), "queue: task:a waits for task:b\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-") + dep("task:a", "task:b", "needs the library "));
  await ok(dir, ["depend", "a", "--on", "b", "--reason", "now it is this"]);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-") + dep("task:a", "task:b", "now it is this"));
});

test("depend refuses without a reason or a target, to itself and around a cycle", async (t) => {
  const dir = project(t, ["a", "b"], HEAD + item("task:a", "-", 100, "-") + dep("task:b", "task:a", "r"));
  await refused(dir, ["depend", "a"], "queue depend: --on is required");
  await refused(dir, ["depend", "a", "--on", "b"], "queue depend: --reason is required: a dependency without a reason is not one");
  await refused(dir, ["depend", "a", "--on", "b", "--reason", " \t\n"], "queue depend: --reason is empty");
  await refused(dir, ["depend", "a", "--on", "a", "--reason", "r"], "queue depend: task:a cannot be placed against or depend on itself");
  await refused(dir, ["depend", "a", "--on", "b", "--reason", "r"], "queue depend: task:b already waits for task:a; the dependency would close a cycle");
  await refused(dir, ["depend", "a", "--on", "ghost", "--reason", "r"], "queue: no task ghost in this clone");
  assert.equal(await jsonCode(dir, ["depend", "a", "--on", "b", "--reason", "r"]), "usage");
});

test("undepend and remove take out what is there, whether or not the task or spec still is", async (t) => {
  const dir = project(t, ["a"], HEAD + item("task:a", "-", 100, "-") + item("task:gone", "-", 200, "-") + item("epic:retired", "-", 300, "-") + dep("task:a", "task:gone", "r") + dep("task:gone", "task:a", "q"));
  assert.equal(await ok(dir, ["undepend", "a", "--on", "gone"]), "queue: task:a no longer waits for task:gone\n");
  assert.equal(await ok(dir, ["remove", "gone"]), "queue: task:gone removed\n");
  assert.equal(await ok(dir, ["remove", "epic:retired"]), "queue: epic:retired removed\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-"));
  await refused(dir, ["undepend", "a", "--on", "gone"], "queue undepend: task:a does not wait for task:gone");
  await refused(dir, ["undepend", "a"], "queue undepend: --on is required");
  await refused(dir, ["remove", "gone"], "queue remove: task:gone is not in the queue");
  assert.equal(await jsonCode(dir, ["remove", "gone"]), "not-found");
});

// --- request, cancel ------------------------------------------------------------------------------------------------------------

test("request files a pause beside items and dependencies and cancel takes it out", async (t) => {
  const dir = project(t, ["a"], HEAD + item("task:a", "-", 100, "-"));
  assert.equal(await ok(dir, ["request", "a", "pause", "--reason", "wait\tfor me"]), `queue: pause of task:a requested at ${AT}\n`);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-") + `request\ttask:a\tpause\t${AT}\twait for me\n`);
  await refused(dir, ["request", "a", "pause"], `queue request: a pause of task:a is already requested, at ${AT}`);
  assert.equal(await ok(dir, ["cancel", "task:a", "pause"]), "queue: pause request of task:a cancelled\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-"));
  await refused(dir, ["cancel", "a", "pause"], "queue cancel: no pause of task:a is requested");
  assert.equal(await ok(dir, ["request", "a", "pause", "--reason", " "]), `queue: pause of task:a requested at ${AT}\n`);
  assert.match(queueText(dir), new RegExp(`request\ttask:a\tpause\t${AT}\t\n$`));
});

test("request refuses by the task's state before a pending request, and what is not a pause of a task", async (t) => {
  const dir = project(t, ["a", "b", "c"], HEAD + `request\ttask:b\tpause\t${AT}\t\n`);
  task(dir, "b", { status: "active", paused: "true" });
  task(dir, "c", { status: "consolidated" });
  await refused(dir, ["request", "b", "pause"], "queue request: task b is already paused");
  assert.equal(await jsonCode(dir, ["request", "b", "pause"]), "failed");
  await refused(dir, ["request", "c", "pause"], "queue request: task c is consolidated");
  await refused(dir, ["request", "ghost", "pause"], "queue: no task ghost in this clone");
  await refused(dir, ["request", "a"], "queue request: missing the kind after a (pause); " + usageLine);
  await refused(dir, ["request", "a", "stop"], "queue request: unknown kind: stop (expected pause)");
  await refused(dir, ["request", "epic:s", "pause"], "queue: no spec s in this checkout");
  await refused(dir, ["cancel", "epic:s", "pause"], "queue cancel: a pause is asked of a task, not of epic:s");
  assert.equal(await jsonCode(dir, ["request", "a", "pause", "--reason"]), "usage");
  // A request already there is refused after the state is, with its own code.
  task(dir, "b", { status: "active" });
  const before = queueExists(dir) ? queueText(dir) : undefined;
  assert.equal(await jsonCode(dir, ["request", "b", "pause"]), "already-exists");
  assert.equal(queueExists(dir) ? queueText(dir) : undefined, before, "a refused request leaves the queue as it was");
});

test("request and cancel answer with the request, or null when there is none", async (t) => {
  const dir = project(t, ["a"]);
  const asked = JSON.parse(await ok(dir, ["request", "a", "pause", "--reason", "why", "--json"])) as { data: unknown };
  assert.deepEqual(asked.data, { ref: "task:a", request: { kind: "pause", requested_at: AT, reason: "why" } });
  const cancelled = JSON.parse(await ok(dir, ["cancel", "a", "pause", "--json"])) as { data: unknown };
  assert.deepEqual(cancelled.data, { ref: "task:a", request: null });
  const bare = JSON.parse(await ok(dir, ["request", "a", "pause", "--json"])) as { data: unknown };
  assert.deepEqual(bare.data, { ref: "task:a", request: { kind: "pause", requested_at: AT, reason: null } });
});

// --- the answer as data ---------------------------------------------------------------------------------------------------------

test("a write answers in the envelope with the item, or null for one that left", async (t) => {
  const dir = project(t, ["a", "b"], HEAD + item("task:b", "-", 100, "-"));
  const set = JSON.parse(await ok(dir, ["set", "a", "--priority", "3", "--json"])) as { schema: number; generated_at: string; data: unknown };
  assert.equal(set.schema, 1);
  assert.equal(set.generated_at, AT);
  assert.deepEqual(set.data, { ref: "task:a", item: { ref: "task:a", kind: "task", id: "a", level: null, position: 50, priority: 3, depends_on: [] } });
  const dependency = JSON.parse(await ok(dir, ["--json", "depend", "a", "--on", "b", "--reason", 'q"1'])) as { data: { item: { depends_on: unknown } } };
  assert.deepEqual(dependency.data.item.depends_on, [{ on: "task:b", reason: 'q"1' }]);
  const removed = JSON.parse(await ok(dir, ["remove", "a", "--json"])) as { data: unknown };
  assert.deepEqual(removed.data, { ref: "task:a", item: null });
});

test("a refused --json write prints its envelope and, as a person reads it, the message", async (t) => {
  const dir = project(t, ["a"]);
  const r = await jigQueue(dir, ["remove", "a", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: queue remove: task:a is not in the queue\n");
  const env = JSON.parse(r.out) as { revision: number; error: unknown };
  assert.deepEqual(env.error, { code: "not-found", message: "queue remove: task:a is not in the queue" });
  assert.equal(env.revision, 0);
});

// --- the revision ---------------------------------------------------------------------------------------------------------------

test("a write raises the revision past its claim, and is checked against the one its caller read", async (t) => {
  const dir = project(t, ["a", "b"]);
  assert.equal(rev(dir), 0);
  await ok(dir, ["set", "a", "--priority", "1"]);
  const first = rev(dir);
  assert.equal(first, NOW + 1, "the claim takes the time, the landing raises it once more");
  await ok(dir, ["set", "b", "--priority", "1", "--revision", String(first)]);
  assert.equal(rev(dir), first + 2);
  const queue = queueText(dir);
  await refused(dir, ["set", "a", "--priority", "5", "--revision", String(first)], `queue: the clone changed since revision ${first}; read the queue again and retry`);
  assert.equal(queueText(dir), queue);
  assert.equal(await jsonCode(dir, ["set", "a", "--priority", "5", "--revision", String(first)]), "stale-revision");
});

test("two writes made against one revision land once", async (t) => {
  const dir = project(t, ["a", "b"]);
  const base = rev(dir);
  assert.equal((await jigQueue(dir, ["set", "a", "--priority", "1", "--revision", String(base)])).code, 0);
  const second = await jigQueue(dir, ["set", "b", "--priority", "1", "--revision", String(base)]);
  assert.equal(second.code, 1);
  assert.match(second.err, /the clone changed since revision 0/);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "1"));
});

test("a revision that is not one is refused, and so is an empty one", async (t) => {
  const dir = project(t, ["a"]);
  for (const bad of ["08", "-1", "1.5", "x"]) await refused(dir, ["set", "a", "--priority", "1", "--revision", bad], `queue: --revision is not a revision: ${bad}`);
  await refused(dir, ["set", "a", "--priority", "1", "--revision", ""], "queue: --revision is empty");
  await refused(dir, ["prune", "--revision", "08"], "queue: --revision is not a revision: 08");
  assert.equal((await jigQueue(dir, ["set", "a", "--priority", "1", "--revision", "0"])).code, 0);
});

test("a queue of another format version is never rewritten", async (t) => {
  const dir = project(t, ["a"], "# jig queue 2 — x\n" + item("task:a", "-", 100, "-"));
  // As the port names it: its own path form, forward slashes on Windows too.
  const file = `${dir.replaceAll("\\", "/")}/.ai/runtime/queue`;
  await refused(dir, ["set", "a", "--priority", "1"], `queue: ${file} is in another format than this jig writes (1); upgrade jig`);
  await refused(dir, ["prune"], `queue: ${file} is in another format than this jig writes (1); upgrade jig`);
});

test("lines of a kind this writer does not know are kept", async (t) => {
  const dir = project(t, ["a"], HEAD + item("task:a", "-", 100, "-") + "future\tkept\tas it was\n");
  await ok(dir, ["set", "a", "--priority", "1"]);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "1") + "future\tkept\tas it was\n");
});

// --- the command line -----------------------------------------------------------------------------------------------------------

const usageLine =
  "usage: jig queue [list] [--json] | jig queue next [--json] | jig queue set <ref> --priority <0-5|none> | jig queue move <ref> (--before <ref> | --after <ref> | --top | --bottom) | jig queue depend <ref> --on <ref> --reason <text> | jig queue undepend <ref> --on <ref> | jig queue remove <ref> | jig queue request <ref> pause [--reason <text>] | jig queue cancel <ref> pause | jig queue prune [--dry-run]; every write takes [--revision <n>] [--json]; <ref> is task:<id>, epic:<spec-id> or <id>";

test("a write refuses a missing reference and an argument it does not take, before it asks for a project", async (t) => {
  const bare = knowledgeProject(t);
  fs.rmSync(path.join(bare, ".ai"), { recursive: true });
  for (const sub of ["set", "move", "remove"]) {
    await refused(bare, [sub], `queue ${sub}: missing <ref>; ${usageLine}`);
    await refused(bare, [sub, "--top"], `queue ${sub}: missing <ref> before --top; ${usageLine}`);
  }
  await refused(bare, ["remove", "a", "--priority", "1"], "queue remove: unexpected argument: --priority");
  await refused(bare, ["set", "a", "--on", "b"], "queue set: unexpected argument: --on");
  await refused(bare, ["set", "a", "--top"], "queue set: unexpected argument: --top");
  await refused(bare, ["move", "a", "--reason", "x"], "queue move: unexpected argument: --reason");
  await refused(bare, ["depend", "a", "--before", "b"], "queue depend: unexpected argument: --before");
  await refused(bare, ["undepend", "a", "--on", "b", "--reason", "x"], "queue undepend: unexpected argument: --reason");
  await refused(bare, ["prune", "now"], "queue prune: unexpected argument: now");
  await refused(bare, ["frobnicate"], `queue: unknown subcommand: frobnicate; ${usageLine}`);
  // With the arguments right, the project is what is missing.
  const r = await jigQueue(bare, ["remove", "a"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /^jig: error: project is not initialised; run: jig init$|not inside a git repository/m);
});

test("help prints the usage, and a bare `jig queue` lists", async (t) => {
  const dir = project(t, []);
  for (const h of ["help", "-h", "--help"]) assert.equal(await ok(dir, [h]), `${usageLine}\n`);
  assert.equal(await ok(dir, []), "queue: empty\n");
});

// --- prune ----------------------------------------------------------------------------------------------------------------------

test("prune takes every finished task out with what it waits for and asked, and the waits that are met", async (t) => {
  const dir = project(
    t,
    ["live", "done", "dropped", "kept"],
    HEAD +
      item("task:live", "-", 100, "-") +
      item("task:done", "-", 200, "-") +
      item("task:dropped", "-", 300, "-") +
      item("epic:s", "-", 400, "-") +
      dep("task:live", "task:done", "after") +
      dep("task:live", "task:dropped", "needs") +
      dep("task:done", "task:live", "was waiting") +
      `request\ttask:done\tpause\t${AT}\t\n`,
  );
  task(dir, "done", { status: "consolidated" });
  task(dir, "dropped", { status: "abandoned" });
  const text = await ok(dir, ["prune"]);
  assert.equal(text, "queue: task:done removed (consolidated)\nqueue: task:dropped removed (abandoned)\nqueue: task:live no longer waits for task:done (finished)\n");
  // The wait on the abandoned task stays: it reads broken.
  assert.equal(queueText(dir), HEAD + item("task:live", "-", 100, "-") + item("epic:s", "-", 400, "-") + dep("task:live", "task:dropped", "needs"));
  assert.equal(await ok(dir, ["prune"]), "queue: no finished task to take out\n");
});

test("prune keeps a wait on a task that vanished or was abandoned: it reads broken", async (t) => {
  const dir = project(t, ["live", "dropped"], HEAD + item("task:live", "-", 100, "-") + dep("task:live", "task:dropped", "r") + dep("task:live", "task:never", "r"));
  task(dir, "dropped", { status: "archived" });
  const before = queueText(dir);
  assert.equal(await ok(dir, ["prune"]), "queue: no finished task to take out\n");
  assert.equal(queueText(dir), before);
});

test("a dry run says what would go and writes nothing; --json is the removed and the met", async (t) => {
  const dir = project(t, ["a", "b"], HEAD + item("task:a", "-", 100, "-") + item("task:b", "-", 200, "-") + dep("task:b", "task:a", "r"));
  task(dir, "a", { status: "consolidated" });
  const before = queueText(dir);
  const revBefore = rev(dir);
  assert.equal(await ok(dir, ["prune", "--dry-run"]), "queue: would remove task:a (consolidated)\nqueue: task:b would no longer wait for task:a (finished)\n");
  assert.equal(queueText(dir), before);
  assert.equal(rev(dir), revBefore);
  const dry = JSON.parse(await ok(dir, ["prune", "--dry-run", "--json"])) as { data: unknown };
  assert.deepEqual(dry.data, { dry_run: true, removed: [{ ref: "task:a", status: "consolidated" }], met: [{ ref: "task:b", on: "task:a" }] });
  const done = JSON.parse(await ok(dir, ["prune", "--json"])) as { data: unknown };
  assert.deepEqual(done.data, { dry_run: false, removed: [{ ref: "task:a", status: "consolidated" }], met: [{ ref: "task:b", on: "task:a" }] });
  assert.equal(queueText(dir), HEAD + item("task:b", "-", 200, "-"));
});

test("prune without a queue writes none, and a stale revision refuses it", async (t) => {
  const dir = project(t, ["a"]);
  assert.equal(await ok(dir, ["prune"]), "queue: no finished task to take out\n");
  assert.equal(queueExists(dir), false);
  assert.equal(rev(dir), 0);
  write(dir, ".ai/runtime/queue", HEAD + item("task:a", "-", 100, "-"));
  task(dir, "a", { status: "consolidated" });
  await refused(dir, ["prune", "--revision", "5"], "queue: the clone changed since revision 5; read the queue again and retry");
});

test("prune takes a task whose workspace is gone out only where the workspace is seen", async (t) => {
  const dir = project(t, ["a"], HEAD + item("task:a", "-", 100, "-") + item("task:lost", "-", 200, "-"));
  assert.equal(await ok(dir, ["prune"]), "queue: task:lost removed (gone)\n");
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "-"));
  const bare = project(t, [], HEAD + item("task:lost", "-", 100, "-"));
  fs.rmSync(path.join(bare, ".ai/workspace"), { recursive: true, force: true });
  assert.equal(await ok(bare, ["prune"]), "queue: no finished task to take out\n");
});
