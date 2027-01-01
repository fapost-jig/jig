// A dry run of the sweep names exactly the upgrade branches whose name, manifest and base agree, the one it would keep with a
// person's commit on it, and deletes and logs nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { baseAt, branches, scene, shaOf, sweep, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";

// A collision suffix still names its version; a manifest of another version than the name disagrees; a name as new as the
// base is not overtaken; a branch that is not Jig's is not looked at.
const [PLAIN, SECOND, MISMATCH, SAME, PERSON, OTHER] = [upgradeName("1.5.0"), upgradeName("1.5.0-2"), upgradeName("1.6.0"), upgradeName("2.0.0"), upgradeName("1.4.0"), "feature/x"];
const ALL = [PLAIN, SECOND, MISMATCH, SAME, PERSON, OTHER];

const repo = scene("dry", "push", (h) => {
  upgradeOn(h, PLAIN, "1.5.0");
  upgradeOn(h, SECOND, "1.5.0");
  upgradeOn(h, MISMATCH, "1.5.0");
  upgradeOn(h, SAME, "2.0.0");
  upgradeOn(h, OTHER, "1.5.0");
  upgradeOn(h, PERSON, "1.4.0");
  h.commit(PERSON, "my own work", { "mine.txt": "mine\n" });
  for (const b of ALL) h.unpushed(b);
  baseAt(h, "2.0.0");
});

test("only a branch whose name, manifest and base agree is named, and the dry run deletes and logs nothing", async (t) => {
  const dir = repo(t);
  const foreign = shaOf(dir, PERSON).slice(0, 7);
  const r = await sweep(dir, { dry: true });
  assert.deepEqual(r.out().split("\n"), [
    `housekeeping: kept branch ${PERSON}: superseded by Jig 2.0.0 on main, but commit ${foreign} on it is not Jig's upgrade; delete it yourself once nothing on it is needed`,
    `would delete superseded branch ${PLAIN}`,
    `would delete superseded branch ${SECOND}`,
    "",
  ]);
  assert.deepEqual(branches(dir), [OTHER, PERSON, PLAIN, SECOND, MISMATCH, SAME, "main"]);
  assert.equal(r.log(), "");
});
