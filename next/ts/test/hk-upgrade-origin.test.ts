// The sweep deletes origin's copies of superseded upgrade branches at agent.git push, in one push and with no pull request
// closed (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing): the right to close comes from agent.git, which
// `branchSweep` reads itself.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { URL, baseAt, branches, ghRules, scene, shaOf, sweep, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";

const [A, B, C] = [upgradeName("1.5.0"), upgradeName("1.6.0"), upgradeName("1.7.0")];

const repo = scene("origin", "push", (h) => {
  upgradeOn(h, A, "1.5.0");
  upgradeOn(h, B, "1.6.0");
  upgradeOn(h, C, "1.7.0");
  baseAt(h, "2.0.0");
});

test("at agent.git push two copies go on origin in one push, and the branch with an open pull request keeps origin's", async (t) => {
  const dir = repo(t);
  const remote = path.join(dir, "origin.git");
  const r = await sweep(dir, { rules: ghRules({ rows: [[C, "main", shaOf(dir, C), URL]] }) });

  for (const b of [A, B]) {
    assert.ok(r.out().includes(`housekeeping: deleted branch ${b} on origin\n`), r.out());
    assert.ok(r.log().includes(`branch=${b} where=origin action=delete`), r.log());
    assert.ok(r.log().includes(`branch=${b} where=local action=delete`), r.log());
  }
  assert.ok(r.out().includes(`housekeeping: kept branch ${C} on origin: its pull request ${URL} is open; closing it needs agent.git pr or above\n`), r.out());
  assert.equal(r.pushes().length, 1, r.pushes().join("\n"));
  assert.deepEqual(r.closes(), []);
  assert.deepEqual(branches(dir), ["main"]);
  assert.deepEqual(branches(remote).sort(), [C, "main"]);
});
