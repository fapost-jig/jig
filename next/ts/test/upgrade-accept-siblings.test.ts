// Two later runs of Jig made on one commit and merged, holding a Jig file differently (core/install/upgrade-accept.ts
// `alteredJigFiles`; convention-test-layers, layer 2): putting the file back as one has it would be refused by the other, so
// no command is named. adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, lacks } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, carry, manifestText, merging } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const BUNDLE = ".ai/scripts/jig";
const made = (body: string): Record<string, string> => ({ ".ai/manifest": manifestText(LABEL, "copy", [`abc ${BUNDLE}`]), [BUNDLE]: body });
const again = `Upgrade Jig ${LABEL} -> ${LABEL}`;

test("merged later runs of Jig that disagree are refused without a command to put the file back", async (t) => {
  const { dir, gh } = merging(t, "pr");
  new Hist("none")
    .exists("main")
    .commit("first", `Upgrade Jig ${FROM} -> ${LABEL}`, made("jig\n"), { from: "main" })
    .commit("two", again, made("jig two\n"), { from: "first" })
    .commit("three", again, made("jig three\n"), { from: "first" })
    .commit(BRANCH, "pull them together", made("jig three\n"), { from: "two", merge: ["three"] })
    .apply(dir);
  const { refusal } = await carry(dir, { gh, accept: git(dir, "rev-parse", BRANCH).trim() });
  assert.equal(refusal?.code, "branch-has-other-commits");
  has(refusal?.message ?? "", "review and merge the branch yourself");
  lacks(refusal?.message ?? "", "git checkout");
});
