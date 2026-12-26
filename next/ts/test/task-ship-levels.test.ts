// What `jig task ship` does with a draft at `agent.git: merge` on GitHub: a pull request already open is made a draft, or made ready
// and merged; an unfinished task ships as a draft; a draft is never merged; and the merge is left to the human when there is no
// forge. The level `pr` is ship-send.test.ts, the refusal of a blocking finding and of a stale review task-signoff and
// receipt-gates-ship (.test.ts). Moved from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3); the forge is the fake of
// task-prdo-helpers.ts. The behaviour rests on adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci (the merge level) and
// ADR-0030 (the knowledge decision).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";

/** The project of `mship_setup github` at `level`: the base flow, GitHub, the route done, a change staged. */
const setup = (t: { after(fn: () => void): void }, level = "merge"): Promise<Ship> => shipSetup(t, level, "");

const OPEN = "https://github.com/example/example/pull/7";

test("a draft ship of a pull request already open makes it a draft and replaces its body, and is never merged", async (t) => {
  // With --body-file the body is that file.
  let s = await setup(t);
  s.stub.existing = OPEN;
  fs.writeFileSync(path.join(s.dir, "notes.txt"), "Not finished: the repair limit\n");
  let r = await s.run(...SHIP, "--draft", "--body-file", "notes.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.stub.readyArgv, `${OPEN}\n--undo\n`);
  assert.ok((s.stub.editArgv ?? "").includes("--body-file"), s.stub.editArgv);
  assert.ok((s.stub.editArgv ?? "").startsWith(`${OPEN}\n`), s.stub.editArgv);
  assert.equal(s.stub.editBody, "Not finished: the repair limit\n");
  assert.ok(r.out.includes(`pr ${OPEN} (already open)`), r.out);
  assert.ok(r.out.includes(`${OPEN} is now a draft`), r.out);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  // Without it the body is the message's lines after the subject.
  s = await setup(t);
  s.stub.existing = OPEN;
  r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.readyArgv, `${OPEN}\n--undo\n`);
  assert.equal(s.stub.editBody, "\nBody line one.\nBody line two.\n");
  assert.equal(s.stub.mergeArgv, undefined);

  // A blank body leaves the description as it stands.
  s = await setup(t);
  s.stub.existing = OPEN;
  fs.writeFileSync(path.join(s.dir, "blank.txt"), "  \n\n");
  r = await s.run(...SHIP, "--draft", "--body-file", "blank.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.readyArgv, `${OPEN}\n--undo\n`);
  assert.equal(s.stub.editArgv, undefined);
  assert.ok(r.out.includes(`${OPEN} is now a draft`), r.out);
  assert.ok(!r.out.includes("body replaced"), r.out);
});

test("a ship of a pull request open as a draft makes it ready, replaces its body first, and then merges", async (t) => {
  // With --body-file the body is that file.
  let s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.draft = "true";
  fs.writeFileSync(path.join(s.dir, "notes.txt"), "Finished: the repair limit\n");
  let r = await s.run(...SHIP, "--body-file", "notes.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.createArgv, undefined);
  assert.equal(s.stub.editBody, "Finished: the repair limit\n");
  assert.equal(s.stub.readyArgv, `${OPEN}\n`);
  const calls = s.calls();
  assert.ok(calls.indexOf("pr edit") >= 0 && calls.indexOf("pr edit") < calls.indexOf("pr ready"), calls);
  assert.ok(r.out.includes(`${OPEN} is ready for review now, its body replaced`), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);
  assert.ok(r.out.includes(`merged ${OPEN}`), r.out);

  // Without it the body is the message's lines after the subject.
  s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.draft = "true";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.editBody, "\nBody line one.\nBody line two.\n");
  assert.equal(s.stub.readyArgv, `${OPEN}\n`);
  assert.notEqual(s.stub.mergeArgv, undefined);

  // A blank body leaves the description as it stands.
  s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.draft = "true";
  fs.writeFileSync(path.join(s.dir, "blank.txt"), "  \n\n");
  r = await s.run(...SHIP, "--body-file", "blank.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.editArgv, undefined);
  assert.equal(s.stub.readyArgv, `${OPEN}\n`);
  assert.ok(r.out.includes(`${OPEN} is ready for review now`), r.out);
  assert.ok(!r.out.includes("body replaced"), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);
  assert.ok(r.out.includes(`merged ${OPEN}`), r.out);
});

test("a ship that cannot make a draft pull request ready dies with the forge's answer and merges nothing", async (t) => {
  let s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.draft = "true";
  s.stub.readyRc = 1;
  let r = await s.run(...SHIP);
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.all.includes("gh pr ready failed"), r.all);
  assert.ok(r.all.includes(OPEN), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.ok(!r.out.includes("merged "), r.out);

  // A body the forge refuses leaves the pull request a draft: it is not made ready.
  s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.draft = "true";
  s.stub.editRc = 1;
  r = await s.run(...SHIP);
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.all.includes("gh pr edit failed"), r.all);
  assert.equal(s.stub.readyArgv, undefined);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.ok(!r.out.includes("merged "), r.out);
});

test("a draft ship that cannot make the open pull request a draft dies and does not say the pull request is never merged", async (t) => {
  const s = await setup(t);
  s.stub.existing = OPEN;
  s.stub.readyRc = 1;
  const r = await s.run(...SHIP, "--draft");
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.all.includes("gh pr ready --undo failed"), r.all);
  assert.ok(r.all.includes(OPEN), r.all);
  assert.ok(!r.all.includes("not merged: a draft pull request is never merged"), r.all);
  assert.equal(s.stub.editArgv, undefined);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a draft ships an unfinished task with the finding that stopped its run, and is never merged", async (t) => {
  // Repairs ran out: the finding that stopped the run is still open and no knowledge decision was made.
  const s = await setup(t);
  const state = path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state");
  fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  await s.ok("task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "still broken");
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("at merge with no forge the pull request and the merge are the human's", async (t) => {
  const s = await setup(t);
  s.cfg("forge", "none");
  s.git("add", ".ai/config.yaml");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("no forge available; the pull request is the human's"), r.out);
  assert.ok(r.out.includes("not merged: no forge available; the merge is the human's"), r.out);
});
