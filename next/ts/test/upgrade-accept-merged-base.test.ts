// A change of a Jig file that the base brought into the upgrade's branch, with a later run of Jig on top of the merge
// (core/install/upgrade-accept.ts `alteredJigFiles`, upgrade.ts `alteredWords`; convention-test-layers, layer 2).
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOn, carry, manifestText, merging, personCommit } from "./upgrade-kit.ts";

const BUNDLE = ".ai/scripts/jig";
const OTHER = ".ai/templates/AGENTS.md";
const listing = (...paths: string[]): string => manifestText(LABEL, "copy", paths.map((p) => `abc ${p}`));

test("the base's change of a Jig file, merged before a later run, is refused without advice to put it back", async (t) => {
  const { dir, gh } = merging(t, "pr");
  personCommit(dir, "main", { message: "jig on main", files: { ".ai/manifest": manifestText(FROM, "copy", [`abc ${BUNDLE}`]), [BUNDLE]: "old\n" } });
  branchOn(dir, BRANCH, { files: { ".ai/manifest": listing(BUNDLE), [BUNDLE]: "jig\n" } });
  personCommit(dir, "main", { message: "a fix of jig on main", files: { [BUNDLE]: "fixed on main\n" } });
  personCommit(dir, BRANCH, { message: "merge main", files: { [BUNDLE]: "fixed on main\n" }, merge: "main" });
  const tip = personCommit(dir, BRANCH, { message: `Upgrade Jig ${LABEL} -> ${LABEL}`, files: { ".ai/manifest": listing(BUNDLE, OTHER), [OTHER]: "placed\n" } });
  const { refusal } = await carry(dir, { gh, accept: tip });
  assert.equal(refusal?.code, "branch-has-other-commits");
  const said = refusal?.message ?? "";
  has(said, `main changed ${BUNDLE}`);
  lacks(said, "git checkout");
  assert.equal(gh.merges.length, 0);
});
