// What `--accept-commits` does not accept (core/install/upgrade.ts `judgeTips`, core/install/upgrade-accept.ts;
// convention-test-layers, layer 2): a sha that is no longer the branch's tip, and a change of Jig's own files, at any `agent.git`.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOn, carry, manifestText, merging, personCommit, refusal } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a sha that is no longer the tip is refused with the new list, at the person's own agent.git merge too", async (t) => {
  const { dir, gh } = merging(t, "merge");
  branchOn(dir, BRANCH);
  const shown = personCommit(dir, BRANCH);
  const later = personCommit(dir, BRANCH, { message: "one more", files: { "more.txt": "more\n" } });
  const { run, refusal } = await carry(dir, { gh, accept: shown });
  assert.equal(refusal?.code, "branch-has-other-commits");
  has(refusal?.message ?? "", `not at ${shown}`);
  has(refusal?.message ?? "", `jig upgrade --accept-commits ${later}`);
  assert.equal(run.u.d.pushed, false);
  assert.equal(gh.merges.length, 0);
});

test("a commit that changes Jig's own files cannot be accepted, at any agent.git, and no command offers to", async (t) => {
  const bundle = ".ai/scripts/jig.mjs";
  const made = (dir: string): string => {
    branchOn(dir, BRANCH, {
      files: { ".ai/manifest": manifestText(LABEL, "copy", [`abc ${bundle}`]), [bundle]: "// jig\n" },
    });
    return personCommit(dir, BRANCH, { message: "format everything", files: { [bundle]: "// jig, formatted\n" } });
  };
  const asked = merging(t, "pr");
  const tip = made(asked.dir);
  const plain = await carry(asked.dir, { gh: asked.gh });
  assert.equal(plain.refusal?.code, "branch-has-other-commits");
  has(plain.refusal?.message ?? "", "Jig's own files");
  has(plain.refusal?.message ?? "", bundle);
  lacks(plain.refusal?.message ?? "", "--accept-commits");

  const granted = merging(t, "merge");
  const other = made(granted.dir);
  const j = await carry(granted.dir, { gh: granted.gh, accept: other });
  assert.equal(j.refusal?.code, "branch-has-other-commits");
  has(j.refusal?.message ?? "", bundle);
  assert.equal(granted.gh.merges.length, 0);
  assert.equal(asked.gh.merges.length, 0);
  assert.equal(git(asked.remote, "rev-parse", BRANCH).trim(), tip);
});
