// A later commit under the subject of the one that cut the branch is a person's (core/install/upgrade-accept.ts
// `branchCommits`, `alteredJigFiles`; convention-test-layers, layer 2): listed, or refused where it changes Jig's files.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOn, carry, manifestText, merging, personCommit } from "./upgrade-kit.ts";

const BUNDLE = ".ai/scripts/jig";
const listing = manifestText(LABEL, "copy", [`abc ${BUNDLE}`]);
const subject = `Upgrade Jig ${FROM} -> ${LABEL}`;
const made = (body: string): Record<string, string> => ({ ".ai/manifest": listing, [BUNDLE]: body });

test("a later commit under the first one's subject is not taken for Jig's: a changed Jig file refuses it, AGENTS.md lists it", async (t) => {
  const changed = merging(t, "pr");
  branchOn(changed.dir, BRANCH, { files: made("jig\n") });
  personCommit(changed.dir, BRANCH, { message: subject, files: made("jig, formatted\n") });
  const c = await carry(changed.dir, { gh: changed.gh });
  assert.equal(c.refusal?.code, "branch-has-other-commits");
  has(c.refusal?.message ?? "", BUNDLE);
  assert.equal(changed.gh.merges.length, 0);

  const agents = merging(t, "pr");
  branchOn(agents.dir, BRANCH);
  const copy = personCommit(agents.dir, BRANCH, { message: subject, files: { "AGENTS.md": "new rules\n" } });
  const a = await carry(agents.dir, { gh: agents.gh });
  assert.equal(a.refusal?.code, "branch-has-other-commits");
  has(a.refusal?.message ?? "", copy.slice(0, 12));
  has(a.refusal?.message ?? "", "AGENTS.md");
  assert.equal(agents.gh.merges.length, 0);
});
