// `jig upgrade --land` (core/install/upgrade-land.ts) and the refusals of a plain `jig upgrade` that stands on an upgrade waiting for its
// merge (core/install/upgrade.ts `refuseUnmerged`, upgrade-forge.ts): bringing an upgrade the forge merged to the base, from the base,
// from the upgrade's own branch, from another branch (only the base's ref moves) and from a detached HEAD; what stands in the way
// is named at once and nothing is changed; the forge says GitHub's or GitLab's words; the envelope of `--json`.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself,
// adr-20261007-a-merged-branch-leaves-with-its-work. The forge is a fake answering `gh` and `glab` in-process; the upgrade
// branch is made by hand (a manifest that records the version), since `--land` reads no source.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { BRANCH, LAND_MR, LAND_PR, NO_GLOBAL, addWorktree, bumpManifest, landProject, listed, rebasingMain, setLocal } from "./upgrade-scenario-helpers.ts";
import { RUNNING, both, branchOf, git, hasRef, jig, localConfig, read, sourceV2, upgrade } from "./upgrade-project-helpers.ts";
import type { Land } from "./upgrade-scenario-helpers.ts";

const BR = "jig/upgrade-9.9.9";
const landWith = (l: Land, args: readonly string[] = []): ReturnType<typeof jig> => jig(l.dir, ["upgrade", "--land", ...args], { ...NO_GLOBAL, forge: l.forge });
const manifestOf = (dir: string, ref = "HEAD"): string => git(dir, "show", `${ref}:.ai/manifest`);
const calls = (l: Land): string => l.forge.calls.join("\n");
const errorOf = (out: string): { code: string; message: string } => (JSON.parse(out) as { error: { code: string; message: string } }).error;

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-land", SIDE_BY_SIDE, () => {
test("a merged upgrade is brought here from the base: main goes to origin's, both branches go, and a second run has nothing to land", async (t) => {
  const l = await landProject(t, "merged");
  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, new RegExp(`^upgrade: landed ${BR} \\(${LAND_PR.replace(/[./]/g, "\\$&")}\\); on main at `, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${BR}$`, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${BR} on origin$`, "m"));
  assert.equal(branchOf(l.dir), "main");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), git(l.dir, "rev-parse", "origin/main"));
  assert.match(read(l.dir, ".ai/manifest"), /^jig\.version: 9\.9\.9$/m);
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), false, "the local branch is still here");
  assert.equal(hasRef(l.remote, `refs/heads/${BR}`), false, "the branch is still on origin");
  assert.match(calls(l), /pr list --state all --base main/);

  const again = await landWith(l);
  assert.equal(again.code, 0, both(again));
  assert.match(again.out, /^upgrade: no merged upgrade waits to be brought here$/m);
});

test("from the upgrade's own branch after a squash merge, the base is brought here and the squashed branch goes", async (t) => {
  const l = await landProject(t, "merged", { squash: true });
  git(l.dir, "checkout", "-q", BR);
  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.equal(branchOf(l.dir), "main");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
  assert.match(git(l.dir, "log", "-1", "--format=%s"), /\(#12\)/);
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${BR}$`, "m"));
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), false, "the local branch is still here");
});

test("an upgrade not merged yet is refused with its pull request named and nothing changed, and --json reads not-merged", async (t) => {
  const l = await landProject(t, "open");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landWith(l);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), new RegExp(`the pull request of ${BR} is not merged yet \\(${LAND_PR.replace(/[./]/g, "\\$&")}\\)`));
  assert.match(both(r), /Nothing was changed/);
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the branch was deleted");

  const json = await landWith(l, ["--json"]);
  assert.equal(json.code, 1);
  assert.equal(errorOf(json.out).code, "not-merged");
  assert.ok(errorOf(json.out).message.startsWith(`upgrade --land: the pull request of ${BR} is not merged yet`), json.out);
});

// --- a plain `jig upgrade` that stands on an upgrade waiting for its merge ---------------------------------------------------------

/** A project back-dated so the running version is a new one, with its upgrade branch pushed under the name a real run would use. */
const waiting = (t: Parameters<typeof landProject>[0], state: "open" | "closed", forge: "github" | "gitlab" = "github"): ReturnType<typeof landProject> =>
  landProject(t, state, { version: RUNNING, from: "0.50.0", forge });

test("an upgrade stopped by the branch of an earlier one names its open pull request, asking the forge once for that branch", async (t) => {
  const l = await waiting(t, "open");
  localConfig(l.dir, "upgrade.merge: human");
  const src = sourceV2();
  const r = await upgrade(l.dir, ["--from", src], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(r.code, 1, both(r));
  assert.match(
    both(r),
    new RegExp(`already on branch ${BRANCH}, which has not been merged into main yet; its pull request is open and waits for a merge: ${LAND_PR.replace(/[./]/g, "\\$&")}`),
  );
  assert.match(both(r), /jig upgrade --land/);
  assert.equal(l.forge.calls.filter((c) => c.startsWith("gh pr list")).length, 1);
  assert.match(calls(l), new RegExp(`--head ${BRANCH}`));
  assert.equal(branchOf(l.dir), "main");
  assert.equal(listed(l.dir, `${BRANCH}-*`), "", "a second upgrade branch was cut");

  const json = await upgrade(l.dir, ["--from", src, "--json"], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(json.code, 1);
  assert.equal(errorOf(json.out).code, "not-merged");
  assert.ok(errorOf(json.out).message.startsWith(`upgrade: the upgrade to ${RUNNING} is already on branch ${BRANCH}`), json.out);
});

test("on GitLab the refusal names the open merge request, asking `glab` for the source branch", async (t) => {
  const l = await waiting(t, "open", "gitlab");
  localConfig(l.dir, "upgrade.merge: human");
  const r = await upgrade(l.dir, ["--from", sourceV2(), "--json"], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "not-merged");
  assert.ok(errorOf(r.out).message.includes(`its pull request is open and waits for a merge: ${LAND_MR}`), r.out);
  assert.equal(l.forge.calls.filter((c) => c.startsWith("glab mr list")).length, 1);
  assert.match(calls(l), new RegExp(`--source-branch ${BRANCH}`));
});

test("the refusal says a pull request was closed without a merge, and stays plain when the forge does not answer", async (t) => {
  const l = await waiting(t, "closed");
  localConfig(l.dir, "upgrade.merge: human");
  const src = sourceV2();
  const closed = await upgrade(l.dir, ["--from", src, "--json"], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(closed.code, 1);
  assert.equal(errorOf(closed.out).code, "failed");
  assert.ok(errorOf(closed.out).message.includes(`its pull request was closed without a merge: ${LAND_PR}`), closed.out);

  l.setState("down");
  const r = await upgrade(l.dir, ["--from", src], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), new RegExp(`already on branch ${BRANCH}, which has not been merged into main yet\\. Merge it, or`));
  assert.doesNotMatch(both(r), /pull request/);
  const json = await upgrade(l.dir, ["--from", src, "--json"], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(errorOf(json.out).code, "failed");
  assert.ok(errorOf(json.out).message.startsWith(`upgrade: the upgrade to ${RUNNING} is already on branch ${BRANCH}`), json.out);
});

// --- landing from a checkout that is not on the base ------------------------------------------------------------------------------

test("from another branch the checkout is left alone, with its uncommitted work: only the base's ref moves, and the way to take the upgrade is named", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  fs.appendFileSync(path.join(l.dir, "README.md"), "work\n");
  const head = git(l.dir, "rev-parse", "HEAD");
  const from = /^jig\.version: (.*)$/m.exec(read(l.dir, ".ai/manifest"))?.[1] ?? "";

  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, new RegExp(`^upgrade: landed ${BR} \\(${LAND_PR.replace(/[./]/g, "\\$&")}\\); main at .*this checkout stays on task/elsewhere$`, "m"));
  assert.match(r.out, new RegExp(`^next: task/elsewhere is still at Jig ${from.replace(/\./g, "\\.")}; merge main into it to take the upgrade$`, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${BR}$`, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${BR} on origin$`, "m"));
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.match(git(l.dir, "diff", "--name-only"), /README\.md/);
  assert.equal(git(l.dir, "stash", "list"), "", "something was stashed");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.match(manifestOf(l.dir, "main"), /jig\.version: 9\.9\.9/);
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), false, "the local branch is still here");

  const again = await landWith(l);
  assert.equal(again.code, 0, both(again));
  assert.match(again.out, /upgrade: no merged upgrade waits to be brought here/);
});

test("from another branch after a squash merge at agent.git commit, --json says the checkout is not on the base and origin's branch was not touched", async (t) => {
  const l = await landProject(t, "merged", { squash: true });
  setLocal(l.dir, "agent.git", "commit");
  git(l.dir, "push", "-q", "origin", `:refs/heads/${BR}`);
  git(l.dir, "fetch", "-q", "--prune", "origin");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");

  const r = await landWith(l, ["--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"to":"9.9.9","outcome":"landed"'), r.out);
  assert.ok(r.out.includes(`"commit":"${git(l.dir, "rev-parse", "origin/main").trim()}"`), r.out);
  assert.ok(r.out.includes('"land":{"base":"main","checkout_on_base":false,"branch_deleted":true,"origin_branch_deleted":false}'), r.out);
  assert.match(r.err, new RegExp(`upgrade: deleted branch ${BR}`));
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), false);
});

test("on a detached HEAD a base that is not here is made from origin's, with its upstream, and the checkout stays detached", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "checkout", "-q", "--detach");
  const head = git(l.dir, "rev-parse", "HEAD");
  git(l.dir, "branch", "-q", "-D", "main");

  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /this checkout stays on a detached HEAD/);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(git(l.dir, "rev-parse", "--abbrev-ref", "main@{upstream}").trim(), "origin/main");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.throws(() => git(l.dir, "symbolic-ref", "-q", "HEAD"), "HEAD was attached to a branch");
});

test("from a branch that already has the upgrade, the landing says so and offers no next step", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  git(l.dir, "merge", "-q", "--ff-only", "origin/main");
  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /this checkout stays on task\/elsewhere/);
  assert.doesNotMatch(r.out, /next:/);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
});

test("a base being rebased in another worktree is never moved, and is left alone when it needs no move", async (t) => {
  // main is behind origin's: the move would fail, and the refusal says why, with the branch kept.
  const behind = await landProject(t, "merged");
  git(behind.dir, "checkout", "-q", "-b", "task/elsewhere");
  rebasingMain(t, behind.dir);
  const before = git(behind.dir, "rev-parse", "main");
  const r = await landWith(behind);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /upgrade --land: main could not be fast-forwarded to origin\/main \(another worktree uses it, or it moved while this ran\); nothing was changed/);
  assert.equal(git(behind.dir, "rev-parse", "main"), before);
  assert.equal(branchOf(behind.dir), "task/elsewhere");
  assert.equal(hasRef(behind.dir, `refs/heads/${BR}`), true, "the branch was deleted");

  // main already is origin's: there is nothing to move, so the rebase in the other worktree is no reason to refuse.
  const level = await landProject(t, "merged");
  git(level.dir, "checkout", "-q", "-b", "task/elsewhere");
  git(level.dir, "branch", "-q", "-f", "main", "origin/main");
  rebasingMain(t, level.dir);
  const ok = await landWith(level);
  assert.equal(ok.code, 0, both(ok));
  assert.match(ok.out, new RegExp(`^upgrade: landed ${BR} \\(${LAND_PR.replace(/[./]/g, "\\$&")}\\); main at `, "m"));
  assert.match(ok.out, /this checkout stays on task\/elsewhere/);
  assert.doesNotMatch(ok.out, /could not be fast-forwarded/);
  assert.equal(git(level.dir, "rev-parse", "origin/main"), git(level.dir, "rev-parse", "main"));
  assert.equal(branchOf(level.dir), "task/elsewhere");
});

test("from another branch the refusals that protect stay: a base checked out elsewhere and a base with commits of its own, both named at once", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "commit", "-q", "--allow-empty", "-m", "local only");
  const main = git(l.dir, "rev-parse", "main");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  addWorktree(t, l.dir, "main");

  const r = await landWith(l);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /main is checked out in another worktree; run `jig upgrade --land` there/);
  assert.match(both(r), /main here has commits origin\/main does not have, so it cannot be fast-forwarded/);
  assert.equal(git(l.dir, "rev-parse", "main"), main);
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the branch was deleted");
});

// --- landing on the base, and what stops it --------------------------------------------------------------------------------------

test("on the base a dirty tree is refused, and so is a base that cannot be fast-forwarded; the branch stays and HEAD does not move", async (t) => {
  const dirty = await landProject(t, "merged");
  fs.appendFileSync(path.join(dirty.dir, "README.md"), "work\n");
  const head = git(dirty.dir, "rev-parse", "HEAD");
  const r = await landWith(dirty, ["--json"]);
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "upgrade-blocked");
  assert.ok(errorOf(r.out).message.startsWith("upgrade --land: nothing was changed:\n  - the working tree has uncommitted changes"), r.out);
  assert.equal(git(dirty.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(dirty.dir, `refs/heads/${BR}`), true, "the branch was deleted");

  const ahead = await landProject(t, "merged");
  git(ahead.dir, "commit", "-q", "--allow-empty", "-m", "local only");
  const tip = git(ahead.dir, "rev-parse", "HEAD");
  const f = await landWith(ahead);
  assert.equal(f.code, 1, both(f));
  assert.match(both(f), /main here has commits origin\/main does not have, so it cannot be fast-forwarded/);
  assert.equal(git(ahead.dir, "rev-parse", "HEAD"), tip);
  assert.equal(hasRef(ahead.dir, `refs/heads/${BR}`), true, "the branch was deleted");
});

test("--json reports a landed upgrade on one line; origin's branch stays below agent.git push, and a second run has nothing to do", async (t) => {
  const l = await landProject(t, "merged");
  setLocal(l.dir, "agent.git", "commit");
  const from = /^jig\.version: (.*)$/m.exec(read(l.dir, ".ai/manifest"))?.[1] ?? "";
  const r = await landWith(l, ["--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n").filter((x) => x !== "").length, 1, `stdout held more than one line: ${r.out}`);
  const sha = git(l.dir, "rev-parse", "HEAD").trim();
  assert.ok(
    r.out.includes(
      `"data":{"mode":"copy","dry_run":false,"from":"${from}","to":"9.9.9","outcome":"landed","files":null,"git":{"level":"commit","branch":"${BR}","commit":"${sha}","pushed":true,"pull_request":"${LAND_PR}","merged":true},"land":{"base":"main","checkout_on_base":true,"branch_deleted":true,"origin_branch_deleted":false},"manual_steps":[],"would_stop":[]`,
    ),
    r.out,
  );
  assert.match(r.err, new RegExp(`upgrade: landed ${BR}`));
  assert.equal(hasRef(l.remote, `refs/heads/${BR}`), true, "origin's branch was deleted below agent.git push");

  const again = await landWith(l, ["--json"]);
  assert.equal(again.code, 0, again.err);
  assert.ok(again.out.includes('"outcome":"nothing-to-do","files":null,"git":null,"land":null'), again.out);
});

test("a GitHub account gh holds no token for is refused before the forge is asked, and nothing moves", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "remote", "set-url", "origin", "https://github.com/example/example.git");
  localConfig(l.dir, "github.account: dave");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landWith(l);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /upgrade --land:/);
  assert.match(both(r), /github\.account is dave/);
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head, "HEAD moved");
  assert.equal(branchOf(l.dir), "main");
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the upgrade branch was let go");
  assert.equal(l.forge.calls.filter((c) => c.includes("pr list")).length, 0, "the forge was asked about pull requests");
});

test("on GitLab the merge request is asked of `glab`, and its URL is named", async (t) => {
  const l = await landProject(t, "merged", { forge: "gitlab" });
  const r = await landWith(l);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, new RegExp(`upgrade: landed ${BR} \\(${LAND_MR.replace(/[./]/g, "\\$&")}\\)`));
  assert.match(calls(l), /mr list --all --target-branch main/);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
});

test("with git.delete_merged_branches off the landed upgrade keeps its branch, here and on origin", async (t) => {
  const l = await landProject(t, "merged");
  localConfig(l.dir, "git.delete_merged_branches: false");
  const r = await landWith(l, ["--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"outcome":"landed"'), r.out);
  assert.ok(r.out.includes('"land":{"base":"main","checkout_on_base":true,"branch_deleted":false,"origin_branch_deleted":false}'), r.out);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the local branch was deleted");
  assert.equal(hasRef(l.remote, `refs/heads/${BR}`), true, "origin's branch was deleted");
});

test("a base checked out in another worktree while this one stands on the upgrade branch is refused, and the checkout stays", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "checkout", "-q", BR);
  addWorktree(t, l.dir, "main");
  const r = await landWith(l);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /main is checked out in another worktree; run `jig upgrade --land` there/);
  assert.equal(branchOf(l.dir), BR);
});

test("an origin whose base does not record the upgrade yet is refused, whether it still holds the old release or the unreleased build", async (t) => {
  // The forge says merged, but origin/main here has not heard of it.
  const old = await landProject(t, "open");
  old.setState("merged");
  const head = git(old.dir, "rev-parse", "HEAD");
  const r = await landWith(old, ["--json"]);
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "upgrade-blocked");
  assert.ok(errorOf(r.out).message.includes("origin/main here does not record Jig 9.9.9 yet"), r.out);
  assert.equal(git(old.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(old.dir, `refs/heads/${BR}`), true, "the branch was deleted");

  // The base took unreleased code built on the release the branch returns to: that build is not the release.
  const build = await landProject(t, "open");
  bumpManifest(build.dir, "9.9.9+abc1234");
  git(build.dir, "commit", "-q", "-am", "took unreleased 9.9.9+abc1234");
  git(build.dir, "push", "-q", "origin", "main");
  git(build.dir, "fetch", "-q", "origin");
  build.setState("merged");
  const tip = git(build.dir, "rev-parse", "HEAD");
  const b = await landWith(build, ["--json"]);
  assert.equal(b.code, 1);
  assert.equal(errorOf(b.out).code, "upgrade-blocked");
  assert.ok(errorOf(b.out).message.includes("origin/main here does not record Jig 9.9.9 yet"), b.out);
  assert.equal(git(build.dir, "rev-parse", "HEAD"), tip);
  assert.equal(hasRef(build.dir, `refs/heads/${BR}`), true, "the branch was deleted");
});

test("a forge that fails to answer is said so, not read as nothing to land", async (t) => {
  const l = await landProject(t, "merged", { forge: "gitlab" });
  l.setState("down");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landWith(l, ["--json"]);
  assert.equal(r.code, 1);
  assert.ok(errorOf(r.out).message.includes("upgrade --land: the forge did not answer; nothing was changed"), r.out);
  assert.doesNotMatch(r.out, /nothing-to-do/);
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the branch was deleted");
});

test("a linked worktree standing on the upgrade branch is never switched to the base: the base moves as a ref and the branch waits", async (t) => {
  const l = await landProject(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "elsewhere");
  const wt = addWorktree(t, l.dir, BR);
  const r = await jig(wt, ["upgrade", "--land"], { ...NO_GLOBAL, forge: l.forge });
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(r.out, /run `jig upgrade --land` in the main checkout/);
  assert.match(r.out, new RegExp(`this checkout stays on ${BR}`));
  assert.equal(branchOf(wt), BR);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(hasRef(l.dir, `refs/heads/${BR}`), true, "the branch was deleted");
});
});
