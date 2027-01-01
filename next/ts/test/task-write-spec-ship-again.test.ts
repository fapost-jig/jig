// A P0 the finishing task has on `finish/<id>` stops `spec ship` there, on every run again.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { git } from "./kit.ts";
import { taskFile } from "./land-kit.ts";
import { NIT, P0, RECORDED, epic, finishing, specShipWhile } from "./task-write-epic-kit.ts";
import { quiet } from "./task-write-kit.ts";

test("spec ship on finish/x refuses while the finishing task has a P0 open, and again on the next run", async (t) => {
  const dir = await epic(t);
  finishing(dir, "finish/x");
  const head = git(dir, "rev-parse", "HEAD");
  const file = taskFile(dir, "findings", "FIN");
  fs.appendFileSync(file, P0);
  for (let run = 0; run < 2; run++) assert.match(await specShipWhile(dir, quiet), RECORDED);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(fs.readFileSync(file, "utf8"), NIT + P0);
});
