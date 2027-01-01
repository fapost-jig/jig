// `jig upgrade --accept-commits <sha>` from the command to the merge (core/install/upgrade.ts `run`, `treeBegin`,
// `unmerged`, `judgeTips`; convention-test-layers, layer 2), once through `cmdUpgrade`: a waiting branch of the running version
// with a person's commit is merged at the commit that was accepted. The source holds only what a run reads before it carries
// a branch on, and the project is the tiny one: nothing is installed. The judgements are tested alone in upgrade-accept*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has } from "./promote-kit.ts";
import { FROM, PR, RUNNING, WHOLE_BRANCH, manifestText, merging, said, wholeRun } from "./upgrade-kit.ts";
import { git, releaseSource, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

test("the command with --accept-commits merges the waiting branch at that commit", async (t) => {
  const src = tmpDir(t, "jig-upgrade-src-");
  writeFile(src, "scripts/VERSION", `${RUNNING}\n`);
  writeFile(src, "scripts/lib/version.sh", `JIG_VERSION="${RUNNING}"\n`);
  for (const f of ["scripts/jig", "scripts/jig.mjs", "skills/none/SKILL.md", "templates/none.md"]) writeFile(src, f, "\n");
  writeFile(src, "profiles/generic/profile.yaml", "name: generic\n");
  releaseSource(src);
  const { dir, remote, gh } = merging(t);
  new Hist("none")
    .exists("main")
    .commit(WHOLE_BRANCH, `Upgrade Jig ${FROM} -> ${RUNNING}`, { ".ai/manifest": manifestText(RUNNING, "copy", ["abc .ai/scripts/jig"]) }, { from: "main" })
    .commit(WHOLE_BRANCH, "fix the linter's ignores", { "mine.txt": "mine\n" })
    .apply(dir);
  const tip = git(dir, "rev-parse", WHOLE_BRANCH).trim();

  const r = await wholeRun(dir, ["--from", src, "--accept-commits", tip], { gh });
  assert.equal(r.refused, undefined, said(r));
  has(said(r), `merged ${PR}`);
  assert.equal(git(remote, "rev-parse", "main").trim(), tip);
});
