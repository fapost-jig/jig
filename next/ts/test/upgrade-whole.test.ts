// The whole `jig upgrade` in Jig's own tree, run once through `cmdUpgrade` (core/install/upgrade.ts `run`; convention-test-layers,
// layer 2): from a checkout on a task branch with uncommitted work, an upgrade at `agent.git: pr` is built in the tree, pushed,
// opened and merged by Jig, and the checkout is never written to; the base here moves, the branch goes here and on origin, the
// tree and the lock go, and the forge cache hears of the merge. The phases are tested alone in the files beside this one; this
// one is the join between them. A project installed by the core's `cmdInit` from this checkout's framework, a source that differs
// from it by a template and a skill, the fake `gh` that merges. Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { PR, RUNNING, WHOLE_BRANCH, branchOf, cache, exists, hasRef, mergingGh, read, said, treeGone, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a dirty checkout on a task branch is left alone by an upgrade built in Jig's tree, which merges itself; a dry run says nothing would stop it", async (t) => {
  const { dir, src } = await wholeOnce(t);
  const remote = path.join(dir, "origin.git");
  const gh = mergingGh(dir, remote);
  // A project before the bundle, with a linter: the run that places the bundle names the ignore (issue #903).
  git(dir, "rm", "-q", ".ai/scripts/jig.mjs");
  fs.writeFileSync(path.join(dir, "eslint.config.mjs"), "export default [];\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a project before the bundle, with a linter");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  fs.appendFileSync(path.join(dir, "README.md"), "work in progress\n");
  const readme = read(dir, "README.md");
  const head = git(dir, "rev-parse", "HEAD");
  const before = git(dir, "rev-parse", "main");

  const r = await wholeRun(dir, ["--from", src], { gh });
  assert.equal(r.refused, undefined, said(r));
  const all = said(r);
  has(all, `merged ${PR}`);
  assert.match(r.out, new RegExp(`^upgrade: working on branch ${WHOLE_BRANCH.replace(/[.]/g, "\\.")}, cut from main$`, "m"));
  assert.match(r.out, /^upgrade: shipping at merge \(upgrade\.merge\)$/m);
  // The checkout was not written to: its branch, its commit, its uncommitted work and its files are as they were.
  assert.equal(branchOf(dir), "task/elsewhere");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(read(dir, "README.md"), readme);
  assert.equal(exists(dir, ".claude/skills/jig-newthing"), false, "the checkout was written to");
  // The base here moved to origin's, which holds the merge; the branch is gone here and on origin; the tree and the lock are given back.
  assert.notEqual(git(dir, "rev-parse", "main"), before, "the base did not move");
  assert.equal(git(path.join(dir, "origin.git"), "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.match(git(dir, "show", "main:.ai/manifest"), /^jig\.version: /m);
  assert.equal(hasRef(dir, `refs/heads/${WHOLE_BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(remote, `refs/heads/${WHOLE_BRANCH}`), false, "the branch is still on origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  has(cache(dir), "merged");
  has(all, `next: task/elsewhere is still on Jig 0.50.0; it takes Jig ${RUNNING} when you next merge main into it (\`git merge main\`)`);
  assert.equal(gh.merges.length, 1);
  const data = JSON.parse(r.data ?? "{}") as { outcome: string; manual_steps: string[]; git: { merged: boolean; path: string; branch: string } };
  assert.equal(data.outcome, "upgraded");
  assert.ok(data.manual_steps.some((s) => s.startsWith("Add `.ai/scripts/**` to ESLint's ignores")), data.manual_steps.join("\n"));
  assert.deepEqual([data.git.merged, data.git.path, data.git.branch], [true, "tree", WHOLE_BRANCH]);

  // A dry run of the same says nothing would stop it: Jig's tree asks nothing of the checkout.
  const dry = await wholeRun(dir, ["--dry-run", "--from", src], { gh });
  assert.equal(dry.refused, undefined, said(dry));
  has(dry.data ?? "", '"would_stop":[]');
  lacks(said(dry), "a real upgrade would stop");
});
