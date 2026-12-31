// Two commits that read as Jig's upgrade and disagree on Jig's files (core/install/upgrade.ts `judgeTips`,
// core/install/upgrade-accept.ts `alteredJigFiles`; convention-test-layers, layer 2): refused, whatever the order.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, lacks } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, carry, manifestText, merging } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const BUNDLE = ".ai/scripts/jig";
const listing = manifestText(LABEL, "copy", [`abc ${BUNDLE}`]);
const subject = `Upgrade Jig ${FROM} -> ${LABEL}`;
const made = (body: string): Record<string, string> => ({ ".ai/manifest": listing, [BUNDLE]: body });

test("two commits of Jig's that disagree on Jig's files are refused in either order of the merge's parents", async (t) => {
  for (const order of [
    ["original", "altered"],
    ["altered", "original"],
  ] as const) {
    const { dir, gh } = merging(t, "pr");
    new Hist("none")
      .exists("main")
      .commit("original", subject, made("jig\n"), { from: "main" })
      .commit("altered", subject, made("jig, formatted\n"), { from: "main" })
      .commit(BRANCH, "pull them together", { ".ai/manifest": listing, [BUNDLE]: "jig, formatted\n" }, { from: order[0], merge: [order[1]] })
      .apply(dir);
    const tip = git(dir, "rev-parse", BRANCH).trim();
    const { refusal } = await carry(dir, { gh, accept: tip });
    assert.equal(refusal?.code, "branch-has-other-commits", order.join());
    has(refusal?.message ?? "", git(dir, "rev-parse", "original").trim().slice(0, 12));
    lacks(refusal?.message ?? "", "--accept-commits");
    assert.equal(gh.merges.length, 0);
  }
});
