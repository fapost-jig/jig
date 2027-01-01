// What `status ready`, the knowledge decision and `task ship` refuse with (core/task/signoff.ts, set.ts, actions.ts): the
// blocking findings, then the route's records; a task filed before records were checked only warns; the keys that hold the
// evidence are not writable by hand.

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipGates } from "../src/core/task/actions.ts";
import { taskSet } from "../src/core/task/set.ts";
import { blockingMessage } from "../src/core/task/signoff.ts";
import { receiptRepo, setTask, stateValue } from "./receipt-kit.ts";
import { coreCtx, readFile, writeFile } from "./kit.ts";

const repo = receiptRepo({ cls: "T0" });
const LEDGER = ".ai/workspace/tasks/T-1/findings";
const ledger = (dir: string, ...rows: string[]): void => writeFile(dir, LEDGER, rows.map((r) => `${r}\t2026-11-27\t\t\t\n`).join(""));
const STATE = ".ai/workspace/tasks/T-1/state";
const set = (dir: string, key: string, value: string): void => {
  const lines = readFile(dir, STATE).split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`));
  writeFile(dir, STATE, [...lines, `${key}: ${value}`, ""].join("\n"));
};

test("one and several blocking findings are counted, named and given the ways out", () => {
  assert.equal(
    blockingMessage("T-1", ["F1 P1 open x:1"]),
    "1 blocking finding (F1 P1 open x:1); fix it and have a re-review close it (jig task finding set T-1 F1 closed), or dismiss it with the human's yes (jig task finding set T-1 F1 dismissed --reason <text>)",
  );
  assert.ok(blockingMessage("T-1", ["F1 P1 open x:1", "F2 P0 fixed -"]).startsWith("2 blocking findings (F1 P1 open x:1; F2 P0 fixed -); fix each and have a re-review close it (jig task finding set T-1 <F-id> closed)"));
});

test("ready and the knowledge decision refuse an open or fixed P0 or P1 and record nothing; closed and dismissed pass, a P2 does not block", async (t) => {
  const dir = await repo(t);
  for (const status of ["open", "fixed"]) {
    ledger(dir, `F1\tP1\t${status}\ta.sh:1\tbad`);
    assert.equal(await setTask(dir, "status", "ready"), `task set: ${blockingMessage("T-1", [`F1 P1 ${status} a.sh:1`])}`);
    assert.equal(stateValue(dir, "status"), "active");
    assert.match(await setTask(dir, "knowledge_consolidated", "true"), /^task set: 1 blocking finding/);
    assert.equal(stateValue(dir, "knowledge_consolidated"), "false");
  }
  ledger(dir, "F1\tP1\tclosed\ta.sh:1\tx", "F2\tP0\tdismissed\t-\tx", "F3\tP2\topen\t-\tx");
  assert.equal(await setTask(dir, "status", "ready"), "");
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "");
  assert.equal(stateValue(dir, "knowledge_consolidated"), "true");
});

test("the ship gates refuse a finding planted after the knowledge decision, and a route whose verify sign-off was withdrawn", async (t) => {
  const dir = await repo(t);
  // The knowledge decision asks for verify's sign-off, which `status ready` is.
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "task set: the route of T-1 (T0) is missing: verify (not signed off: jig verify, then jig task set T-1 status ready)");
  assert.equal(await setTask(dir, "status", "ready"), "");
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "");
  assert.equal(await shipGates(coreCtx(dir), "T-1"), "");

  ledger(dir, "F1\tP0\topen\t-\tx");
  assert.equal(await shipGates(coreCtx(dir), "T-1"), `task ship: ${blockingMessage("T-1", ["F1 P0 open -"])}`);

  ledger(dir);
  assert.equal(await setTask(dir, "status", "active"), "");
  assert.equal(await shipGates(coreCtx(dir), "T-1"), "task ship: the route of T-1 (T0) is missing: verify (not signed off: jig verify, then jig task set T-1 status ready)");
});

test("a route with a missing record refuses the sign-off, and a task filed before the check passes with a warning", async (t) => {
  const dir = await repo(t);
  set(dir, "class", "T2");
  assert.equal(await setTask(dir, "status", "ready"), "task set: the route of T-1 (T2) is missing: review (no review receipt: jig task receipt T-1 --stage review)");
  assert.equal(stateValue(dir, "status"), "active");

  set(dir, "route_evidence", "none");
  let said = "";
  await taskSet(coreCtx(dir), ["T-1", "status", "ready"], (s) => (said += s));
  assert.equal(stateValue(dir, "status"), "ready");
  // The red-first gate warns after it, about a table this task has none of.
  assert.equal(said.split("\n")[0], "jig: warning: task set: T-1 was filed before route evidence was checked, so this passes without: review (no review receipt: jig task receipt T-1 --stage review)");
});

test("the keys that hold the evidence are not writable by hand", async (t) => {
  const dir = await repo(t);
  const before = readFile(dir, STATE);
  for (const key of ["route_evidence", "class_lowered_from", "class_lowered_reason"]) {
    assert.equal(await setTask(dir, key, "x"), `task set: key is not writable: ${key}`);
  }
  assert.equal(readFile(dir, STATE), before);
});
