// A write and a new epic: edits a closed pull request turned down do not come back and the next one opens into the epic,
// while what still waits ships into the base it was written for (`jig writes ship`).

import assert from "node:assert/strict";
import { test } from "node:test";
import { writesShip } from "../src/core/owntree/writes.ts";
import { BRANCH, clone, waiting } from "./writes-kit.ts";

const EPIC = "epic/idea-x";

test("after a closed pull request and a new epic its edits do not come back, and the pull request goes into the epic", async (t) => {
  const c = clone(t);
  waiting(c, "Turned down");
  c.gh.over("CLOSED");
  c.openEpic();

  const w = await c.added("After the epic");

  assert.deepEqual([w.branch, w.base, w.commits], [`${BRANCH}-2`, EPIC, 1]);
  assert.ok(!c.roadmapAt(`${BRANCH}-2`).includes("Turned down"));
  assert.ok(c.roadmapAt(BRANCH).includes("Turned down"));
  const last = (c.gh.creates.at(-1) ?? []).join("\n");
  assert.ok(last.includes(`--base\n${EPIC}\n--head\n${BRANCH}-2`), last);
});

test("what still waits ships where it was going, although the spec has an epic now", async (t) => {
  const c = clone(t);
  waiting(c);
  c.gh.url = "";
  c.openEpic();

  const ctx = c.ctx();
  const out = await writesShip(async () => ctx, ["spec:idea-x"], true, () => {});

  assert.equal(JSON.parse(out).write.base, "main", out);
  assert.ok((c.gh.creates.at(-1) ?? []).join("\n").includes(`--base\nmain\n--head\n${BRANCH}`), out);
});
