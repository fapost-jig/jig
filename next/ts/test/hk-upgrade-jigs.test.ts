// Which branch is an upgrade of Jig's that may be deleted (core/housekeeping/branches.ts): the version its name gives, the
// version its manifest records, and whether every commit on it is Jig's own upgrade. What the sweep does with the answer is
// in hk-upgrade-local.test.ts and hk-upgrade-dry.test.ts; a foreign file in Jig's own commit is held by branches-hooks.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchVersion, notJigs, versionAt } from "../src/core/housekeeping/branches.ts";
import { baseAt, scene, shaOf, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";
import { upgradeCommit } from "./upgrade-kit.ts";
import { coreCtx } from "./kit.ts";

const [OWN, MERGE, WIDE] = [upgradeName("1.5.0"), upgradeName("1.5.0-2"), upgradeName("1.5.0-3")];

const repo = scene("jigs", "push", (h) => {
  // Jig's own commit, then a person's on top.
  upgradeOn(h, OWN, "1.5.0");
  h.commit(OWN, "my own work", { "mine.txt": "mine\n" });
  // A merge of main into an upgrade, with Jig's subject and only the manifest changed against its first parent.
  upgradeOn(h, MERGE, "1.5.0");
  baseAt(h, "2.0.0");
  h.commit(MERGE, upgradeCommit("1.5.0").message, { ".ai/manifest": `${upgradeCommit("1.5.0").files[".ai/manifest"]}def .ai/scripts/more\n` }, { merge: ["main"] });
  // Jig's subject, its own manifest first, and a file of a person after it.
  h.commit(WIDE, upgradeCommit("1.5.0").message, { ...upgradeCommit("1.5.0").files, "stray.txt": "x\n" }, { from: "main" });
});

test("the version of an upgrade branch comes from its name, with or without the build label and the collision suffix", () => {
  const names: ReadonlyArray<readonly [string, string]> = [
    ["jig/upgrade-1.5.0", "1.5.0"],
    ["jig/upgrade-1.5.0-2", "1.5.0"],
    ["jig/upgrade-0.51.2+abc1234", "0.51.2"],
    ["jig/upgrade-0.51.2+abc1234.dirty", "0.51.2"],
    ["jig/upgrade-0.51.2+abc1234-2", "0.51.2"],
    ["jig/upgrade-+abc1234", ""],
    ["jig/upgrade-", ""],
    ["feature/x", ""],
  ];
  assert.deepEqual(
    names.map(([b]) => [b, branchVersion(b)]),
    names.map(([b, v]) => [b, v]),
  );
});

test("the version a ref records comes from its manifest, and a ref that is not there records none", async (t) => {
  const ctx = coreCtx(repo(t));
  assert.equal(await versionAt(ctx, `refs/heads/${OWN}`), "1.5.0");
  assert.equal(await versionAt(ctx, "refs/heads/main"), "2.0.0");
  assert.equal(await versionAt(ctx, "refs/heads/none"), "");
});

test("the commits of an upgrade branch are Jig's until the first one that is not, named whole", async (t) => {
  const dir = repo(t);
  const ask = (ref: string): Promise<{ ok: boolean; first: string }> => notJigs(coreCtx(dir), "refs/heads/main", ref, "1.5.0");
  assert.deepEqual(await ask(`refs/heads/${OWN}`), { ok: false, first: shaOf(dir, OWN) });
  assert.deepEqual(await ask(`refs/heads/${OWN}~1`), { ok: true, first: "" });
  // A range with no commit is not Jig's either, and names none.
  assert.deepEqual(await ask("refs/heads/main"), { ok: false, first: "" });
});

test("a merge commit and a commit with a file outside the manifest are not Jig's, even under Jig's subject", async (t) => {
  const dir = repo(t);
  for (const b of [MERGE, WIDE]) assert.deepEqual(await notJigs(coreCtx(dir), "refs/heads/main", `refs/heads/${b}`, "1.5.0"), { ok: false, first: shaOf(dir, b) });
});
