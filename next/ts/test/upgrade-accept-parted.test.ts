// An upgrade's branch whose tips here and on origin parted with a later run of Jig on one side only (core/install/upgrade.ts
// `judgeTips`, `refuseCommits`; convention-test-layers, layer 2): the reason is the parting. That the commands it names end
// merged is upgrade-accept-joined.test.ts.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { AGAIN, PLACED, cut } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

test("a later run of Jig only here and a person's commit only on origin are told as diverged, with the commands that join them", async (t) => {
  const { dir, gh } = merging(t, "pr");
  cut().commit("theirs", "mine", { "mine.txt": "mine\n" }, { from: BRANCH }).commit(BRANCH, AGAIN, PLACED).unpushed(BRANCH).apply(dir);
  git(dir, "push", "-q", "origin", `theirs:refs/heads/${BRANCH}`);
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  lacks(said, "Jig's own files");
  has(said, `git pull --no-rebase origin ${BRANCH}`);
  has(said, "Then run `jig upgrade` again");
});
