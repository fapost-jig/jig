// The joins of a whole `jig task ship` and the metrics record (convention-test-layers, layer 2): a ship at the commit level leaves a
// line, the second a numbered one with the cause the first gives, and a ship refused before its commit leaves none. What each
// phase tells is ship-metrics-*.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readEventLines } from "../src/core/metrics/store.ts";
import { coreCtx, git } from "./kit.ts";
import { landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("a ship at the commit level leaves a ship line, the second a numbered one; a refusal before the commit leaves none", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "commit");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "tracked edit\n");
  localSet(dir, "agent.git", "merge");
  const refused = await shipRun(t, dir).ship();
  assert.equal(refused.rc, 1, refused.all);
  has(refused.err, "this commit would merge without these changes:");
  assert.deepEqual(readEventLines(coreCtx(dir), "ship"), []);

  git(dir, "checkout", "-q", "--", ".ai/config.yaml");
  localSet(dir, "agent.git", "commit");
  const first = await shipRun(t, dir).ship();
  assert.equal(first.rc, 0, first.all);
  const head = headOf(dir);
  fs.writeFileSync(path.join(dir, "more.txt"), "more\n");
  git(dir, "add", "more.txt");
  const second = await shipRun(t, dir).ship();
  assert.equal(second.rc, 0, second.all);
  const got = readEventLines(coreCtx(dir), "ship", "T-1");
  assert.deepEqual(
    got.map((l) => [l["n"], l["level"], l["draft"], l["outcome"], l["code"], l["pr_url"], l["cause"]]),
    [
      [1, "commit", false, "committed", null, null, null],
      [2, "commit", false, "committed", null, null, "unknown"],
    ],
  );
  assert.equal(got[0]?.["head"], head);
  assert.match(String(got[0]?.["from"]), /^\d{4}-\d\d-\d\dT/);
});
