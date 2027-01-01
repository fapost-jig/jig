// A Jig file that the base changed after Jig cut its commit, and that the branch holds as neither side has it
// (core/install/upgrade-accept.ts `canPutBack`; convention-test-layers, layer 2): putting Jig's version back would undo the
// base's change, so no refusal asks for it, with a later run of Jig on the branch or without.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { AGAIN, BUNDLE, PLACED, cut } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

for (const again of [true, false]) {
  test(`no putting back of a Jig file the base changed and the branch mixed${again ? ", after a later run" : ""}`, async (t) => {
    const { dir, gh } = merging(t, "pr");
    const h = cut().commit("main", "the base's fix", { [BUNDLE]: "jig, fixed\n" }).mergeIn(BRANCH, "main", "Merge main", { [BUNDLE]: "jig\nfixed\n" });
    (again ? h.commit(BRANCH, AGAIN, PLACED) : h).apply(dir);
    const { refusal } = await carry(dir, { gh, accept: git(dir, "rev-parse", BRANCH).trim() });
    const said = refusal?.message ?? "";
    has(said, `It changes Jig's own files, which cannot be accepted: ${BUNDLE}.`);
    has(said, "eview and merge the branch yourself.");
    lacks(said, "git checkout");
    lacks(said, "back as ");
  });
}
