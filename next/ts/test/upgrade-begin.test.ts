// How an upgrade built in Jig's own tree begins (core/install/upgrade.ts `treeBegin`, `judgeBranch`, `refuseUnmerged`;
// convention-test-layers, layer 2): the clone's lock, a fresh base, the name the branch takes, and the tree standing at the base; a
// write holding the lock stops the run before anything is cut; under `upgrade.merge: human` an upgrade already waiting on a branch of
// this release is refused, in the words of what the forge says of its pull request, asking the forge once. The forge is the fake
// `gh` and `glab` of the kit. Moved from upgrade-merge.test.ts and upgrade-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { localSet } from "./promote-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, LAND_MR, LAND_PR, branchOf, branchOn, hasRef, landTiny, listed, refusal, tiny, treeGone, upgradeRun } from "./upgrade-kit.ts";
import { git, writeFile } from "./kit.ts";

const github = tiny("github");

test("the tree is cut at the base and the clone's lock is held; closing gives both back", async (t) => {
  const dir = github(t);
  const r = upgradeRun(dir);
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  assert.equal(r.u.name, BRANCH);
  assert.equal(r.u.done, false);
  assert.equal(r.u.d.path, "tree");
  assert.equal(r.u.prev, "main");
  assert.notEqual(r.u.tree, "");
  assert.equal(r.u.ctx.root, r.u.tree, "the run's project is the tree from here");
  assert.equal(fs.readFileSync(`${r.u.tree}/.ai/manifest`, "utf8").includes("jig.version: 0.50.0"), true, "the tree stands at the base");
  assert.equal(git(r.u.tree, "rev-parse", "HEAD").trim(), git(dir, "rev-parse", "origin/main").trim());
  assert.deepEqual(treeGone(dir), { tree: true, lock: true });
  // Nothing is cut before the commit: no branch yet, here or on origin.
  assert.equal(listed(dir, "jig/upgrade-*"), "");
  assert.equal(branchOf(dir), "main");
  await r.u.closeTree();
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  await r.u.closeTree();
});

test("a write holding the clone's lock stops the run with write-busy: no branch is cut and the other write's lock stands", async (t) => {
  const dir = github(t);
  writeFile(dir, ".ai/runtime/writes/lock/busy/run", `checkout: ${dir}\npid: ${process.ppid}\n`);
  const r = upgradeRun(dir);
  r.u.effective();
  const e = await refusal(r.u.treeBegin(LABEL, LABEL));
  assert.equal(e.code, "write-busy");
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was cut");
  assert.equal(fs.existsSync(`${dir}/.ai/runtime/writes/lock/busy/run`), true, "the other write's lock was taken away");
  assert.equal(r.u.tree, "");
});

test("at upgrade.merge human an upgrade already waiting is refused, and the forge is asked once, for that branch", async (t) => {
  const l = landTiny(t, "open", { version: LABEL });
  localSet(l.dir, "upgrade.merge", "human");
  const r = upgradeRun(l.dir, { rules: l.rules });
  r.u.effective();
  const e = await refusal(r.u.treeBegin(LABEL, LABEL));
  assert.equal(e.code, "not-merged");
  has(e.message, `already on branch ${BRANCH}, which has not been merged into main yet; its pull request is open and waits for a merge: ${LAND_PR}`);
  has(e.message, "jig upgrade --land");
  const asked = r.ctx.forge.calls.filter((c) => c.startsWith("gh pr list"));
  assert.equal(asked.length, 1, r.ctx.forge.calls.join("\n"));
  has(asked[0] as string, `--head ${BRANCH}`);
  assert.equal(branchOf(l.dir), "main");
  assert.equal(listed(l.dir, `${BRANCH}-*`), "", "a second upgrade branch was cut");
  // The tree is added only once the branch is judged; the lock is held until the command closes the run.
  assert.deepEqual(treeGone(l.dir), { tree: false, lock: true });
  await r.u.closeTree();
});

test("on GitLab the refusal names the open merge request, asking `glab` for the source branch", async (t) => {
  const l = landTiny(t, "open", { forge: "gitlab" });
  localSet(l.dir, "upgrade.merge", "human");
  const r = upgradeRun(l.dir, { rules: l.rules });
  r.u.effective();
  const e = await refusal(r.u.treeBegin(LABEL, LABEL));
  assert.equal(e.code, "not-merged");
  has(e.message, `its pull request is open and waits for a merge: ${LAND_MR}`);
  const asked = r.ctx.forge.calls.filter((c) => c.startsWith("glab mr list"));
  assert.equal(asked.length, 1, r.ctx.forge.calls.join("\n"));
  has(asked[0] as string, `--source-branch ${BRANCH}`);
  await r.u.closeTree();
});

test("a pull request closed without a merge is named with its state; a forge that does not answer leaves the plain refusal", async (t) => {
  const l = landTiny(t, "closed");
  localSet(l.dir, "upgrade.merge", "human");
  const closed = upgradeRun(l.dir, { rules: l.rules });
  closed.u.effective();
  const e = await refusal(closed.u.treeBegin(LABEL, LABEL));
  assert.equal(e.code, "failed");
  has(e.message, `its pull request was closed without a merge: ${LAND_PR}`);
  await closed.u.closeTree();

  l.setState("down");
  const down = upgradeRun(l.dir, { rules: l.rules });
  down.u.effective();
  const p = await refusal(down.u.treeBegin(LABEL, LABEL));
  assert.equal(p.code, "failed");
  has(p.message, `already on branch ${BRANCH}, which has not been merged into main yet. Merge it, or`);
  lacks(p.message, "pull request");
  await down.u.closeTree();
});

test("another build of the same release waiting unmerged is refused like a repeat of the same name", async (t) => {
  const dir = github(t);
  localSet(dir, "upgrade.merge", "human");
  branchOn(dir, BRANCH);
  const label = `${LABEL}+abc1234`;
  const r = upgradeRun(dir, { rules: [{ cmd: "gh", match: /^/, answer: { code: 1 } }] });
  r.u.effective();
  const e = await refusal(r.u.treeBegin(LABEL, label));
  assert.equal(e.code, "failed");
  has(e.message, `the upgrade to ${LABEL} is already on branch ${BRANCH}, which has not been merged into main yet`);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}+abc1234`), false);
  await r.u.closeTree();
});
