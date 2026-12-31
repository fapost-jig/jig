// The person's `agent.git: merge` covers their own commits, not two commits of Jig's upgrade that disagree on Jig's files
// (core/install/upgrade.ts `judgeTips`; convention-test-layers, layer 2): nobody said which of the two is to be merged.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, carry, manifestText, merging } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const BUNDLE = ".ai/scripts/jig";
const listing = manifestText(LABEL, "copy", [`abc ${BUNDLE}`]);
const subject = `Upgrade Jig ${FROM} -> ${LABEL}`;
const made = (body: string): Record<string, string> => ({ ".ai/manifest": listing, [BUNDLE]: body });

test("at agent.git merge without the flag, commits of Jig's that disagree are not merged", async (t) => {
  const { dir, gh } = merging(t, "merge");
  new Hist("none")
    .exists("main")
    .commit("original", subject, made("jig\n"), { from: "main" })
    .commit("altered", subject, made("jig, formatted\n"), { from: "main" })
    .commit(BRANCH, "pull them together", made("jig, formatted\n"), { from: "altered", merge: ["original"] })
    .apply(dir);
  const { refusal } = await carry(dir, { gh });
  assert.equal(refusal?.code, "branch-has-other-commits");
  has(refusal?.message ?? "", git(dir, "rev-parse", "original").trim().slice(0, 12));
  assert.equal(gh.merges.length, 0);
});
