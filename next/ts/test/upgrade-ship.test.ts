// The steps `jig upgrade` takes after its commit, built in Jig's own tree when the project has an origin and the level pushes
// (core/install/upgrade.ts `finishTree`, `shipBranch`; core/install/upgrade-forge.ts): the branch pushed and the pull request
// left to the person where no forge is usable; the merge request recorded in the forge cache for `jig status`; the checkout
// that is never moved by a push; and an upgrade merged by Jig itself, which leaves no branch behind and moves the base under
// the checkout, or says the way forward from another branch. The forge is a fake answering `gh` and `glab` in-process.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself,
// adr-20261007-a-merged-branch-leaves-with-its-work, adr-20260930-an-upgrade-is-a-unit-of-work and the task gitlab-upgrade-mr-in-status.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { setConfig } from "./config-helpers.ts";
import { forge } from "./task-helpers.ts";
import type { Forge, ForgeAnswer } from "./task-helpers.ts";
import {
  RUNNING,
  addBareOrigin,
  both,
  branchOf,
  git,
  hasRef,
  jig,
  localConfig,
  read,
  sourceV2,
  unitProject,
  upgrade,
  exists,
} from "./upgrade-project-helpers.ts";
import type { TestCtx } from "./upgrade-project-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

const BRANCH = `jig/upgrade-${RUNNING}`;
const esc = (s: string): string => s.replace(/[.\\/+()]/g, "\\$&");
const PR = "https://github.com/example/example/pull/7";
const MR = "https://gitlab.com/example/example/-/merge_requests/157";

/** The manifest on main records `version` (committed), so the upgrade that follows comes from it and `status` sees it as a newer one. */
function backdate(dir: string, version: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
  git(dir, "commit", "-q", "-am", `back-date to ${version}`);
}

/** A project with an origin, `forge` as the project's forge (committed, as a project setting is), and this person's agent at `level`. */
async function withOrigin(t: TestCtx, level: string, forgeName?: string, from?: string): Promise<{ dir: string; remote: string }> {
  const dir = await unitProject(t);
  if (from !== undefined) backdate(dir, from);
  if (forgeName !== undefined) {
    setConfig(dir, "forge", forgeName);
    git(dir, "commit", "-q", "-am", `fixture: ${forgeName} is the forge`);
  }
  const remote = addBareOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  localConfig(dir, `agent.git: ${level}`);
  localConfig(dir, "upgrade.merge: human");
  return { dir, remote };
}

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-ship", SIDE_BY_SIDE, () => {
test("at agent.git pr the branch is pushed from Jig's tree and kept here, the checkout is not moved, and no forge CLI leaves the request to the person", async (t) => {
  const { dir, remote } = await withOrigin(t, "pr");
  const before = git(dir, "rev-parse", "HEAD");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: forge() });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`pushed ${esc(BRANCH)}`));
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the upgrade branch did not reach origin");
  // The upgrade waits on its branch, which is checked out nowhere, so housekeeping can delete it once it is merged.
  assert.match(both(r), new RegExp(`next: this upgrade is on branch ${esc(BRANCH)}`));
  assert.doesNotMatch(both(r), /back on/);
  assert.match(both(r), /no forge available; the pull request is the human's/);
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "rev-parse", "HEAD"), before);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the local upgrade branch was deleted");
});

test("at agent.git push from another branch the checkout was never moved, so there is nothing to go back to", async (t) => {
  const { dir, remote } = await withOrigin(t, "push");
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: forge() });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`pushed ${esc(BRANCH)}`));
  assert.doesNotMatch(both(r), /back on/);
  assert.equal(branchOf(dir), "task/elsewhere");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true);
});

test("the merge request an upgrade opens on GitLab is in the forge cache at once, replacing the older line for its branch, so `jig status` says it waits", async (t) => {
  const { dir } = await withOrigin(t, "pr", "gitlab", "0.50.0");
  const tab = "\t";
  fs.mkdirSync(path.join(dir, ".ai/runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".ai/runtime/forge-cache"),
    [
      `${BRANCH}${tab}main${tab}closed${tab}-${tab}2026-10-01T00:00:00Z${tab}-${tab}-${tab}-`,
      `task/other${tab}main${tab}open${tab}green${tab}2026-10-01T00:00:00Z${tab}def456${tab}https://gitlab.com/example/example/-/merge_requests/11${tab}-`,
    ].join("\n") + "\n",
  );
  const glab = forge([
    { cmd: "glab", match: "auth status", answer: { code: 0 } },
    { cmd: "glab", match: "mr list", answer: { stdout: "[]\n" } },
    { cmd: "glab", match: "mr create", answer: { stdout: `Creating merge request\n${MR}\n` } },
  ]);
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: glab });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(esc(MR)));
  assert.equal(branchOf(dir), "main");

  const rows = read(dir, ".ai/runtime/forge-cache").split("\n").filter((l) => l !== "" && !l.startsWith("#"));
  assert.equal(rows.length, 2);
  assert.ok((rows[0] as string).startsWith(`${BRANCH}${tab}main${tab}open${tab}-${tab}`), rows[0]);
  assert.ok((rows[0] as string).includes(`${tab}${git(dir, "rev-parse", BRANCH).trim()}${tab}${MR}${tab}-`), rows[0]);
  assert.ok(rows.join("\n").includes(`task/other${tab}main${tab}open${tab}green${tab}2026-10-01T00:00:00Z`));

  const status = await jig(dir, ["status"], { forge: glab });
  assert.match(both(status), new RegExp(`upgrade pull request: ${esc(BRANCH)} into main open as of`));
  assert.match(both(status), new RegExp(`\\(${esc(MR)}\\)`));
});

/**
 * The fake `gh` of `_upgrade_merge_project`: it opens, checks and merges whatever is shipped. Its `pr view` answers with the
 * head of the branch its last `pr create` named (the upgrade is built in Jig's own tree, so the checkout's HEAD is not the
 * shipped commit), its checks pass, and its merge moves the bare remote's main to the commit it was asked to merge.
 */
function mergingForge(dir: string, remote: string): Forge {
  // The branch the last `pr create` named: a newest-by-commit-time pick ties within a second with another upgrade branch.
  let created = "";
  const answer = (args: readonly string[]): ForgeAnswer => {
    switch (`${args[0] ?? ""} ${args[1] ?? ""}`) {
      case "auth status":
        return { code: 0 };
      case "pr list":
        return { stdout: "null\n" };
      case "pr create": {
        const at = args.indexOf("--head");
        if (at >= 0) created = args[at + 1] ?? "";
        return { stdout: `${PR}\n` };
      }
      case "pr view": {
        const head = created !== ""
          ? git(dir, "rev-parse", `refs/heads/${created}`).trim()
          : git(dir, "for-each-ref", "--sort=-committerdate", "--count=1", "--format=%(objectname)", "refs/heads/jig/upgrade-*").trim();
        return { stdout: `false ${head}\n` };
      }
      case "repo view":
        return { stdout: "true true true\n" };
      case "pr checks":
        return { stdout: "pass\n" };
      case "pr merge":
        git(remote, "update-ref", "refs/heads/main", args[4] as string);
        return { code: 0 };
      default:
        return { code: 1, stderr: `unexpected gh call: ${args.join(" ")}\n` };
    }
  };
  return forge([{ cmd: "gh", match: /^/, answer }]);
}

/** `_upgrade_merge_project`: GitHub as the forge, an origin, and agent.git merge with CI given no time to wait. */
async function mergeProject(t: TestCtx, from?: string): Promise<{ dir: string; remote: string; gh: Forge }> {
  const dir = await unitProject(t);
  if (from !== undefined) backdate(dir, from);
  setConfig(dir, "forge", "github");
  git(dir, "commit", "-q", "-am", "fixture: github is the forge");
  const remote = addBareOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  localConfig(dir, "agent.git: merge");
  localConfig(dir, "agent.ci_timeout: 0");
  return { dir, remote, gh: mergingForge(dir, remote) };
}

test("an upgrade merged by Jig leaves no branch here or on origin, and moves the base under the checkout standing on it", async (t) => {
  const { dir, remote, gh } = await mergeProject(t);
  const src = sourceV2();
  const r = await upgrade(dir, ["--from", src], { forge: gh });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.match(both(r), /upgrade: main here moved to/);
  assert.match(both(r), new RegExp(`upgrade: deleted branch ${esc(BRANCH)}`));
  assert.match(both(r), new RegExp(`upgrade: deleted branch ${esc(BRANCH)} on origin`));
  assert.doesNotMatch(both(r), /once it is merged/);
  assert.equal(branchOf(dir), "main");
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), true);
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${esc(paths.fromOs(src))}$`, "m"));
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch is still on origin");
});

test("an upgrade merged from another branch leaves that branch where it was and names what it does to take the upgrade", async (t) => {
  // The branch the person stands on was cut when main was on an older Jig, so it is still on it after the upgrade.
  const { dir, gh } = await mergeProject(t, "0.50.0");
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh });
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /back on/);
  assert.match(both(r), new RegExp(`next: task/elsewhere is still on Jig 0\\.50\\.0; it takes Jig ${esc(RUNNING)} when you next merge main into it`));
  assert.match(both(r), /\(`git merge main`\)/);
  assert.match(both(r), /`git merge main`/);
  assert.equal(branchOf(dir), "task/elsewhere");
  assert.equal(hasRef(dir, "refs/heads/task/elsewhere"), true, "a branch that is not Jig's was deleted");
});

test("with git.delete_merged_branches off the merged upgrade keeps its branch, here and on origin", async (t) => {
  const { dir, remote, gh } = await mergeProject(t);
  localConfig(dir, "git.delete_merged_branches: false");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.doesNotMatch(both(r), /deleted branch/);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the local branch was deleted");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "origin's branch was deleted");
});
});
