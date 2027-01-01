// The sweep deletes a superseded upgrade branch here, and says so; one with a commit of a person, one the base has not
// overtaken and one checked out in a worktree stay (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { baseAt, branches, scene, shaOf, sweep, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";
import { localSet } from "./promote-kit.ts";
import { git } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const [PLAIN, PERSON, SAME, BUSY] = [upgradeName("1.5.0"), upgradeName("1.6.0"), upgradeName("2.0.0"), upgradeName("1.7.0")];

const repo = scene("local", "push", (h) => {
  upgradeOn(h, PLAIN, "1.5.0");
  upgradeOn(h, PERSON, "1.6.0");
  h.commit(PERSON, "my own work", { "mine.txt": "mine\n" });
  upgradeOn(h, SAME, "2.0.0");
  upgradeOn(h, BUSY, "1.7.0");
  for (const b of [PLAIN, PERSON, SAME, BUSY]) h.unpushed(b);
  baseAt(h, "2.0.0");
});

test("a superseded branch is deleted with its commit named, one with a person's commit is kept and named, and the log says so", async (t) => {
  const dir = repo(t);
  const wt = tmpDir(t);
  fs.rmSync(wt, { recursive: true, force: true });
  git(dir, "worktree", "add", "-q", wt, BUSY);
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  const tip = shaOf(dir, PLAIN).slice(0, 7);
  const foreign = shaOf(dir, PERSON).slice(0, 7);

  const r = await sweep(dir);

  assert.equal(
    r.out(),
    `housekeeping: deleted superseded branch ${PLAIN} (was ${tip}): main carries Jig 2.0.0\n` +
      `housekeeping: kept branch ${PERSON}: superseded by Jig 2.0.0 on main, but commit ${foreign} on it is not Jig's upgrade; delete it yourself once nothing on it is needed\n`,
  );
  assert.deepEqual(branches(dir), [PERSON, BUSY, SAME, "main"]);
  assert.ok(r.log().includes(`branch=${PLAIN} where=local action=delete`), r.log());
  assert.ok(r.log().includes(`branch=${PERSON} where=local action=keep`), r.log());
});

test("with git.delete_merged_branches off nothing is deleted and nothing is said", async (t) => {
  const dir = repo(t);
  localSet(dir, "git.delete_merged_branches", "false");
  const r = await sweep(dir);
  assert.equal(r.out(), "");
  assert.deepEqual(branches(dir), [PLAIN, PERSON, BUSY, SAME, "main"]);
});
