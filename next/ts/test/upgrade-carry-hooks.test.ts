// The manual steps a repeat that carries an upgrade on says again (core/install/upgrade.ts `unmerged`, `messageSteps`;
// convention-test-layers, layers 1 and 2): those of Jig's commit, the hooks' steps among them, as the first run listed them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { messageSteps, messageText } from "../src/core/install/upgrade.ts";
import { CODEX_APPROVAL_STEP } from "../src/core/install/hooks.ts";
import { BRANCH, FROM, LABEL, carry, manifestText, merging, messageFile } from "./upgrade-kit.ts";
import { git, writeFile } from "./kit.ts";

const STEPS = [CODEX_APPROVAL_STEP, "- Jig did not connect the check-on-edit hook in .codex/hooks.json (not plain JSON).\n  Add the lines yourself:\n\n  {\"hooks\": {}}"];

test("the steps of a commit message are read back as they were written, and none where it lists none", () => {
  assert.deepEqual(messageSteps(messageText(FROM, LABEL, "1 placed", STEPS, ["connected a hook"])), STEPS);
  assert.deepEqual(messageSteps(messageText(FROM, LABEL, "1 placed", [])), []);
  assert.deepEqual(messageSteps("Upgrade Jig 0.50.0 -> 9.9.9\n\n- not a step\n"), []);
});

test("a repeat says the steps of Jig's commit again", async (t) => {
  const { dir, gh } = merging(t, "pr");
  gh.checks = "fail\n";
  const message = messageFile(dir, messageText(FROM, LABEL, "1 placed", STEPS));
  git(dir, "checkout", "-q", "-b", BRANCH);
  writeFile(dir, ".ai/manifest", manifestText(LABEL, "copy", ["abc .ai/scripts/jig"]));
  git(dir, "add", ".ai/manifest");
  git(dir, "commit", "-q", "-F", message);
  git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  const { run, refusal } = await carry(dir, { gh });
  assert.equal(refusal, undefined, refusal?.message);
  assert.deepEqual(run.u.d.steps, STEPS);
});
