// What `jig upgrade --land` asks of the forge and says of its answers (core/install/upgrade-land.ts `Land.run`, `letGo`,
// core/install/upgrade-forge.ts `landPrs`; convention-test-layers, layers 1 and 2): GitHub's and GitLab's rows read in the same shape,
// `--json` reports a landed upgrade on one line and a second run has nothing to do, a GitHub account `gh` holds no token for is
// refused before the forge is asked, GitLab's merge request is asked of `glab`, a forge that does not answer is said so, and
// `git.delete_merged_branches: false` keeps the branch. The upgrade branch and its merge are made by hand (`landTiny`); the forge is a
// fake answering `gh` and `glab`. Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Forge } from "../src/core/forge/forge.ts";
import { landPrs } from "../src/core/install/upgrade-forge.ts";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, LAND_MR, LAND_PR, branchOf, esc, hasRef, landRun, landTiny, read, runCtx, tiny } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("the rows of GitHub's pull requests and GitLab's merge requests are read in one shape: opened is open, locked is closed", async (t) => {
  const github = tiny("github")(t);
  const rows = (kind: "github" | "gitlab", stdout: string): Promise<Awaited<ReturnType<typeof landPrs>>> => {
    const ctx = runCtx(github, {
      rules: [
        { cmd: "gh", match: /^/, answer: { stdout } },
        { cmd: "glab", match: /^/, answer: { stdout } },
      ],
    });
    return landPrs(new Forge(ctx, { at: undefined }, () => undefined), kind, "main");
  };
  const gh = `jig/upgrade-2.0.0\tMERGED\tabc\t${LAND_PR}\njig/upgrade-1.9.0\tOPEN\tdef\t\njig/upgrade-1.8.0\tCLOSED\tfed\tu\nfeature/x\tOPEN\tzzz\tu\njig/upgrade-\tOPEN\tq\tu\njig/upgrade-1.7.0\tDRAFT\tq\tu\n\n`;
  assert.deepEqual(await rows("github", gh), [
    { head: "jig/upgrade-2.0.0", state: "merged", sha: "abc", url: LAND_PR },
    { head: "jig/upgrade-1.9.0", state: "open", sha: "def", url: "" },
    { head: "jig/upgrade-1.8.0", state: "closed", sha: "fed", url: "u" },
  ]);
  const mr = (state: string, branch = "jig/upgrade-2.0.0"): string => JSON.stringify([{ iid: 1, source_branch: branch, target_branch: "main", state, sha: "abc", web_url: LAND_MR }]);
  assert.deepEqual((await rows("gitlab", mr("opened")))?.map((r) => r.state), ["open"]);
  assert.deepEqual((await rows("gitlab", mr("locked")))?.map((r) => r.state), ["closed"]);
  assert.deepEqual((await rows("gitlab", mr("merged")))?.map((r) => [r.state, r.url]), [["merged", LAND_MR]]);
  assert.deepEqual(await rows("gitlab", mr("merged", "feature/x")), []);
});

test("--json reports a landed upgrade on one line; origin's branch stays below agent.git push, and a second run has nothing to do", async (t) => {
  const l = landTiny(t, "merged");
  localSet(l.dir, "agent.git", "commit");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  const sha = git(l.dir, "rev-parse", "HEAD").trim();
  assert.equal(
    r.data,
    `{"mode":"copy","dry_run":false,"from":"0.50.0","to":"9.9.9","outcome":"landed","files":null,"git":{"level":"commit","branch":"${BRANCH}","commit":"${sha}","pushed":true,"pull_request":"${LAND_PR}","merged":true},"land":{"base":"main","checkout_on_base":true,"branch_deleted":true,"origin_branch_deleted":false},"manual_steps":[],"would_stop":[]}`,
  );
  assert.equal(r.data?.includes("\n"), false);
  assert.match(r.err + r.out, new RegExp(`upgrade: landed ${esc(BRANCH)}`));
  assert.equal(hasRef(l.remote, `refs/heads/${BRANCH}`), true, "origin's branch was deleted below agent.git push");

  const again = await landRun(l.dir, { rules: l.rules });
  assert.equal(again.refused, undefined, again.err);
  has(again.data ?? "", '"outcome":"nothing-to-do","files":null,"git":null,"land":null');
});

test("with git.delete_merged_branches off the landed upgrade keeps its branch, here and on origin", async (t) => {
  const l = landTiny(t, "merged");
  localSet(l.dir, "git.delete_merged_branches", "false");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  has(r.data ?? "", '"outcome":"landed"');
  has(r.data ?? "", '"land":{"base":"main","checkout_on_base":true,"branch_deleted":false,"origin_branch_deleted":false}');
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the local branch was deleted");
  assert.equal(hasRef(l.remote, `refs/heads/${BRANCH}`), true, "origin's branch was deleted");
});

test("a GitHub account gh holds no token for is refused before the forge is asked, and nothing moves", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "remote", "set-url", "origin", "https://github.com/example/example.git");
  localSet(l.dir, "github.account", "dave");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code !== undefined, true, r.err);
  has(r.refused?.message ?? "", "upgrade --land:");
  has(r.refused?.message ?? "", "github.account is dave");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head, "HEAD moved");
  assert.equal(branchOf(l.dir), "main");
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the upgrade branch was let go");
  assert.equal(r.ctx.forge.calls.filter((c) => c.includes("pr list")).length, 0, "the forge was asked about pull requests");
});

test("on GitLab the merge request is asked of `glab`, and its URL is named", async (t) => {
  const l = landTiny(t, "merged", { forge: "gitlab" });
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.match(r.out, new RegExp(`upgrade: landed ${esc(BRANCH)} \\(${esc(LAND_MR)}\\)`));
  assert.match(r.ctx.forge.calls.join("\n"), /mr list --all --target-branch main/);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
});

test("a forge that fails to answer is said so, not read as nothing to land", async (t) => {
  const l = landTiny(t, "merged", { forge: "gitlab" });
  l.setState("down");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landRun(l.dir, { rules: l.rules });
  has(r.refused?.message ?? "", "upgrade --land: the forge did not answer; nothing was changed");
  lacks(r.data ?? "", "nothing-to-do");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
  assert.equal(read(l.dir, ".ai/manifest").includes("jig.version: 0.50.0"), true);
});
