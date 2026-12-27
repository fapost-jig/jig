// What `jig task ship` does to the findings that block nothing, phase by phase (convention-test-layers, layer 2;
// adr-20261217-only-p0-and-p1-block-a-ship): right before its commit it defers each open P2 and P3 and names them, and the commit and
// the pull request's body list every deferred finding. A refused ship and a draft defer nothing. The block's text on data is
// ship-decide.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet, taskFile } from "./land-kit.ts";
import { finding } from "./receipt-kit.ts";
import { commitPhase, leaveOut, prepared, refusedCommit, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const OPEN =
  finding("F1", "P2", "open", "src/a.sh:12", "the scrub path has no test") +
  finding("F2", "P3", "open", "-", "a nit") +
  finding("F3", "P2", "fixed", "src/b.sh", "already fixed") +
  finding("F4", "P3", "deferred", "src/c.sh", "set aside by the author");
const seed = (dir: string): void => fs.writeFileSync(taskFile(dir, "findings"), OPEN);
const ledger = (dir: string): string => fs.readFileSync(taskFile(dir, "findings"), "utf8");

test("a ship defers an open P2 and P3, names them, and lists every deferred finding in the commit and the body", async (t) => {
  const dir = await direct(t);
  seed(dir);
  writeFile(dir, "body.txt", "Body of the pull request.\n");
  localSet(dir, "agent.git", "pr");
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run, "--body-file", "body.txt");
  assert.equal(ledger(dir), OPEN, "nothing is deferred before the commit");
  await sh.commit(f, m);
  assert.ok(run.out().includes("task ship: deferred F1 F2\n"), run.out());
  assert.ok(run.out().includes("task ship: deferred findings named: 3\n"), run.out());
  assert.deepEqual(ledger(dir).split("\n").map((l) => l.split("\t")[2]), ["deferred", "deferred", "fixed", "deferred", undefined]);
  const block = "Deferred findings:\n- F1 P2 src/a.sh:12 — the scrub path has no test\n- F2 P3 - — a nit\n- F4 P3 src/c.sh — set aside by the author\n";
  assert.ok(git(dir, "log", "-1", "--format=%B").includes(block));
  assert.equal(fs.readFileSync(m.bodyFile, "utf8"), `Body of the pull request.\n\n${block}`);
});

test("a ship refused at its commit defers nothing, and neither does a draft", async (t) => {
  const dir = await direct(t);
  seed(dir);
  localSet(dir, "agent.git", "merge");
  leaveOut(dir);
  const { run, message } = await refusedCommit(t, dir);
  assert.match(message, /this commit would merge without these changes/);
  assert.ok(!run.out().includes("task ship: deferred F"), run.out());
  assert.equal(ledger(dir), OPEN);

  const draft = await commitPhase(t, dir, "--draft");
  assert.ok(!draft.out().includes("task ship: deferred F"), draft.out());
  assert.equal(ledger(dir), OPEN);
});
