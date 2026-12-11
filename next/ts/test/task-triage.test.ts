// A triage task closes as done: its close in one command without a class, the close action the listing offers for it, and the
// route it is asked for once it is classified or started. Moved from tests/task.t.sh and, for the one that only the 0.51.2
// replay held, from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20261029-a-ship-hands-open-findings-to-one-triage-task (the task's shape: `triage_of`, no class) as changed by
// adr-20261207-review-findings-are-decided-in-the-task (a ship files no triage task any more) and ADR-0030 (a close needs the
// knowledge decision; `consolidated` still implies it for every reader).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jigTask, ok, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";

/** `triage_filed <id> <source>`: <id> filed as `task ship` files a triage task: `triage_of` written into its state. */
async function triageFiled(dir: string, id: string, source: string): Promise<void> {
  await ok(dir, ["task", "new", id]);
  fs.appendFileSync(path.join(taskDir(dir, id), "state"), `triage_of: ${source}\n`);
}

const CLOSE_WORDS = "task set: status consolidated requires knowledge_consolidated true; record the knowledge decision first: jig task set T-2 knowledge_consolidated true";

test("a triage task closes as done in one command, with the knowledge decision and no class, and leaves the live list", async (t) => {
  // A ship no longer files a triage task (adr-20261207-review-findings-are-decided-in-the-task); one filed by an older Jig is still closed this way.
  const dir = taskProject(t);
  await triageFiled(dir, "T-1-findings", "T-1");
  const r = await jigTask(dir, ["set", "T-1-findings", "status", "consolidated"]);
  assert.equal(r.code, 0, r.err);
  const st = state(dir, "T-1-findings");
  assert.ok(st.includes("status: consolidated"), st);
  // The knowledge decision is recorded with the close: `consolidated` still implies it for every reader (ADR-0030).
  assert.ok(st.includes("knowledge_consolidated: true"), st);
  assert.doesNotMatch(st, /class:|abandoned/);
  // Finished, so hidden from the live list and listed as consolidated.
  assert.ok(!(await jigTask(dir, ["list"])).out.includes("T-1-findings"));
  const all = (await jigTask(dir, ["list", "--all"])).out;
  assert.ok(all.includes("T-1-findings") && all.includes("consolidated"), all);
});

test("a triage task records its knowledge decision without a class, and the listing offers its close; any other unclassified task is refused", async (t) => {
  const dir = taskProject(t);
  await triageFiled(dir, "T-1-findings", "T-1");
  await ok(dir, ["task", "new", "T-2"]);
  const list = await jigTask(dir, ["list", "--json"]);
  assert.ok(list.out.includes('"id":"close","command":"jig task set T-1-findings status consolidated","offered":true,"reason":null}'), list.out);
  assert.ok(list.out.includes(`"id":"close","command":"jig task set T-2 status consolidated","offered":false,"reason":"${CLOSE_WORDS}"}`), list.out);

  let r = await jigTask(dir, ["set", "T-1-findings", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 0, r.err);
  r = await jigTask(dir, ["set", "T-1-findings", "status", "consolidated"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1-findings", "status"), "consolidated");

  // Not a triage: still unclassified, so there is no route and no close.
  r = await jigTask(dir, ["set", "T-2", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task set: the route of T-2 () is missing: class (not classified, so there is no route: jig task set T-2 class Tn)"), r.err);
  r = await jigTask(dir, ["set", "T-2", "status", "consolidated"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(CLOSE_WORDS), r.err);
  assert.equal(stateValue(dir, "T-2", "knowledge_consolidated"), "false");
  assert.doesNotMatch(state(dir, "T-2"), /status: consolidated/);
});

test("a classified or started triage task is an ordinary task again: its route is asked for, and the close needs the knowledge decision first", async (t) => {
  const dir = taskProject(t);
  await triageFiled(dir, "T-1-findings", "T-1");
  await ok(dir, ["task", "set", "T-1-findings", "class", "T1"]);
  let r = await jigTask(dir, ["set", "T-1-findings", "status", "consolidated"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("requires knowledge_consolidated true"), r.err);
  r = await jigTask(dir, ["set", "T-1-findings", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("the route of T-1-findings (T1) is missing: verify"), r.err);

  await triageFiled(dir, "T-3-findings", "T-3");
  await jigTask(dir, ["start", "T-3-findings"]);
  assert.equal(stateValue(dir, "T-3-findings", "branch"), "task/T-3-findings");
  r = await jigTask(dir, ["set", "T-3-findings", "status", "consolidated"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("requires knowledge_consolidated true"), r.err);
  r = await jigTask(dir, ["set", "T-3-findings", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("class (not classified, so there is no route"), r.err);
});

