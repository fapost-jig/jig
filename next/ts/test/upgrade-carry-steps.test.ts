// What a repeat that carries an upgrade on says again (core/install/upgrade.ts `unmerged`; convention-test-layers, layer 2): the manual
// steps of the run that placed the bundle, and the path it reports, which is the tree's. The forge is the fake `gh` that merges
// (`mergingGh`). Moved from upgrade-merge.test.ts (issue #903).

import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonData } from "../src/core/install/upgrade.ts";
import { has } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOn, hasRef, manifestText, merging, treeGone, upgradeRun } from "./upgrade-kit.ts";
import { writeFile } from "./kit.ts";

test("a repeat that carries on an upgrade which placed the bundle names the linter ignore again, and reports the tree's path", async (t) => {
  const { dir, gh } = merging(t, "pr");
  gh.checks = "fail\n";
  writeFile(dir, "eslint.config.mjs", "export default [];\n");
  branchOn(dir, BRANCH, {
    files: { ".ai/manifest": manifestText(LABEL, "copy", ["0123456789abcdef .ai/scripts/jig.mjs"]), ".ai/scripts/jig.mjs": "// the bundle\n" },
  });
  const run = upgradeRun(dir, { gh });
  run.u.effective();
  await run.u.treeBegin(LABEL, LABEL);
  await run.u.closeTree();
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  has(run.both(), "carrying it on");
  assert.equal(run.u.bundleArrives, true);
  assert.ok(run.u.d.steps.some((s) => s.startsWith("- Add `.ai/scripts/**` to ESLint's ignores")), run.u.d.steps.join("\n"));
  // The data of the run: nothing ignored, no fall-back, and why the merge was not made.
  const json = jsonData(run.u.d, run.u.branch);
  has(json, '"path":"tree","ignored":[],"fell_back":null');
  has(json, '"not_merged":{"code":"ci-red","reason":"a check failed"}');
  assert.equal(run.u.d.outcome, "upgraded");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the branch of a run that was not merged was deleted");
});

