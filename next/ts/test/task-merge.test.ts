// `jig task merge <from> --into <to> [--partial]` and what it leaves in the state, the documents and the listing: the copy of
// the documents, the record at both ends, the archive of an absorbed task, the partial merge, the refusals before anything is
// written, and the links it never follows. Moved from tests/task.t.sh and, for the rows that only the 0.51.2 replay held, from
// v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261027-an-absorbed-task-is-archived-with-
// its-receiver (the merge keys are written by the merge alone, an unarchive restores the source) and adr-20261027-a-task-
// nobody-finished-is-archived-not-purged.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./park-helpers.ts";
import { ok, jigTask, readFile, state, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const NO_LINKS = { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false };

/** `_tm_pair`: two live tasks with a document each; `from-1` has a goal and an analysis. */
async function pair(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "from-1", "--class", "T1", "--goal", "Do the from work"]);
  await ok(dir, ["task", "new", "to-1", "--class", "T1", "--goal", "Do the to work"]);
  writeFile(dir, ".ai/workspace/tasks/from-1/analysis.md", "analysis of from\n");
  return dir;
}

const doc = (dir: string, id: string, rel: string): string => path.join(taskDir(dir, id), ...rel.split("/"));
const has = (dir: string, id: string, rel: string): boolean => fs.existsSync(doc(dir, id, rel));
const merge = (dir: string, ...args: string[]): ReturnType<typeof jigTask> => jigTask(dir, ["merge", ...args]);

test("a whole merge copies the documents, names them in the receiver's task.md, records both ends and archives the source", async (t) => {
  const dir = await pair(t);
  const r = await merge(dir, "from-1", "--into", "to-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trimEnd(), "task merge: from-1 absorbed into to-1; from-1 is archived");
  assert.equal(fs.readFileSync(doc(dir, "to-1", "absorbed/from-1/analysis.md"), "utf8"), "analysis of from\n");
  assert.ok(has(dir, "to-1", "absorbed/from-1/task.md"));
  const brief = fs.readFileSync(doc(dir, "to-1", "task.md"), "utf8");
  for (const line of ["## Absorbed: from-1 (whole)", "Do the from work", "Its documents: absorbed/from-1/."]) assert.ok(brief.includes(line), line);
  assert.equal(stateValue(dir, "to-1", "absorbs"), "from-1");
  assert.equal(stateValue(dir, "from-1", "absorbed_into"), "to-1");
  assert.equal(stateValue(dir, "from-1", "status"), "archived");
  assert.equal(stateValue(dir, "from-1", "archived_reason"), "absorbed");
  assert.equal(stateValue(dir, "from-1", "archived_from"), "active");
  assert.equal(stateValue(dir, "to-1", "status"), "active");
});

test("a merge keeps what the absorbed task itself absorbed, and adds each absorbed task to the list once", async (t) => {
  const dir = await pair(t);
  await ok(dir, ["task", "new", "deep-1", "--goal", "Deep"]);
  await ok(dir, ["task", "new", "more-1"]);
  writeFile(dir, ".ai/workspace/tasks/deep-1/notes.md", "deep doc\n");
  await merge(dir, "deep-1", "--into", "from-1");
  await merge(dir, "from-1", "--into", "to-1");
  assert.ok(has(dir, "to-1", "absorbed/from-1/absorbed/deep-1/notes.md"));
  await merge(dir, "more-1", "--into", "to-1");
  assert.equal(stateValue(dir, "to-1", "absorbs"), "from-1,more-1");
  // The same task absorbed twice is on the list once.
  await ok(dir, ["task", "unarchive", "more-1"]);
  assert.equal((await merge(dir, "more-1", "--into", "to-1")).code, 0);
  assert.equal(stateValue(dir, "to-1", "absorbs"), "from-1,more-1");
});

test("a partial merge leaves the source live, records the link at both ends, and can be repeated with the documents refreshed", async (t) => {
  const dir = await pair(t);
  let r = await merge(dir, "from-1", "--into", "to-1", "--partial");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("to-1 takes part of from-1; from-1 stays open"), r.out);
  assert.equal(stateValue(dir, "from-1", "status"), "active");
  assert.equal(stateValue(dir, "from-1", "partly_in"), "to-1");
  assert.equal(stateValue(dir, "to-1", "absorbs_partly"), "from-1");
  assert.equal(stateValue(dir, "to-1", "absorbs"), undefined);
  assert.equal(stateValue(dir, "from-1", "absorbed_into"), undefined);
  assert.ok(has(dir, "to-1", "absorbed/from-1/analysis.md"));
  assert.ok(fs.readFileSync(doc(dir, "to-1", "task.md"), "utf8").includes("## Absorbed: from-1 (partly)"));
  assert.ok(fs.readFileSync(doc(dir, "from-1", "task.md"), "utf8").includes("## Partly in to-1"));

  writeFile(dir, ".ai/workspace/tasks/from-1/design.md", "more\n");
  r = await merge(dir, "from-1", "--into", "to-1", "--partial");
  assert.equal(r.code, 0, r.err);
  assert.ok(has(dir, "to-1", "absorbed/from-1/design.md"));
  assert.equal(stateValue(dir, "to-1", "absorbs_partly"), "from-1");
});

test("an abandoned source and a ready receiver are accepted, and the source remembers it was abandoned", async (t) => {
  const dir = await pair(t);
  await ok(dir, ["task", "abandon", "from-1"]);
  fixtureTask(dir, "ready-1", "", "ready");
  const r = await merge(dir, "from-1", "--into", "ready-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "from-1", "archived_from"), "abandoned");
});

test("the refusals of a merge are all before anything is written", async (t) => {
  const dir = await pair(t);
  fixtureTask(dir, "done-1", "", "consolidated");
  fixtureTask(dir, "gone-1", "", "abandoned");
  fixtureTask(dir, "old-1", "", "active");
  await ok(dir, ["task", "archive", "old-1"]);
  const refuse = async (args: string[], message: string): Promise<void> => {
    const r = await merge(dir, ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok((r.err + r.out).includes(message), `${args.join(" ")}: ${r.err}${r.out}`);
  };
  await refuse(["from-1", "--into", "from-1"], "a task cannot absorb itself");
  await refuse(["from-1", "--into", "done-1"], "task done-1 is consolidated; only a live task absorbs another");
  await refuse(["from-1", "--into", "old-1"], "task old-1 is archived");
  await refuse(["from-1", "--into", "gone-1"], "task gone-1 is abandoned");
  await refuse(["done-1", "--into", "to-1"], "task done-1 is consolidated; only an unfinished task is absorbed");
  await refuse(["old-1", "--into", "to-1"], "task old-1 is archived; only an unfinished task is absorbed");
  await refuse(["from-1"], "usage: jig task merge <from> --into <to> [--partial]");
  await refuse(["from-1", "--into"], "--into requires a value");
  await refuse(["from-1", "--into", "to-1", "--bogus"], "unknown argument: --bogus");
  await refuse([], "usage: jig task merge");
  await refuse(["nope", "--into", "to-1"], "nope");
  await refuse(["from-1", "--into", "nope"], "nope");
  // Nothing was written by any of the refusals.
  assert.equal(stateValue(dir, "from-1", "status"), "active");
  assert.equal(stateValue(dir, "to-1", "absorbs"), undefined);
  assert.ok(!has(dir, "to-1", "absorbed"));
});

test("a second whole merge of the same task refreshes the copy, and a leftover copy does not block a merge", async (t) => {
  const dir = await pair(t);
  await merge(dir, "from-1", "--into", "to-1");
  await ok(dir, ["task", "unarchive", "from-1"]);
  writeFile(dir, ".ai/workspace/tasks/from-1/analysis.md", "newer analysis\n");
  let r = await merge(dir, "from-1", "--into", "to-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "from-1", "status"), "archived");
  assert.equal(stateValue(dir, "from-1", "absorbed_into"), "to-1");
  assert.equal(stateValue(dir, "to-1", "absorbs"), "from-1");
  assert.equal(readFile(dir, ".ai/workspace/tasks/to-1/absorbed/from-1/analysis.md"), "newer analysis\n");

  // A copy left there by nothing the merge knows.
  const other = await pair(t);
  writeFile(other, ".ai/workspace/tasks/to-1/absorbed/from-1/analysis.md", "stale\n");
  r = await merge(other, "from-1", "--into", "to-1");
  assert.equal(r.code, 0, r.err);
  assert.equal(readFile(other, ".ai/workspace/tasks/to-1/absorbed/from-1/analysis.md"), "analysis of from\n");
  assert.equal(stateValue(other, "from-1", "status"), "archived");
});

test("a merge refuses when absorbed/ or absorbed/<from> in the receiver is a link, and writes nothing, not even the queue", NO_LINKS, async (t) => {
  for (const where of ["absorbed", "absorbed/from-1"]) {
    const dir = await pair(t);
    fixtureTask(dir, "dep-1", "", "active");
    await ok(dir, ["queue", "depend", "dep-1", "--on", "from-1", "--reason", "needs from"]);
    const queue = path.join(dir, ".ai", "runtime", "queue");
    const before = fs.readFileSync(queue, "utf8");
    const outside = path.join(dir, "outside-dir", "elsewhere");
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(path.dirname(doc(dir, "to-1", where)), { recursive: true });
    fs.symlinkSync(outside, doc(dir, "to-1", where));
    const r = await merge(dir, "from-1", "--into", "to-1");
    assert.equal(r.code, 1, where);
    assert.ok(r.err.includes("is a link; remove it first"), `${where}: ${r.err}`);
    assert.equal(stateValue(dir, "from-1", "status"), "active", where);
    assert.equal(stateValue(dir, "to-1", "absorbs"), undefined, where);
    assert.equal(fs.readFileSync(queue, "utf8"), before, `${where}: the queue changed`);
    assert.deepEqual(fs.readdirSync(outside), [], `${where}: something was written through the link`);
  }
});

test("a merge copies the source's own absorbed tree and leaves the links in it behind", NO_LINKS, async (t) => {
  const dir = await pair(t);
  writeFile(dir, ".ai/workspace/tasks/from-1/absorbed/old-1/analysis.md", "old doc\n");
  writeFile(dir, ".ai/workspace/tasks/from-1/absorbed/old-1/sub/deep.md", "deep\n");
  writeFile(dir, "outside-dir/outside/secret.md", "secret\n");
  const old = doc(dir, "from-1", "absorbed/old-1");
  fs.symlinkSync(path.join(dir, "outside-dir", "outside", "secret.md"), path.join(old, "link.md"));
  fs.symlinkSync(path.join(dir, "outside-dir", "outside"), path.join(old, "linkdir"));
  const r = await merge(dir, "from-1", "--into", "to-1");
  assert.equal(r.code, 0, r.err);
  const copy = doc(dir, "to-1", "absorbed/from-1/absorbed/old-1");
  assert.equal(fs.readFileSync(path.join(copy, "analysis.md"), "utf8"), "old doc\n");
  assert.equal(fs.readFileSync(path.join(copy, "sub", "deep.md"), "utf8"), "deep\n");
  for (const link of ["link.md", "linkdir"]) {
    assert.throws(() => fs.lstatSync(path.join(copy, link)), { code: "ENOENT" }, `a link was copied: ${link}`);
  }
});

// --- the merge keys and the listing --------------------------------------------------------------------------------------

test("task set refuses the merge keys: only a merge writes them", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "live-1", "", "active");
  for (const key of ["absorbed_into", "absorbs", "partly_in", "absorbs_partly"]) {
    const r = await jigTask(dir, ["set", "live-1", key, "x"]);
    assert.equal(r.code, 1, key);
    assert.ok(r.err.includes(`key is not writable: ${key}`), r.err);
  }
});

test("an unarchive after a whole merge restores the source and keeps the receiver's record of it", async (t) => {
  const dir = await pair(t);
  await merge(dir, "from-1", "--into", "to-1");
  await ok(dir, ["task", "unarchive", "from-1"]);
  assert.equal(stateValue(dir, "from-1", "status"), "active");
  assert.equal(stateValue(dir, "from-1", "absorbed_into"), undefined);
  assert.equal(stateValue(dir, "from-1", "archived_reason"), undefined);
  assert.equal(stateValue(dir, "to-1", "absorbs"), "from-1");
  assert.ok(!state(dir, "from-1").includes("archived_"));
});

test("the listing, text and JSON, names the merge links of both ends", async (t) => {
  const dir = await pair(t);
  await ok(dir, ["task", "new", "part-1"]);
  await ok(dir, ["task", "new", "more-1"]);
  await merge(dir, "from-1", "--into", "to-1");
  await merge(dir, "part-1", "--into", "to-1", "--partial");

  let r = await jigTask(dir, ["list", "--status", "archived"]);
  assert.ok(r.out.includes("from-1 class="), r.out);
  assert.ok(r.out.includes(" absorbed_into=to-1"), r.out);
  r = await jigTask(dir, ["list"]);
  for (const part of [" absorbs=from-1", " absorbs_partly=part-1", " partly_in=to-1"]) assert.ok(r.out.includes(part), `${part}: ${r.out}`);

  await merge(dir, "more-1", "--into", "to-1");
  r = await jigTask(dir, ["list", "--json", "--all"]);
  assert.equal(r.code, 0, r.err);
  for (const row of [
    '"absorbed_into":"to-1","absorbs":[],"absorbs_partly":[],"partly_in":[]',
    '"absorbed_into":null,"absorbs":["from-1","more-1"],"absorbs_partly":["part-1"],"partly_in":[]',
    '"absorbed_into":null,"absorbs":[],"absorbs_partly":[],"partly_in":["to-1"]',
  ]) {
    assert.ok(r.out.includes(row), `${row}: ${r.out}`);
  }
});
