// Tips of an upgrade's branch that parted, with a person's change of a Jig file on origin (core/install/upgrade.ts
// `refuseCommits`; convention-test-layers, layer 2): that change is the reason, not the later run that is only here.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { AGAIN, BUNDLE, PLACED, cut } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

test("a person's change of a Jig file on origin is named before a later run that is only here", async (t) => {
  const { dir, gh } = merging(t, "pr");
  cut().commit("theirs", "reformat", { [BUNDLE]: "jig, formatted\n" }, { from: BRANCH }).commit(BRANCH, AGAIN, PLACED).unpushed(BRANCH).apply(dir);
  git(dir, "push", "-q", "origin", `theirs:refs/heads/${BRANCH}`);
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  has(said, `It changes Jig's own files, which cannot be accepted: ${BUNDLE}.`);
  has(said, "review and merge the branch yourself.");
  lacks(said, "git pull");
  // The branch here already holds the file as Jig's commit has it: putting it back would change nothing.
  lacks(said, "git checkout");
});

test("no command to put back a file that the later run only here has changed itself", async (t) => {
  const { dir, gh } = merging(t, "pr");
  cut().commit("theirs", "reformat", { [BUNDLE]: "jig, formatted\n" }, { from: BRANCH }).commit(BRANCH, AGAIN, { [BUNDLE]: "jig two\n" }).unpushed(BRANCH).apply(dir);
  git(dir, "push", "-q", "origin", `theirs:refs/heads/${BRANCH}`);
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  has(said, `It changes Jig's own files, which cannot be accepted: ${BUNDLE}.`);
  lacks(said, "git checkout");
});
