// What an upgrade does with the pull request it opens when the person merges it (core/install/upgrade.ts `shipBranch`,
// `treeNext`; convention-test-layers, layer 2): `upgrade.merge: human` opens the pull request and never merges, whatever `agent.git` is,
// and at `agent.git: push` only pushes; a value of `upgrade.merge` that is not agent or human merges nothing; the forge is asked
// for nothing but a pull request's creation. The branch is made by hand (`shipping`); the forge is the fake `gh` that merges
// (`mergingGh`), or one that answers only what a ship needs. Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, PR, branchOf, cache, esc, hasRef, merging, shipping, tiny, treeGone } from "./upgrade-kit.ts";
import { forge, git } from "./kit.ts";

test("upgrade.merge human opens the pull request and does not merge, at agent.git merge too", async (t) => {
  const { dir, remote, gh } = merging(t, "merge");
  const { r, msg } = await shipping(dir, { gh, merge: "human" });
  const before = git(dir, "rev-parse", "main");
  await r.u.shipBranch("main", msg);
  assert.match(r.out(), /^upgrade: shipping at merge \(agent\.git\)$/m);
  has(r.both(), `pr ${PR}`);
  lacks(r.both(), "merged https://");
  has(r.both(), `next: this upgrade is on branch ${BRANCH}`);
  assert.equal(r.u.d.mergeBy, "human");
  assert.equal(r.u.d.merged, false);
  assert.equal(gh.merges.length, 0, "a human's merge was made");
  assert.equal(git(dir, "rev-parse", "main"), before);
  assert.equal(branchOf(dir), "main");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the branch did not reach origin");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the local upgrade branch was deleted");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.match(cache(dir), /open/);
});

test("at agent.git push an upgrade the person merges is only pushed: no pull request, and it says the pull request is theirs", async (t) => {
  const { dir, remote, gh } = merging(t, "push");
  const { r, msg } = await shipping(dir, { gh, merge: "human" });
  await r.u.shipBranch("main", msg);
  has(r.both(), `pushed ${BRANCH}`);
  lacks(r.both(), "pr https://");
  has(r.both(), "the pull request is yours");
  assert.equal(r.u.d.url, "");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true);
  assert.equal(gh.forge.calls.filter((c) => c.startsWith("gh pr create")).length, 0, gh.forge.calls.join("\n"));
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});

test("a value of upgrade.merge that is not agent or human merges nothing", async (t) => {
  const { dir, gh } = merging(t, "pr");
  const { r, msg } = await shipping(dir, { gh, merge: "sometimes" });
  await r.u.shipBranch("main", msg);
  has(r.both(), `pr ${PR}`);
  lacks(r.both(), "merged https://");
  assert.equal(r.u.d.mergeBy, "human");
  assert.equal(gh.merges.length, 0);
});

test("upgrade.merge human never merges, whatever agent.git is: the forge is asked only to list and to create", async (t) => {
  const dir = tiny("github")(t);
  localSet(dir, "agent.git", "merge");
  // A forge that opens a pull request and answers nothing else: any other call fails the test.
  const only = forge([
    { cmd: "gh", match: "auth status", answer: { code: 0 } },
    { cmd: "gh", match: "pr list", answer: { stdout: "null\n" } },
    { cmd: "gh", match: "pr create", answer: { stdout: `${PR}\n` } },
  ]);
  const { r, msg } = await shipping(dir, { rules: only.rules, merge: "human" });
  await r.u.shipBranch("main", msg);
  lacks(r.both(), "merged https://");
  const calls = r.ctx.forge.calls;
  assert.equal(calls.filter((c) => /pr (merge|view|checks)/.test(c)).length, 0, calls.join("\n"));
  assert.ok(calls.some((c) => c.startsWith("gh pr create")), calls.join("\n"));
  assert.match(r.both(), new RegExp(`pr ${esc(PR)}`));

  // With no usable forge the branch is pushed and the pull request left to the person.
  const none = await shipping(tiny("github")(t), { rules: [{ cmd: "gh", match: "auth status", answer: { code: 1 } }], merge: "human" });
  await none.r.u.shipBranch("main", none.msg);
  has(none.r.both(), "no forge available; the pull request is the human's");
});
