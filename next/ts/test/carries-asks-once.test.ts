// What the clean-branch rule of the staging flow costs (convention-test-layers, layer 2): `branchCarriesStaging`
// (core/git/carries.ts) asks git each question once per judgement. A branch that merged several task branches, each also
// held by another task branch the top does not have, asked the top's own first-parent line again for every such parent
// and holder; `rev-list` is not among the reads a run remembers, so a user's epic finish spent minutes on it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchCarriesStaging } from "../src/core/git/carries.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

/** main and staging; task/a, task/b and task/c, each merged into both task/other and task/top. */
const repo = repoOnce("merged-everywhere", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main");
  writeFile(dir, "README", "base\n");
  commitAll(dir, "base");
  git(dir, "branch", "staging");
  for (const name of ["a", "b", "c", "other", "top"]) {
    git(dir, "switch", "-q", "-c", `task/${name}`, "main");
    writeFile(dir, `${name}.txt`, `${name}\n`);
    commitAll(dir, `work on ${name}`);
  }
  for (const into of ["other", "top"]) {
    git(dir, "switch", "-q", `task/${into}`);
    for (const name of ["a", "b", "c"]) git(dir, "merge", "-q", "--no-ff", "--no-edit", `task/${name}`);
  }
  return dir;
});

test("the judgement asks each branch's first-parent line once, however many merged parents lead to it", async (t) => {
  const ctx = coreCtx(repo(t));
  assert.deepEqual(await branchCarriesStaging(ctx, "task/top", "main", "staging"), [], "clean task branches only");
  const lines = ctx.gitCalls.filter((c) => c.includes(" rev-list --first-parent ") && !c.includes(" --parents "));
  assert.ok(lines.length > 0, "the walk asks first-parent lines here");
  const asked = new Map<string, number>();
  for (const c of lines) asked.set(c, (asked.get(c) ?? 0) + 1);
  for (const [c, n] of asked) assert.equal(n, 1, `asked ${n} times: git ${c}`);
});
