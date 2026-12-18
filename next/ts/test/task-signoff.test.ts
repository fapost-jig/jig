// The completion gates of `jig task set <id> status ready` and `jig task set <id> knowledge_consolidated true` (and the
// refusals `task ship` makes before any push): the findings ledger, and the route evidence of
// adr-20261004-a-route-stage-is-proven-by-its-record (core/task/signoff.ts). Moved from tests/task.t.sh (task
// bash-tests-to-ts). The triage-task hand-over of open findings is not here: adr-20261207-review-findings-are-decided-in-the-task
// retired it, and adr-20261217-only-p0-and-p1-block-a-ship has a ship defer an open P2/P3 (see findings-deferred.test.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { design, git, jigTask, localConfig, ok, readFile, routeTask, state, stateValue, taskProject, writeFile } from "./task-helpers.ts";

const statePath = (id: string): string => `.ai/workspace/tasks/${id}/state`;

/** `route_t3_complete`: every record a T3 route leaves, in route order. */
async function t3Complete(dir: string): Promise<void> {
  design(dir);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
}

const finding = (dir: string, sev: string, where: string): Promise<string> =>
  ok(dir, ["task", "finding", "add", "T-1", "--severity", sev, "--where", where, "--summary", "x"]);

test("status ready refuses an open or fixed P1 with the way out, passes once it is closed, and an open P2 does not block", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "scripts/lib/task.sh:1374", "--summary", "bad flag"]);
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /1 blocking finding \(F1 P1 open scripts\/lib\/task\.sh:1374\)/);
  assert.match(r.err, /jig task finding set T-1 F1 closed/);
  assert.match(r.err, /jig task finding set T-1 F1 dismissed --reason <text>/);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  // A fixed P1 still blocks: only a re-review closes it.
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /1 blocking finding \(F1 P1 fixed scripts\/lib\/task\.sh:1374\)/);

  // Closed, it no longer blocks; what is left is the T2 route's own review receipt, not the ledger.
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "closed"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");

  // An open P2 does not block, and a task with no ledger at all is unchanged.
  const d2 = taskProject(t);
  await ok(d2, ["task", "new", "T-1", "--class", "T0"]);
  await finding(d2, "P2", "-");
  await ok(d2, ["task", "set", "T-1", "status", "ready"]);
  await ok(d2, ["task", "new", "T-2", "--class", "T0"]);
  await ok(d2, ["task", "set", "T-2", "status", "ready"]);
  await ok(d2, ["task", "set", "T-2", "knowledge_consolidated", "true"]);
  assert.equal(stateValue(d2, "T-2", "knowledge_consolidated"), "true");
});

test("knowledge_consolidated true refuses a planted P1 on a T2 task and passes a dismissed P0", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await finding(dir, "P1", "scripts/lib/task.sh:42");
  const r = await jigTask(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /blocking finding/);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "false");

  const d2 = taskProject(t);
  await ok(d2, ["task", "new", "T-1", "--class", "T0"]);
  await finding(d2, "P0", "-");
  await ok(d2, ["task", "finding", "set", "T-1", "F1", "dismissed", "--reason", "false positive, agreed with the human"]);
  await ok(d2, ["task", "set", "T-1", "status", "ready"]);
  await ok(d2, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(stateValue(d2, "T-1", "knowledge_consolidated"), "true");
});

test("task ship refuses a blocking finding planted after consolidation before it commits or pushes", async (t) => {
  const dir = await routeTask(t, "--class", "T0");
  localConfig(dir, "agent.git: pr");
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  await finding(dir, "P0", "-");
  writeFile(dir, "ship.txt", "ship change\n");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  const head = git(dir, "rev-parse", "HEAD");
  const r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /1 blocking finding \(F1 P0 open -\)/);
  // Refused before anything was committed or pushed.
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(stateValue(dir, "T-1", "pr_url"), undefined);
});

test("task ship re-checks the route and refuses a task whose verify sign-off was withdrawn, committing nothing", async (t) => {
  const dir = await routeTask(t, "--class", "T0");
  localConfig(dir, "agent.git: commit");
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  // Verify's sign-off withdrawn after the knowledge decision.
  await ok(dir, ["task", "set", "T-1", "status", "active"]);
  writeFile(dir, "ship.txt", "ship change\n");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  const head = git(dir, "rev-parse", "HEAD");
  const r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task ship: the route of T-1 \(T0\) is missing: verify \(not signed off/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
});

test("a T3 route is refused at ready for a missing gate, design, architecture review, or a design changed after approval", async (t) => {
  // No gate.
  let dir = await routeTask(t, "--class", "T3");
  design(dir);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: the route of T-1 \(T3\) is missing: human gate \(no approval recorded: jig task gate T-1 approved\)/);
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  // No design: both the design and the gate are named.
  dir = await routeTask(t, "--class", "T3");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /design \(no design\.md: jig task artifact write T-1 design\); human gate \(no approval recorded/);

  // No architecture review; a plain review receipt is not one.
  dir = await routeTask(t, "--class", "T3");
  design(dir);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /is missing: architecture review \(no architecture-review receipt: jig task receipt T-1 --stage architecture-review\)/);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /architecture review \(no architecture-review receipt/);

  // The design changed after its approval.
  dir = await routeTask(t, "--class", "T3");
  design(dir);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  fs.appendFileSync(`${dir}/.ai/workspace/tasks/T-1/design.md`, "changed after approval\n");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /human gate \(the design changed after its approval: take it back to the gate, then jig task gate T-1 approved\)/);
});

test("a complete T3 route passes ready and the knowledge decision; the receipt remembers every stage it was written for", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  await t3Complete(dir);
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out + r.err, /missing/);
  r = await jigTask(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "true");

  // A re-review under the other stage does not erase the architecture review.
  const d2 = await routeTask(t, "--class", "T3");
  await t3Complete(d2);
  await ok(d2, ["task", "receipt", "T-1", "--stage", "review"]);
  const receipt = readFile(d2, ".ai/workspace/tasks/T-1/receipt");
  assert.match(receipt, /^stage: review$/m);
  assert.match(receipt, /^stages: architecture-review,review$/m);
  await ok(d2, ["task", "set", "T-1", "status", "ready"]);

  // A receipt written before `stages:` existed counts its own stage.
  const d3 = await routeTask(t, "--class", "T3");
  await t3Complete(d3);
  const path = ".ai/workspace/tasks/T-1/receipt";
  writeFile(d3, path, readFile(d3, path).split("\n").filter((l) => !l.startsWith("stages:")).join("\n"));
  await ok(d3, ["task", "set", "T-1", "status", "ready"]);
});

test("lean keeps a T3 gate; an unattended self-approval counts as the gate", async (t) => {
  const dir = await routeTask(t, "--class", "T3", "--lean");
  design(dir);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /human gate \(no approval recorded/);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);

  const d2 = await routeTask(t, "--class", "T3");
  localConfig(d2, "autopilot.unattended: true");
  await ok(d2, ["task", "autopilot", "T-1", "start"]);
  design(d2);
  await ok(d2, ["task", "gate", "T-1", "approved", "--by", "agent"]);
  await ok(d2, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  r = await jigTask(d2, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
});

test("a T2 route needs a review receipt at ready, full and lean", async (t) => {
  const dir = await routeTask(t, "--class", "T2");
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: the route of T-1 \(T2\) is missing: review \(no review receipt: jig task receipt T-1 --stage review\)/);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);

  const lean = await routeTask(t, "--class", "T2", "--lean");
  r = await jigTask(lean, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /review \(no review receipt/);
  await ok(lean, ["task", "receipt", "T-1", "--stage", "review"]);
  await ok(lean, ["task", "set", "T-1", "status", "ready"]);
  await ok(lean, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
});

test("a T4 route names the spec and the alternatives, and passes once both exist and are approved and reviewed again", async (t) => {
  const dir = await routeTask(t, "--class", "T4");
  design(dir);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /specify \(no spec\.md: jig task artifact write T-1 spec\); alternatives \(no alternatives\.md: jig task artifact write T-1 alternatives\)/);
  writeFile(dir, ".ai/workspace/tasks/T-1/spec.md", "spec\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/alternatives.md", "alternatives\n");
  // The documents the gate pins changed: approve and review them again.
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
});

test("the knowledge decision asks for verify's sign-off, an unclassified task is refused, and a task filed before the check passes with a warning", async (t) => {
  let dir = await routeTask(t, "--class", "T0");
  let r = await jigTask(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: the route of T-1 \(T0\) is missing: verify \(not signed off: jig verify, then jig task set T-1 status ready\)/);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);

  dir = await routeTask(t);
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /is missing: class \(not classified, so there is no route: jig task set T-1 class Tn\)/);

  dir = await routeTask(t, "--class", "T3");
  writeFile(dir, statePath("T-1"), state(dir, "T-1").split("\n").filter((l) => !l.startsWith("route_evidence:")).join("\n"));
  r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: T-1 was filed before route evidence was checked, so this passes without: design \(no design\.md/);
  assert.match(r.err, /human gate \(no approval recorded/);
  assert.equal(stateValue(dir, "T-1", "status"), "ready");
});

test("task set refuses the route-evidence keys", async (t) => {
  const dir = await routeTask(t, "--class", "T1");
  for (const key of ["route_evidence", "class_lowered_from", "class_lowered_reason"]) {
    const r = await jigTask(dir, ["set", "T-1", key, "x"]);
    assert.equal(r.code, 1);
    assert.match(r.err, new RegExp(`not writable: ${key}`));
  }
});

const BUG_TABLE = "# plan\n\n## What can break\n\n| What can break | Test that shows it |\n|---|---|\n| the bug | `test/bug.test.txt` |\n";

test("a T2 hotfix reaches ready without a review receipt once it names its bug test; a full T2 and a lean T2 still need one", async (t) => {
  const dir = await routeTask(t, "--class", "T2", "--hotfix");
  writeFile(dir, "test/bug.test.txt", "bug\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", BUG_TABLE);
  // What jig verify --files records when a check passed on the bug test (red-first.test.ts runs it for real).
  const blob = git(dir, "hash-object", "test/bug.test.txt").trim();
  writeFile(dir, ".ai/workspace/tasks/T-1/red-first", `2026-12-17T00:00:00Z\tgreen\ttest/bug.test.txt\t${blob}\t-\talone\n`);
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);

  for (const extra of [[], ["--lean"]]) {
    const d = await routeTask(t, "--class", "T2", ...extra);
    writeFile(d, "test/bug.test.txt", "bug\n");
    writeFile(d, ".ai/workspace/tasks/T-1/plan.md", BUG_TABLE);
    const refused = await jigTask(d, ["set", "T-1", "status", "ready"]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /review \(no review receipt/);
  }
});
