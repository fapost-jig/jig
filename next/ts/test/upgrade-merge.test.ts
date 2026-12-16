// What an upgrade built in Jig's own tree does with the pull request it opens and with the branches it finds (core/install/upgrade.ts
// `finishTree`, `openTree`, `unmerged`, `fallBack`, `shipBranch`): `upgrade.merge` says who merges (agent: Jig, in the tree, at any
// `agent.git`; human: the person), a repeat carries an unmerged upgrade on, a branch with commits that are not Jig's is never sent, an
// older version's branch is left where it is, a dirty checkout is not in the way, a project that ignores a framework path or whose
// pre-commit hook needs its installed dependencies is worked in the checkout instead, and the base is not moved under a running `jig verify`
// or from under a worktree that holds it. The forge is a fake `gh` that opens, checks and merges what is shipped.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself,
// adr-20260930-an-upgrade-is-a-unit-of-work. A "newer source" declares the running version, so the running code does the work itself.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import {
  BRANCH,
  PR,
  addWorktree,
  esc,
  ignorePath,
  listed,
  mergeProject,
  preCommitHook,
  setLocal,
  treeGone,
} from "./upgrade-scenario-helpers.ts";
import {
  PATH_NO_JIG,
  addBareOrigin,
  both,
  branchOf,
  git,
  hasRef,
  jig,
  localConfig,
  read,
  sharedSource,
  sourceV2,
  unitProject,
  upgrade,
  writeFile,
  exists,
} from "./upgrade-project-helpers.ts";
import { setConfig } from "./config-helpers.ts";
import { forge } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

const NO_GLOBAL = { PATH: PATH_NO_JIG };
const errorOf = (out: string): { code: string; message: string } => (JSON.parse(out) as { error: { code: string; message: string } }).error;
const dataOf = (out: string): Record<string, unknown> & { git: Record<string, unknown> } => (JSON.parse(out) as { data: Record<string, unknown> & { git: Record<string, unknown> } }).data;
const cache = (dir: string): string => read(dir, ".ai/runtime/forge-cache");

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-merge", SIDE_BY_SIDE, () => {
test("an upgrade at agent.git pr merges itself in its own tree, and the merge is in the forge cache at once", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr");
  const before = git(dir, "rev-parse", "main");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, new RegExp(`^upgrade: working on branch ${esc(BRANCH)}, cut from main$`, "m"));
  assert.match(r.out, /^upgrade: shipping at merge \(upgrade\.merge\)$/m);
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.match(both(r), new RegExp(`upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.match(both(r), new RegExp(`upgrade: deleted branch ${esc(BRANCH)} on origin`));
  assert.match(both(r), /upgrade: main here moved to/);
  assert.doesNotMatch(both(r), /back on main/);
  assert.equal(branchOf(dir), "main");
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.notEqual(git(dir, "rev-parse", "main"), before, "main did not move");
  assert.match(read(dir, ".ai/manifest"), /^jig\.version: /m);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch is still on origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.ok(cache(dir).includes(BRANCH) && cache(dir).includes("merged"), cache(dir));
});

test("with no agent.git set the upgrade merges itself too: upgrade.merge, not agent.git, decides who merges", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "none");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.equal(gh.merges.length, 1);
});

test("upgrade.merge human opens the pull request and does not merge; at agent.git push it only pushes", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "merge");
  localConfig(dir, "upgrade.merge: human");
  const before = git(dir, "rev-parse", "main");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /^upgrade: shipping at merge \(agent\.git\)$/m);
  assert.match(both(r), new RegExp(`pr ${esc(PR)}`));
  assert.doesNotMatch(both(r), /merged https:\/\//);
  assert.match(both(r), new RegExp(`next: this upgrade is on branch ${esc(BRANCH)}`));
  assert.equal(gh.merges.length, 0, "a human's merge was made");
  assert.equal(git(dir, "rev-parse", "main"), before);
  assert.equal(branchOf(dir), "main");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the branch did not reach origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.match(cache(dir), /open/);

  const push = await mergeProject(t, "push");
  localConfig(push.dir, "upgrade.merge: human");
  const p = await upgrade(push.dir, ["--from", sourceV2()], { forge: push.gh.forge, env: NO_GLOBAL });
  assert.equal(p.code, 0, both(p));
  assert.match(both(p), new RegExp(`pushed ${esc(BRANCH)}`));
  assert.doesNotMatch(both(p), /pr https:\/\//);
  assert.match(both(p), /the pull request is yours/);
  assert.deepEqual(treeGone(push.dir), { tree: false, lock: false });
});

test("a value of upgrade.merge that is not agent or human merges nothing", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  localConfig(dir, "upgrade.merge: sometimes");
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`pr ${esc(PR)}`));
  assert.doesNotMatch(both(r), /merged https:\/\//);
  assert.equal(gh.merges.length, 0);
});

test("a dirty checkout on a task branch is left alone by an upgrade built in Jig's tree, and a dry run says nothing would stop it", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr", "0.50.0");
  const src = sourceV2();
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  fs.appendFileSync(path.join(dir, "README.md"), "work in progress\n");
  const readme = read(dir, "README.md");
  const head = git(dir, "rev-parse", "HEAD");
  const before = git(dir, "rev-parse", "main");

  const r = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.equal(branchOf(dir), "task/elsewhere");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(read(dir, "README.md"), readme);
  assert.equal(exists(dir, ".claude/skills/jig-newthing"), false, "the checkout was written to");
  assert.notEqual(git(dir, "rev-parse", "main"), before, "the base did not move");
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.match(both(r), /next: task\/elsewhere is still on Jig/);
  assert.match(both(r), /git merge main/);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  // A dry run of the same says nothing would stop it: Jig's tree asks nothing of the checkout.
  const dry = await upgrade(dir, ["--dry-run", "--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.ok(dry.out.includes('"would_stop":[]'), dry.out);
});

test("with no origin an upgrade works in the checkout, so a dirty checkout still refuses it", async (t) => {
  const dir = await unitProject(t);
  localConfig(dir, "agent.git: pr");
  fs.appendFileSync(path.join(dir, "README.md"), "\n# local edit\n");
  const dry = await upgrade(dir, ["--dry-run", "--from", sourceV2(), "--json"]);
  assert.ok(dry.out.includes("the working tree has uncommitted changes"), dry.out);
  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /uncommitted changes/);
});

test("an older version's branch is not continued: it is named as superseded and left where it is, with the person's commit on it", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr");
  git(dir, "checkout", "-q", "-b", "jig/upgrade-0.41.0");
  writeFile(dir, "human.txt", "human commit\n");
  git(dir, "add", "human.txt");
  git(dir, "commit", "-q", "-m", "a commit of a person on an old upgrade branch");
  git(dir, "push", "-q", "origin", "jig/upgrade-0.41.0");
  const old = git(dir, "rev-parse", "HEAD");

  const r = await upgrade(dir, ["--from", sourceV2()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`working on branch ${esc(BRANCH)}, cut from main`));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.match(both(r), /note: jig\/upgrade-0\.41\.0 \(here, origin\) is superseded/);
  assert.match(both(r), /next: jig\/upgrade-0\.41\.0 is an older upgrade branch and is no longer needed; `git checkout main`/);
  assert.equal(branchOf(dir), "jig/upgrade-0.41.0");
  assert.equal(git(dir, "rev-parse", "HEAD"), old);
  assert.equal(exists(dir, "human.txt"), true);
  assert.equal(hasRef(remote, "refs/heads/jig/upgrade-0.41.0"), true, "the old branch was deleted on origin");

  const dry = await upgrade(dir, ["--dry-run", "--from", sourceV2(), "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.ok(dry.out.includes('"would_stop":[]'), dry.out);
});

test("in the checkout a run does not stay on another version's branch: the upgrade is cut from the base", async (t) => {
  const dir = await unitProject(t);
  localConfig(dir, "agent.git: commit");
  git(dir, "checkout", "-q", "-b", "jig/upgrade-0.41.0");
  const r = await upgrade(dir, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`working on branch ${esc(BRANCH)}, cut from main`));
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(git(dir, "rev-list", "--count", `jig/upgrade-0.41.0..HEAD~1`).trim(), "0");
});

test("an upgrade not merged says why and keeps its pull request open; a repeat finds checks that run none or none finished", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  const src = sourceV2();
  gh.checks = "fail\n";

  const r = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /not merged: a check failed/);
  assert.ok(r.out.includes('"merged":false'), r.out);
  assert.ok(r.out.includes('"not_merged":{"code":"ci-red","reason":"a check failed"}'), r.out);
  assert.ok(r.out.includes('"merge_by":"agent"'), r.out);
  assert.ok(r.out.includes('"level_key":"upgrade.merge"'), r.out);
  assert.ok(r.out.includes('"base":null'), r.out);
  assert.match(cache(dir), /open/);
  assert.match(r.err, /Run `jig upgrade` again to carry it on/);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the local branch was deleted");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  // No checks at all: CI checked nothing.
  gh.checks = "";
  git(dir, "branch", "-q", "-D", BRANCH);
  git(dir, "push", "-q", "origin", `:refs/heads/${BRANCH}`);
  const none = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.ok(none.out.includes('"code":"ci-none"'), none.out);
});

test("a repeat carries an unmerged upgrade on: the branch is found here, the merge is asked for the commit that was shipped", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr", "0.50.0");
  const src = sourceV2();
  gh.checks = "pending\n";

  const first = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(first.code, 0, both(first));
  assert.match(both(first), /not merged: the checks did not finish within 0 minutes/);
  assert.equal(gh.merges.length, 0);
  const tip = git(dir, "rev-parse", `refs/heads/${BRANCH}`).trim();

  gh.checks = "pass\n";
  const again = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(again.code, 0, both(again));
  assert.match(both(again), new RegExp(`the upgrade to .* is already on branch ${esc(BRANCH)}; carrying it on`));
  assert.match(both(again), new RegExp(`merged ${esc(PR)}`));
  assert.ok((gh.merges[0] ?? "").includes(`--match-head-commit ${tip}`), gh.merges.join("\n"));
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});

// Issue #903: the run that ends ci-red is run again, and that run's manual steps are the ones an agent reports.
test("a repeat that carries on an upgrade which placed the bundle names the linter ignore again", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr", "0.50.0");
  git(dir, "rm", "-q", ".ai/scripts/jig.mjs");
  writeFile(dir, "eslint.config.mjs", "export default [];\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a project before the bundle, with a linter");
  git(dir, "push", "-q", "origin", "main");
  const src = sourceV2();
  const eslintStep = (steps: unknown): boolean => (steps as string[]).some((s) => s.startsWith("Add `.ai/scripts/**` to ESLint's ignores"));
  gh.checks = "fail\n";

  const first = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(first.code, 0, first.err);
  assert.ok(eslintStep(dataOf(first.out)["manual_steps"]), first.out);

  const again = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(again.code, 0, again.err);
  assert.match(both(again), /carrying it on/);
  assert.ok(eslintStep(dataOf(again.out)["manual_steps"]), again.out);
});

test("a repeat does not send what is not Jig's: a commit of a person is never pushed, whatever its subject or whether origin has it", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr", "0.50.0");
  const src = sourceV2();
  git(dir, "branch", BRANCH, "main");
  git(dir, "checkout", "-q", BRANCH);
  writeFile(dir, "mine.txt", "mine\n");
  git(dir, "add", "mine.txt");
  git(dir, "commit", "-q", "-m", "my own work");
  git(dir, "checkout", "-q", "main");

  const r = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "branch-has-other-commits");
  assert.ok(errorOf(r.out).message.includes(`${BRANCH} carries commits Jig did not write`), r.out);
  assert.equal(gh.merges.length, 0);
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "a commit that is not Jig's was pushed");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  // At the person's own agent.git merge, the grant is there.
  setLocal(dir, "agent.git", "merge");
  const granted = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(granted.code, 0, both(granted));
  assert.match(both(granted), new RegExp(`merged ${esc(PR)}`));

  // A commit whose subject imitates Jig's, already on origin, is judged by who wrote it, not by its subject or where it is.
  const other = await mergeProject(t, "pr", "0.50.0");
  git(other.dir, "branch", BRANCH, "main");
  git(other.dir, "checkout", "-q", BRANCH);
  writeFile(other.dir, "mine.txt", "mine\n");
  git(other.dir, "add", "mine.txt");
  git(other.dir, "commit", "-q", "-m", "Upgrade Jig 0.1.0 -> 9.9.9");
  git(other.dir, "push", "-q", "origin", BRANCH);
  git(other.dir, "checkout", "-q", "main");
  const j = await upgrade(other.dir, ["--from", src, "--json"], { forge: other.gh.forge, env: NO_GLOBAL });
  assert.equal(j.code, 1);
  assert.equal(errorOf(j.out).code, "branch-has-other-commits");
  assert.equal(other.gh.merges.length, 0);

  // A branch that is only on origin is refused the same way, and no local branch is made from it.
  const only = await mergeProject(t, "pr", "0.50.0");
  git(only.dir, "branch", BRANCH, "main");
  git(only.dir, "checkout", "-q", BRANCH);
  writeFile(only.dir, "mine.txt", "mine\n");
  git(only.dir, "add", "mine.txt");
  git(only.dir, "commit", "-q", "-m", "my own work");
  git(only.dir, "push", "-q", "origin", BRANCH);
  git(only.dir, "checkout", "-q", "main");
  git(only.dir, "branch", "-q", "-D", BRANCH);
  const o = await upgrade(only.dir, ["--from", src, "--json"], { forge: only.gh.forge, env: NO_GLOBAL });
  assert.equal(o.code, 1);
  assert.equal(errorOf(o.out).code, "branch-has-other-commits");
  assert.equal(listed(only.dir, "jig/upgrade-*"), "", "a local branch was made from origin's");
  assert.equal(only.gh.merges.length, 0);
});

test("upgrade.merge human still refuses a branch that is not merged yet", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr", "0.50.0");
  localConfig(dir, "upgrade.merge: human");
  const src = sourceV2();
  git(dir, "branch", BRANCH, "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "x");
  git(dir, "checkout", "-q", BRANCH);
  git(dir, "commit", "-q", "--allow-empty", "-m", "Upgrade Jig 0 -> 9.9.9");
  git(dir, "checkout", "-q", "main");

  const r = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), new RegExp(`is already on branch ${esc(BRANCH)}, which has not been merged into main yet`));
});

test("a second clone reads origin's branch names: the upgrade a first clone left unmerged is carried on there, under the same name", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr", "0.50.0");
  const src = sourceV2();
  gh.checks = "pending\n";
  const first = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(first.code, 0, both(first));
  assert.match(both(first), /not merged: the checks did not finish/);
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the branch is not on origin");

  const two = tmpDir(t);
  fs.rmSync(two, { recursive: true, force: true });
  git(path.dirname(two), "clone", "-q", "-b", "main", remote, two);
  gh.checks = "pass\n";
  const r = await upgrade(two, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), new RegExp(`is already on branch ${esc(BRANCH)}; carrying it on`));
  assert.match(both(r), new RegExp(`merged ${esc(PR)}`));
  assert.equal(listed(two, `${BRANCH}-*`), "", "a second name was cut");
});

// --- a project that ignores a framework path, or whose pre-commit hook needs its installed dependencies -------------------------------

const IGNORED = ".codex/skills/jig-newthing/SKILL.md";

test("a project that ignores a framework path is worked in the checkout: a dry run says so and touches nothing, a real run opens the pull request and never merges at upgrade.merge human", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr", "0.50.0");
  ignorePath(dir, ".codex/skills/jig-newthing/");
  localConfig(dir, "upgrade.merge: human");
  const src = sourceV2();
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "-b", "task/x");
  const branchesBefore = git(dir, "branch", "--list");

  // Read-only: a dry run and the reads that ask it.
  const dry = await upgrade(dir, ["--dry-run", "--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.err, /a real upgrade would work in your checkout, not in Jig's tree/);
  assert.equal(branchOf(dir), "task/x");
  await jig(dir, ["status"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(branchOf(dir), "task/x");
  assert.equal(git(dir, "branch", "--list"), branchesBefore);
  assert.equal(exists(dir, IGNORED), false);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  git(dir, "checkout", "-q", "main");
  const r = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), /note: this project's \.gitignore ignores framework files the upgrade places \(\.codex\/skills\/jig-newthing\/SKILL\.md\)/);
  assert.match(both(r), new RegExp(`working on branch ${esc(BRANCH)}, cut from main`));
  assert.doesNotMatch(both(r), /shipping at merge/);
  assert.doesNotMatch(both(r), /not committed/);
  assert.doesNotMatch(both(r), /merged https:\/\//);
  assert.equal(gh.merges.length, 0);
  assert.equal(exists(dir, IGNORED), true);
  assert.notEqual(head, git(dir, "rev-parse", BRANCH).trim(), "nothing was committed");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  // An ordinary in-checkout upgrade waiting for its merge: a rerun is the usual refusal.
  const again = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(again.code, 1, both(again));
  assert.match(both(again), /has not been merged into main yet/);
  assert.doesNotMatch(both(again), /not committed/);
});

test("the fallback to the checkout reports itself in the envelope, and agent.git merge merges there unless upgrade.merge says human", async (t) => {
  const merging = await mergeProject(t, "merge");
  ignorePath(merging.dir, ".codex/skills/jig-newthing/");
  const src = sourceV2();
  const r = await upgrade(merging.dir, ["--from", src, "--json"], { forge: merging.gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"level":"merge"'), r.out);
  assert.ok(r.out.includes(`"level_key":"agent.git","path":"checkout","ignored":["${IGNORED}"],"fell_back":"gitignored"`), r.out);
  assert.ok(r.out.includes('"merged":true'), r.out);
  assert.equal(exists(merging.dir, IGNORED), true);
  const again = await upgrade(merging.dir, ["--from", src], { forge: merging.gh.forge, env: NO_GLOBAL });
  assert.equal(again.code, 0, both(again));
  assert.match(both(again), /nothing changed/);

  const human = await mergeProject(t, "merge");
  ignorePath(human.dir, ".codex/skills/jig-newthing/");
  localConfig(human.dir, "upgrade.merge: human");
  const h = await upgrade(human.dir, ["--from", src, "--json"], { forge: human.gh.forge, env: NO_GLOBAL });
  assert.equal(h.code, 0, h.err);
  assert.ok(h.out.includes('"path":"checkout"'), h.out);
  assert.ok(h.out.includes('"merge_by":"human"'), h.out);
  assert.ok(h.out.includes('"merged":false'), h.out);
  assert.equal(human.gh.merges.length, 0);
  assert.equal(exists(human.dir, IGNORED), true);
});

test("carrying a run on reports the tree path, with nothing ignored and no fall-back", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr", "0.50.0");
  ignorePath(dir, ".codex/skills/jig-newthing/");
  const src = sourceV2();
  const first = await upgrade(dir, ["--from", src], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(first.code, 0, both(first));
  assert.equal(gh.merges.length, 0);
  git(dir, "checkout", "-q", "main");

  const r = await upgrade(dir, ["--from", src, "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"path":"tree","ignored":[],"fell_back":null'), r.out);
});

test("upgrade.merge human never merges, whatever agent.git is: only the pull request is opened", async (t) => {
  const dir = await unitProject(t);
  setConfig(dir, "forge", "github");
  git(dir, "commit", "-q", "-am", "github");
  addBareOrigin(t, dir);
  setLocal(dir, "agent.git", "merge");
  localConfig(dir, "upgrade.merge: human");
  // A forge that opens a pull request and answers nothing else: any other call fails the test.
  const only = forge([
    { cmd: "gh", match: "auth status", answer: { code: 0 } },
    { cmd: "gh", match: "pr list", answer: { stdout: "null\n" } },
    { cmd: "gh", match: "pr create", answer: { stdout: `${PR}\n` } },
  ]);
  const r = await upgrade(dir, ["--from", sourceV2()], { forge: only, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /merged https:\/\//);
  assert.equal(only.calls.filter((c) => /pr (merge|view|checks)/.test(c)).length, 0, only.calls.join("\n"));
});

/** A hook that refuses where the project's installed dependencies (`node_modules/ok`) are missing: in Jig's tree, never in the checkout. */
function needsDependencies(dir: string): void {
  fs.appendFileSync(path.join(dir, ".git/info/exclude"), "node_modules/\n");
  writeFile(dir, "node_modules/ok", "");
  preCommitHook(dir, '[ -f node_modules/ok ] || { echo "lint needs the project dependencies" >&2; exit 1; }');
}

test("a pre-commit hook that refuses in Jig's tree sends the upgrade to the checkout, where the project's dependencies are, and the hook's own words are not repeated", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  localConfig(dir, "upgrade.merge: human");
  const head = git(dir, "rev-parse", "HEAD");
  needsDependencies(dir);

  const r = await upgrade(dir, ["--from", sourceV2(), "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  assert.ok(
    r.err.includes(
      "note: the project's pre-commit hook refused the commit in Jig's tree, which has none of the project's installed dependencies; the upgrade works in your checkout instead, where it has them",
    ),
    r.err,
  );
  assert.ok(!r.err.includes("lint needs the project dependencies") && !r.out.includes("lint needs the project dependencies"));
  assert.ok(r.out.includes('"path":"checkout","ignored":[],"fell_back":"pre-commit-hook"'), r.out);
  assert.ok(r.out.includes(`"branch":"${BRANCH}"`), r.out);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.doesNotMatch(git(dir, "worktree", "list"), /jig\/tree/);
  assert.notEqual(head, git(dir, "rev-parse", BRANCH).trim(), "nothing was committed on the branch");
  assert.equal(git(dir, "log", "-1", "--format=%s", BRANCH).slice(0, 11), "Upgrade Jig");
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).length, 0);
});

test("the checkout fallback of a refusing hook ships only as far as agent.git allows: none leaves the upgrade staged, unpushed and unmerged", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "none");
  needsDependencies(dir);
  const r = await upgrade(dir, ["--from", sourceV2(), "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  const d = dataOf(r.out);
  assert.equal(d["outcome"], "staged");
  assert.equal(d.git["level"], "none");
  assert.ok(r.out.includes('"level_key":"agent.git","path":"checkout","ignored":[],"fell_back":"pre-commit-hook","merge_by":"agent"'), r.out);
  assert.equal(d.git["pushed"], false);
  assert.equal(d.git["merged"], false);
  assert.equal(branchOf(dir), BRANCH);
  assert.notEqual(git(dir, "diff", "--cached", "--name-only"), "", "the upgrade was not left staged");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch was pushed");
  assert.equal(gh.merges.length, 0);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});

test("a hook that refuses in the checkout too leaves the branch and says so; a checkout busy with other work stops the fallback before it starts", async (t) => {
  const refusing = await mergeProject(t, "pr");
  preCommitHook(refusing.dir, 'echo "hook says no" >&2\nexit 1');
  const r = await upgrade(refusing.dir, ["--from", sourceV2()], { forge: refusing.gh.forge, env: NO_GLOBAL });
  assert.notEqual(r.code, 0, "the upgrade should have failed");
  assert.match(both(r), /the upgrade works in your checkout instead/);
  assert.match(both(r), /git commit failed/);
  assert.equal(branchOf(refusing.dir), BRANCH);
  assert.deepEqual(treeGone(refusing.dir), { tree: false, lock: false });
  assert.equal(refusing.gh.merges.length, 0);

  const busy = await mergeProject(t, "pr");
  preCommitHook(busy.dir, "exit 1");
  fs.appendFileSync(path.join(busy.dir, ".gitignore"), "work\n");
  const head = git(busy.dir, "rev-parse", "HEAD");
  const b = await upgrade(busy.dir, ["--from", sourceV2(), "--json"], { forge: busy.gh.forge, env: NO_GLOBAL });
  assert.equal(b.code, 1);
  assert.equal(errorOf(b.out).code, "upgrade-blocked");
  assert.ok(errorOf(b.out).message.includes("the working tree has uncommitted changes"), b.out);
  assert.equal(git(busy.dir, "rev-parse", "HEAD"), head);
  assert.equal(branchOf(busy.dir), "main");
  assert.match(git(busy.dir, "status", "--porcelain"), / M \.gitignore/);
  assert.equal(listed(busy.dir, "jig/upgrade-*"), "", "a branch was left behind");
  assert.deepEqual(treeGone(busy.dir), { tree: false, lock: false });
});

test("a commit refused with no hook to blame stays commit-refused, naming git's refusal in Jig's tree, and leaves nothing behind", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  git(dir, "config", "commit.gpgsign", "true");
  git(dir, "config", "gpg.program", path.join(dir, "no-such-gpg-program"));
  const r = await upgrade(dir, ["--from", sourceV2(), "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "commit-refused");
  assert.ok(r.out.includes("not committed: git refused the commit in Jig's tree: "), r.out);
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was left behind");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).length, 0);
});

// --- what is running or holding the checkout --------------------------------------------------------------------------------------

test("an upgrade refuses while a write holds the clone's lock, and cuts no branch", async (t) => {
  const { dir, gh } = await mergeProject(t, "pr");
  writeFile(dir, ".ai/runtime/writes/lock/busy/run", `checkout: ${dir}\npid: ${process.ppid}\n`);
  const r = await upgrade(dir, ["--from", sourceV2(), "--json"], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 1);
  assert.equal(errorOf(r.out).code, "write-busy");
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was cut");
  assert.equal(exists(dir, ".ai/runtime/writes/lock/busy/run"), true, "the other write's lock was taken away");
});

test("the base is not moved under a running `jig verify`, nor from under a worktree that holds it, and the merge still stands", async (t) => {
  const verifying = await mergeProject(t, "pr");
  writeFile(verifying.dir, ".ai/runtime/verify/busy/run", `checkout: ${verifying.dir}\npid: ${process.ppid}\n`);
  const before = git(verifying.dir, "rev-parse", "main");
  const r = await upgrade(verifying.dir, ["--from", sourceV2(), "--json"], { forge: verifying.gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, new RegExp(`merged ${esc(PR)}`));
  assert.match(r.err, /next: main here has not moved, because `jig verify` is running in this checkout/);
  assert.ok(r.out.includes('"base":"verify-running"'), r.out);
  assert.equal(git(verifying.dir, "rev-parse", "main"), before);
  assert.equal(git(verifying.remote, "rev-parse", "main"), git(verifying.dir, "rev-parse", "origin/main"));

  const elsewhere = await mergeProject(t, "pr");
  git(elsewhere.dir, "checkout", "-q", "-b", "task/elsewhere");
  addWorktree(t, elsewhere.dir, "main");
  const e = await upgrade(elsewhere.dir, ["--from", sourceV2(), "--json"], { forge: elsewhere.gh.forge, env: NO_GLOBAL });
  assert.equal(e.code, 0, e.err);
  assert.ok(e.out.includes('"base":"checked-out-elsewhere"'), e.out);
  assert.match(e.err, /next: main here has not moved/);
});

test("an upgrade with nothing to change in Jig's own tree leaves nothing: no branch here or on origin, and from a task branch it names the base to merge", async (t) => {
  const { dir, remote, gh } = await mergeProject(t, "pr");
  const head = git(dir, "rev-parse", "HEAD");
  const r = await upgrade(dir, ["--from", sharedSource()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), /upgrade: nothing changed/);
  assert.doesNotMatch(both(r), /shipping at/);
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was cut here");
  assert.equal(git(remote, "branch", "--list", "jig/upgrade-*").trim(), "", "a branch reached origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(branchOf(dir), "main");
  assert.equal(gh.merges.length, 0);

  git(dir, "checkout", "-q", "-b", "task/behind");
  const behind = await upgrade(dir, ["--from", sharedSource()], { forge: gh.forge, env: NO_GLOBAL });
  assert.equal(behind.code, 0, both(behind));
  assert.match(both(behind), /upgrade: nothing changed/);
  assert.match(both(behind), /next: main already has this version/);
  assert.match(both(behind), /git merge main/);
  assert.equal(branchOf(dir), "task/behind");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});
});
