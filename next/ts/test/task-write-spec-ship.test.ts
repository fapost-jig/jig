// A P0 the finishing task of an epic got while `spec ship` was being checked stops it before `finish/<id>` is cut; and a
// finishing task that a run again would not find is said. The run on `finish/<id>` is task-write-spec-ship-again.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { finishingDeferral } from "../src/core/task/epic-audit.ts";
import { coreCtx, git } from "./kit.ts";
import { taskFile } from "./land-kit.ts";
import { NIT, P0, RECORDED, epic, finishing, specShipWhile } from "./task-write-epic-kit.ts";

test("spec ship refuses a P0 the finishing task got while the epic was being audited, before finish/x is cut", async (t) => {
  const dir = await epic(t);
  finishing(dir, "task/FIN");
  const head = git(dir, "rev-parse", "HEAD");
  const file = taskFile(dir, "findings", "FIN");
  const said = await specShipWhile(dir, () => fs.appendFileSync(file, P0));
  assert.match(said, RECORDED);
  assert.match(said, /git add/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), "task/FIN");
  assert.equal(git(dir, "for-each-ref", "refs/heads/finish/x"), "");
  assert.equal(fs.readFileSync(file, "utf8"), NIT + P0);
});

test("spec ship says so when the finishing task it found by its branch has no finishes_epic", async (t) => {
  const dir = await epic(t);
  finishing(dir, "task/FIN", {});
  let said = "";
  await finishingDeferral(coreCtx(dir), "task/FIN", (s) => (said += s), "epic/x");
  assert.match(said, /^jig: warning: spec ship: FIN has no `finishes_epic: epic\/x`, so a run again on finish\/<id> does not check its findings$/m);
});
