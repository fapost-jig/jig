// What Jig's own files may differ by (core/install/upgrade.ts `judgeTips`, `alteredWords`; convention-test-layers, layer 2):
// a later run of Jig on the branch is carried on and named; a change the base made and the branch merged is not to be undone.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOn, carry, manifestText, merging, personCommit } from "./upgrade-kit.ts";

const BUNDLE = ".ai/scripts/jig";
const listing = manifestText(LABEL, "copy", [`abc ${BUNDLE}`]);
const subject = `Upgrade Jig ${FROM} -> ${LABEL}`;
const made = (body: string): Record<string, string> => ({ ".ai/manifest": listing, [BUNDLE]: body });

test("a later run of Jig on the branch is carried on, and named", async (t) => {
  const { dir, gh } = merging(t, "merge");
  branchOn(dir, BRANCH, { files: made("jig\n") });
  const again = personCommit(dir, BRANCH, { message: `Upgrade Jig ${LABEL} -> ${LABEL}`, files: { ".ai/manifest": manifestText(LABEL, "copy", [`abd ${BUNDLE}`]), [BUNDLE]: "jig two\n" } });
  const { run, refusal } = await carry(dir, { gh });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(run.u.d.merged, true);
  has(run.out(), again.slice(0, 12));
});

test("a merge that brings the base's change of a Jig file is not answered with advice to put it back", async (t) => {
  const { dir, gh } = merging(t, "pr");
  personCommit(dir, "main", { message: "jig on main", files: { ".ai/manifest": manifestText(FROM, "copy", [`abc ${BUNDLE}`]), [BUNDLE]: "old\n" } });
  branchOn(dir, BRANCH, { files: made("jig\n") });
  personCommit(dir, "main", { message: "a fix of jig on main", files: { [BUNDLE]: "fixed on main\n" } });
  personCommit(dir, BRANCH, { message: "merge main", files: { [BUNDLE]: "fixed on main\n" }, merge: "main" });
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  has(said, `main changed ${BUNDLE}`);
  lacks(said, "Put them back");
  assert.equal(gh.merges.length, 0);
});
