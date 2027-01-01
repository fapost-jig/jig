// What keeps origin's copy of a superseded upgrade branch although the branch goes here: a forge that does not answer, and a
// commit of a person's that is only on origin. The forge is silent about the first branch alone: asked about the second it
// would say that no pull request is open, so only the commit keeps that one.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { baseAt, branches, ghRules, scene, shaOf, sweep, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";
import { personCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const [SILENT, PERSON] = [upgradeName("1.5.0"), upgradeName("1.6.0")];

const repo = scene(
  "origin-kept",
  "push",
  (h) => {
    upgradeOn(h, SILENT, "1.5.0");
    upgradeOn(h, PERSON, "1.6.0");
    baseAt(h, "2.0.0");
  },
  (dir) => {
    // A person's commit made in origin itself and fetched here: origin's copy is ahead of the local branch.
    personCommit(dir, PERSON, { where: "origin" });
    git(dir, "fetch", "-q", "origin");
  },
);

test("origin's copy stays when the forge does not answer for it, or a person's commit is on it", async (t) => {
  const dir = repo(t);
  const remote = path.join(dir, "origin.git");
  const foreign = shaOf(remote, PERSON).slice(0, 7);

  const r = await sweep(dir, { rules: ghRules({ failing: SILENT }) });

  assert.ok(r.out().includes(`housekeeping: deleted superseded branch ${SILENT} (was `), r.out());
  assert.ok(r.out().includes(`housekeeping: kept branch ${SILENT} on origin: the forge did not say whether a pull request is open on it\n`), r.out());
  assert.ok(r.out().includes(`housekeeping: kept branch ${PERSON} on origin: superseded by Jig 2.0.0 on main, but commit ${foreign} on it is not Jig's upgrade`), r.out());
  assert.deepEqual(branches(dir), ["main"]);
  assert.deepEqual(branches(remote).sort(), [SILENT, PERSON, "main"]);
  assert.deepEqual(r.pushes(), []);
});
