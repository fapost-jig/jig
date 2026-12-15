// `jig task abandon`, in its text form and under `--json`: what an abandon records in the state, where it says why, what
// follows it in the roadmap of a linked spec, the refusals with their codes, and the revision it claims. Moved from
// tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261029-an-abandoned-task-says-why-and-its-
// roadmap-item-follows, adr-20261027-a-task-nobody-finished-is-archived-not-purged (an archived task changes status only by
// unarchive) and conventions/json-output.md (one envelope, one claim against the revision the caller read).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, localConfig, ok, readFile, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";
import { ITEM, codeOf, dataOf, filed, linkSpec, noTmp, revisionOf, taskObject } from "./task-archive-helpers.ts";

const TODAY = "2026-11-27";

// --- text form -----------------------------------------------------------------------------------------------------------

test("an abandon sets the status and the day, records the reason and the move, and prints where to file a move that is not there", async (t) => {
  const dir = await filed(t, "T-1");
  let r = await jigTask(dir, ["abandon", "T-1", "--reason", "lives in monitoring", "--moved-to", "../monitoring#sentry-errors"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("task abandon: T-1 abandoned, moved to ../monitoring#sentry-errors"), r.out);
  // Nothing is there in the fixture: the command that files it is printed.
  assert.ok(r.out.includes("file it there yourself: (cd ../monitoring && jig task new sentry-errors)"), r.out);
  assert.equal(stateValue(dir, "T-1", "status"), "abandoned");
  assert.equal(stateValue(dir, "T-1", "abandoned_reason"), "lives in monitoring");
  assert.equal(stateValue(dir, "T-1", "moved_to"), "../monitoring#sentry-errors");
  assert.equal(stateValue(dir, "T-1", "abandoned_at"), TODAY);

  // A second abandon refines the record; a move not repeated is a move no more.
  r = await jigTask(dir, ["abandon", "T-1", "--reason", "not needed"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "abandoned_reason"), "not needed");
  assert.doesNotMatch(state(dir, "T-1"), /moved_to:/);

  // No reason, no move: the status alone.
  await ok(dir, ["task", "new", "T-2"]);
  assert.equal((await jigTask(dir, ["abandon", "T-2"])).code, 0);
  assert.equal(stateValue(dir, "T-2", "status"), "abandoned");
});

test("an abandon refuses a bad reference, an empty reason and an unknown argument, and writes nothing", async (t) => {
  const dir = await filed(t, "T-1");
  const refuse = async (args: string[], message: string): Promise<void> => {
    const r = await jigTask(dir, ["abandon", "T-1", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok((r.err + r.out).includes(message), `${args.join(" ")}: ${r.err}${r.out}`);
  };
  await refuse(["--moved-to", "/abs/repo#x"], "task abandon: --moved-to /abs/repo#x: the repository path must be relative");
  await refuse(["--moved-to", "repo-without-hash"], "no # between the repository and the id");
  await refuse(["--reason", ""], "--reason must not be empty");
  await refuse(["--reason", " \t "], "--reason must not be empty");
  await refuse(["--bogus"], "task abandon: unknown argument: --bogus");
  assert.equal(stateValue(dir, "T-1", "status"), "active");
});

test("a task linked to a spec says why, task set is no way around it, and the abandon closes the roadmap item with the move", async (t) => {
  const dir = await filed(t, "T-1");
  linkSpec(dir);
  let r = await jigTask(dir, ["abandon", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task abandon: T-1 is linked to spec alpha; say why: jig task abandon T-1 --reason <text>"), r.err);
  r = await jigTask(dir, ["set", "T-1", "status", "abandoned"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task set: T-1 is linked to a spec; abandon it with jig task abandon T-1 --reason <text>"), r.err);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  r = await jigTask(dir, ["abandon", "T-1", "--reason", "superseded", "--moved-to", "packages/mon#spec/monitoring"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"), r.out);
  assert.ok(r.out.includes("add it to that spec yourself"), r.out);
  assert.equal(readFile(dir, ".ai/specs/alpha/roadmap.md").trimEnd(), `- [x] \`T-1\` — the thing — moved to packages/mon#spec/monitoring (${TODAY}): superseded`);
});

test("taking an abandoned task back loses the record of why, tells the person to reopen the roadmap item, and a task linking two specs is linked all the same", async (t) => {
  const dir = await filed(t, "T-1", "T-2");
  linkSpec(dir, ITEM, "Spec: .ai/specs/alpha/\n");
  assert.equal((await jigTask(dir, ["abandon", "T-1", "--reason", "later"])).code, 0);
  let r = await jigTask(dir, ["set", "T-1", "status", "active"]);
  assert.equal(r.code, 0, r.err);
  assert.ok((r.out + r.err).includes("reopen that item by hand"), r.out + r.err);
  assert.doesNotMatch(state(dir, "T-1"), /abandoned_reason:|abandoned_at:/);

  fs.appendFileSync(path.join(taskDir(dir, "T-2"), "task.md"), "Spec: .ai/specs/alpha/\nSpec: .ai/specs/beta/\n");
  r = await jigTask(dir, ["abandon", "T-2"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("say why"), r.err);
  const list = await jigTask(dir, ["list", "--json"]);
  assert.ok(list.out.includes('"command":"jig task abandon T-2 --reason <text>"'), list.out);
  r = await jigTask(dir, ["set", "T-1", "abandoned_reason", "x"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task set: key is not writable: abandoned_reason"), r.err);
});

// --- --json --------------------------------------------------------------------------------------------------------------

test("abandon --json answers with the task and what was recorded, the state the text form writes, key for key", async (t) => {
  const dir = await filed(t, "T-1", "T-2");
  const args = ["--reason", "lives in monitoring", "--moved-to", "../monitoring#sentry-errors"];
  // The note is the line the text form prints, word for word.
  const text = await jigTask(dir, ["abandon", "T-2", ...args]);
  const note = text.out.split("\n").find((l) => l.startsWith("moved: "));
  assert.ok(note !== undefined, `the text form printed no moved line: ${text.out}`);
  const r = await jigTask(dir, ["abandon", "T-1", ...args, "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(state(dir, "T-1"), state(dir, "T-2").replace(/^task_id: T-2/m, "task_id: T-1"));
  fs.rmSync(taskDir(dir, "T-2"), { recursive: true, force: true });
  assert.deepEqual(dataOf(r), {
    task: await taskObject(dir, "T-1"),
    abandon: { reason: "lives in monitoring", moved_to: "../monitoring#sentry-errors", note, spec: null },
  });
  assert.equal(stateValue(dir, "T-1", "status"), "abandoned");
  assert.equal(stateValue(dir, "T-1", "abandoned_at"), TODAY);
  noTmp(dir, "T-1");
});

test("abandon --json with no reason or move answers null for both, raises the revision by two, and a second abandon refines the record", async (t) => {
  const dir = await filed(t, "T-1", "T-2");
  const before = await revisionOf(dir);
  let r = await jigTask(dir, ["abandon", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"abandon":{"reason":null,"moved_to":null,"note":null,"spec":null}}'), r.out);
  assert.equal(await revisionOf(dir), before + 2, "an abandon must raise the revision by two");

  assert.equal((await jigTask(dir, ["abandon", "T-2", "--reason", "one", "--moved-to", "pkg/mon#t-9", "--json"])).code, 0);
  r = await jigTask(dir, ["abandon", "T-2", "--reason", "two", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"abandon":{"reason":"two","moved_to":null,'), r.out);
  assert.equal(stateValue(dir, "T-2", "abandoned_reason"), "two");
  assert.doesNotMatch(state(dir, "T-2"), /moved_to:/);
});

test("abandon --json of a task linked to a spec leaves the roadmap and the checkout alone: the item waits for the drop-item action", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  linkSpec(dir);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a spec");
  const head = git(dir, "rev-parse", "HEAD");
  const status = git(dir, "status", "--porcelain");
  let r = await jigTask(dir, ["abandon", "T-1", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "usage", r.out);
  assert.ok(r.out.includes("T-1 is linked to spec alpha; say why"), r.out);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  r = await jigTask(dir, ["abandon", "T-1", "--reason", "superseded", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"abandon":{"reason":"superseded","moved_to":null,"note":null,"spec":"alpha"}}'), r.out);
  assert.ok(!r.err.includes("spec drop"), r.err);
  assert.equal(readFile(dir, ".ai/specs/alpha/roadmap.md").trimEnd(), ITEM, "the roadmap was edited");
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "main");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "status", "--porcelain"), status);
  assert.equal(git(dir, "branch", "--list", "spec/*"), "", "a spec branch was cut");
  // What waits is the action's: `jig spec drop T-1 --json`, at a level that commits.
  localConfig(dir, "agent.git: commit");
  const list = await jigTask(dir, ["list", "--all", "--json"]);
  assert.ok(list.out.includes('"id":"drop-item","command":"jig spec drop T-1 --json","offered":true,"reason":null}'), list.out);
});

test("abandon --json takes the task out of the queue and says so on stderr, never on stdout", async (t) => {
  const dir = await filed(t, "T-1");
  await ok(dir, ["queue", "set", "T-1", "--priority", "1"]);
  const r = await jigTask(dir, ["abandon", "T-1", "--json"]);
  assert.equal(r.code, 0, r.err);
  dataOf(r);
  assert.ok(r.err.includes("task abandon: task:T-1 left the queue"), r.err);
});

test("abandon --json refusals carry their codes and write nothing; an archived task is unarchived first, in the text forms too", async (t) => {
  const dir = await filed(t, "T-1", "T-3");
  const before = state(dir, "T-1");
  const refuse = async (code: string, ...args: string[]): Promise<string> => {
    const r = await jigTask(dir, ["abandon", ...args, "--json"]);
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(codeOf(r), code, `${args.join(" ")}: ${r.out}`);
    return r.out;
  };
  await refuse("usage", "T-1", "--reason", "");
  assert.ok((await refuse("usage", "T-1", "--reason", "two\nlines")).includes("--reason must be a single line"));
  assert.ok((await refuse("usage", "T-1", "--moved-to", "/abs/repo#x")).includes("the repository path must be relative"));
  await refuse("usage", "T-1", "--moved-to", "repo-without-hash");
  await refuse("usage", "T-1", "--bogus");
  await refuse("usage", "T-1", "--reason");
  await refuse("usage", "T-1", "--revision", "08");
  await refuse("usage");
  await refuse("usage", "bad!id");
  await refuse("not-found", "NOPE");
  assert.equal(state(dir, "T-1"), before, "a refused abandon changed the state");
  noTmp(dir, "T-1");

  // An archived task changes status only by unarchive.
  await ok(dir, ["task", "archive", "T-3"]);
  assert.ok((await refuse("wrong-status", "T-3")).includes("task T-3 is archived; run jig task unarchive T-3 first"));
  assert.equal(stateValue(dir, "T-3", "status"), "archived");
  // The text forms say it with the command's own name in front.
  let r = await jigTask(dir, ["abandon", "T-3"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task abandon: task T-3 is archived; run jig task unarchive T-3 first"), r.err);
  r = await jigTask(dir, ["set", "T-3", "status", "abandoned"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task set: task T-3 is archived; run jig task unarchive T-3 first"), r.err);
});

test("abandon --json against a stale revision writes nothing and moves nothing; the text form says the clone changed", async (t) => {
  const dir = await filed(t, "T-1");
  const now = await revisionOf(dir);
  const old = String(now + 7);
  const before = state(dir, "T-1");
  const r = await jigTask(dir, ["abandon", "T-1", "--reason", "why", "--revision", old, "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "stale-revision", r.out);
  assert.equal(state(dir, "T-1"), before, "a refused abandon changed the state");
  assert.equal(await revisionOf(dir), now, "a refused abandon moved the revision");
  noTmp(dir, "T-1");

  const text = await jigTask(dir, ["abandon", "T-1", "--reason", "why", "--revision", old]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes(`the clone changed since revision ${old}`), text.err);
  assert.equal(stateValue(dir, "T-1", "status"), "active");
  const good = await jigTask(dir, ["abandon", "T-1", "--reason", "why", "--revision", String(await revisionOf(dir))]);
  assert.equal(good.code, 0, good.err);
  assert.ok(good.out.includes("task abandon: T-1 abandoned"), good.out);
});
