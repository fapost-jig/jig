// `jig task land` and the landing of `jig task ship` at agent.git merge on the staging flow: whose word lands a pull
// request without a review, what waits for a review, a conflict stopped in a temporary tree and its resolution, what a
// closed, draft or merged pull request answers, GitLab's reading, and the `land` row of the actions table
// (adr-20261111-a-task-lands-on-staging-through-its-pull-request). Moved from tests/task.t.sh (task bash-tests-to-ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { rawCacheRows } from "./hk-tree-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { git, state, taskDir } from "./task-helpers.ts";
import path from "node:path";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";
const MR = "https://gitlab.example/example/example/-/merge_requests/99";

/** Rewrite the task's state file. */
function rewriteState(s: Ship, fn: (text: string) => string): void {
  const f = path.join(taskDir(s.dir, "T-1"), "state");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
}

const taskFile = (s: Ship, name: string): string => path.join(taskDir(s.dir, "T-1"), name);

test("nobody answers in the task's own unattended run, on or stopped, and a person's own landing is not refused for it", async (t) => {
  const s = await shipSetup(t, "merge");
  s.local("autopilot.unattended", "true");
  await s.ok("task", "autopilot", "T-1", "start");

  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.all.includes(`not landed: ${PR} is not approved (no review) and an unattended run waits; T-1 waits for review`),
    r.all,
  );
  assert.equal(s.stub.mergeArgv, undefined);

  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 1, r.all);
  assert.ok(
    r.all.includes(
      `task land: --without-review: nobody answers in an unattended run, so ${PR} waits for review; the person lands it themselves: jig task land T-1 --by human --without-review`,
    ),
    r.all,
  );

  // A stopped unattended run still has nobody to answer.
  rewriteState(s, (x) => x.replace(/^autopilot: on$/m, "autopilot: stopped"));
  assert.match(state(s.dir, "T-1"), /autopilot: stopped/);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /task land: --without-review: nobody answers in an unattended run/);
  assert.equal(s.stub.mergeArgv, undefined);

  // The person's own landing is somebody answering.
  r = await s.run("task", "land", "T-1", "--by", "human", "--json", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.ok(!(r.out + r.err).includes("nobody answers"), r.all);
  assert.ok(r.out.includes('"without_review":"person"'), r.out);
});

test("an unattended clone with no run of the task's own takes the person's word, and a run that is over no longer speaks for the task", async (t) => {
  let s = await shipSetup(t, "merge");
  s.local("autopilot.unattended", "true");

  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(
    r.out.includes(
      `task ship: ${PR} is not approved (no review). Ask the person: land without review — jig task land T-1 --without-review — or wait for review (the pull request stays open)`,
    ),
    r.out,
  );
  assert.ok(!r.out.includes("an unattended run waits"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes("nobody answers"), r.all);
  assert.ok(r.out.includes(`task land: landing ${PR} without an approval (no review), at the person's word (--without-review)`), r.out);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  assert.ok(s.stub.commentBody?.includes("Landed without an approval, at the person's word."), s.stub.commentBody);
  // The forge cache already says the pull request is merged, without a list call.
  assert.deepEqual(rawCacheRows(s.dir)[0]?.slice(0, 3).concat(rawCacheRows(s.dir)[0]?.slice(6, 7) ?? []), ["task/T-1", "staging", "merged", PR]);

  // A run that is over — ended, or taken over by a person — no longer speaks for the task.
  s = await shipSetup(t, "merge");
  s.local("autopilot.unattended", "true");
  await s.ok("task", "autopilot", "T-1", "start");
  r = await s.run(...SHIP);
  assert.ok(r.out.includes("an unattended run waits"), r.all);
  rewriteState(s, (x) => x.replace(/^autopilot: on$/m, "autopilot: done"));
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("at the person's word (--without-review)"), r.out);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
});

test("git.staging_review require waits for an approval, an unattended clone with no run too; none lands without asking", async (t) => {
  const require = "git.flow: staging\ngit.staging_branch: staging\ngit.staging_review: require";
  let s = await shipSetup(t, "merge", require);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`not landed: ${PR} is not approved (no review) and git.staging_review is require; T-1 waits for review`), r.out);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`task land: --without-review: git.staging_review is require, so ${PR} waits for an approval`), r.all);
  s.stub.review = "APPROVED|APPROVED";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);

  // `require` waits in an unattended clone too, run or no run.
  s = await shipSetup(t, "merge", require);
  s.local("autopilot.unattended", "true");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("and git.staging_review is require; T-1 waits for review"), r.out);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`task land: --without-review: git.staging_review is require, so ${PR} waits for an approval`), r.all);
  assert.equal(s.stub.mergeArgv, undefined);

  // `none` lands without asking the forge for an approval.
  s = await shipSetup(t, "merge", "git.flow: staging\ngit.staging_branch: staging\ngit.staging_review: none");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landing ${PR} without an approval: git.staging_review is none`), r.out);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  assert.ok(!s.calls().includes("reviewDecision"), s.calls());
});

test("a task cut from an epic is not landed on staging, whoever's word it is", async (t) => {
  const s = await shipSetup(t, "merge");
  s.local("autopilot.unattended", "true");
  await s.run(...SHIP);
  await s.jig("task", "autopilot", "T-1", "start"); // parked at the staging branch: it does not start, as in bash
  s.git("branch", "-q", "epic/x", "main");
  rewriteState(s, (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task land: T-1 is cut from epic/x, not main; the staging flow does not apply to it"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("the person's word to land without review is for one attempt: a red check ends it, a landing ends it, and abort forgets it", async (t) => {
  let s = await shipSetup(t, "merge");
  s.stub.checks = "fail";
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /not landed: a check failed/);
  assert.ok(!fs.existsSync(taskFile(s, "land-without-review")));
  s.stub.checks = "pass";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /Ask the person/);

  s = await shipSetup(t, "merge");
  r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  assert.ok(!fs.existsSync(taskFile(s, "land-without-review")));
  // A later ship of the same task asks again.
  fs.writeFileSync(path.join(s.dir, "more.txt"), "more\n");
  s.git("add", "more.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /Ask the person/);

  // Aborting a conflict forgets the word.
  s = await shipSetup(t, "merge");
  s.stub.mergeable = "CONFLICTING";
  s.stagingCommit("ship.txt", "staging change");
  await s.run(...SHIP);
  r = await s.run("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 5, r.all);
  assert.ok(fs.existsSync(taskFile(s, "land-without-review")));
  r = await s.run("task", "land", "T-1", "--abort");
  assert.equal(r.code, 0, r.all);
  assert.ok(!fs.existsSync(taskFile(s, "land-without-review")));
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /Ask the person/);
});

test("the person's word stands across the conflict: --resolved does not ask again, and the word goes with the landing", async (t) => {
  for (const unattendedClone of [false, true]) {
    const s = await shipSetup(t, "merge");
    if (unattendedClone) s.local("autopilot.unattended", "true");
    s.stub.mergeable = "CONFLICTING";
    s.stagingCommit("ship.txt", "staging change");

    let r = await s.run(...SHIP);
    assert.equal(r.code, 3, r.all);
    r = await s.run("task", "land", "T-1", "--without-review");
    assert.equal(r.code, 5, r.all);
    assert.ok(fs.existsSync(taskFile(s, "land-without-review")));
    const note = s.resolve();

    r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
    assert.equal(r.code, 0, r.all);
    assert.ok(!r.all.includes("Ask the person"), r.all);
    assert.ok(r.out.includes(`landed ${PR} on staging by a direct merge`), r.out);
    assert.ok(s.stub.commentBody?.includes("Landed without an approval, at the person's word."), s.stub.commentBody);
    assert.ok(!fs.existsSync(taskFile(s, "land-without-review")));
  }
});

test("a conflict stops for the agent in a temporary tree of origin's staging branch and the person's checkout is not touched", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  const tree = s.landTree();

  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  assert.ok(r.out.includes(`task ship: task/T-1 conflicts with staging; resolve in ${tree}:`), r.out);
  assert.ok(r.out.includes("  ship.txt"), r.out);
  assert.ok(r.out.includes("jig task land T-1 --resolved --note-file <file>"), r.out);
  assert.notEqual(git(tree, "rev-parse", "--verify", "--quiet", "MERGE_HEAD").trim(), "", "the merge must be in progress in the tree");
  assert.equal(git(tree, "rev-parse", "MERGE_HEAD").trim(), s.git("rev-parse", "task/T-1").trim());
  assert.equal(git(tree, "rev-parse", "HEAD").trim(), s.git("rev-parse", "origin/staging").trim());
  assert.equal(s.git("symbolic-ref", "--short", "HEAD").trim(), "task/T-1");
  assert.equal(s.git("status", "--porcelain", "--untracked-files=no").trim(), "");
  assert.ok(!fs.existsSync(path.join(s.dir, ".git", "MERGE_HEAD")), "no merge in the person's checkout");
  assert.equal(s.stub.mergeArgv, undefined);

  // Asked again, the same stop: nothing started over.
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 5, r.all);
  assert.ok(r.out.includes(`task land: task/T-1 conflicts with staging; resolve in ${tree}:`), r.out);
});

test("--resolved takes only a finished resolution with a note, and a branch that moved is refused", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  const tree = s.landTree();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  const note = `${s.dir}.note`;
  fs.writeFileSync(note, "note\n");

  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`path(s) in ${tree} are still unmerged or not added:`), r.all);
  assert.ok(r.all.includes("  ship.txt"), r.all);

  git(tree, "add", "ship.txt");
  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`task land: conflict markers left in ${tree}:`), r.all);

  const empty = `${s.dir}.empty`;
  fs.writeFileSync(empty, "");
  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", empty);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task land: --resolved needs --note-file with how each conflict was resolved"), r.all);

  s.resolve();
  fs.writeFileSync(path.join(s.dir, "more.txt"), "more\n");
  s.git("add", "more.txt");
  s.git("commit", "-q", "-m", "T-1: more");
  s.git("push", "-q", "origin", "task/T-1");
  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task land: task/T-1 moved since the merge started"), r.all);
  assert.ok(r.all.includes("run jig task land T-1 --abort, then land again"), r.all);

  r = await s.run("task", "land", "T-1", "--abort");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.all.includes(`task land: ${tree} removed; nothing was sent`), r.all);
  assert.ok(!fs.existsSync(tree), "--abort removes the tree");
  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task land: nothing to resolve: no landing in progress for T-1; run jig task land T-1"), r.all);
});

test("the resolution is committed on staging and pushed without force, the merge commit and the pull request name it", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  const tree = s.landTree();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  const before = s.git("rev-parse", "origin/staging").trim();
  const tip = s.git("rev-parse", "task/T-1").trim();
  const note = s.resolve();

  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 0, r.all);
  const merged = s.remoteRef("refs/heads/staging");
  assert.ok(r.out.includes(`landed ${PR} on staging by a direct merge ${merged}: the pull request conflicted with staging`), r.out);
  assert.ok(r.out.includes("conflicts resolved in: ship.txt"), r.out);
  assert.ok(r.out.includes("Kept both lines of ship.txt"), r.out);
  s.git("fetch", "-q", "origin");
  assert.equal(s.git("log", "-1", "--format=%P", merged).trim(), `${before} ${tip}`);
  const body = s.git("log", "-1", "--format=%B", merged);
  assert.ok(body.includes("Merge task/T-1 into staging"), body);
  assert.ok(body.includes("Conflicts resolved:"), body);
  assert.ok(body.includes("Kept both lines of ship.txt"), body);
  const c = s.stub.commentBody ?? "";
  assert.ok(c.includes(`Landed on staging by a direct merge ${merged}: this pull request conflicted with staging.`), c);
  assert.ok(c.includes("Conflicts resolved in: ship.txt"), c);
  assert.ok(c.includes("Kept both lines of ship.txt"), c);
  assert.ok(!fs.existsSync(tree), "the tree goes once the merge is pushed");
  assert.equal(s.git("rev-parse", "task/T-1").trim(), tip);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), tip);
  assert.equal(s.git("symbolic-ref", "--short", "HEAD").trim(), "task/T-1");
  assert.ok(!fs.existsSync(taskFile(s, "land-note.md")));
  assert.equal(s.stub.mergeArgv, undefined);
  // A direct merge is a landing too: the cache says merged.
  assert.deepEqual(rawCacheRows(s.dir)[0]?.slice(0, 3).concat(rawCacheRows(s.dir)[0]?.slice(6, 7) ?? []), ["task/T-1", "staging", "merged", PR]);

  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes('"branch":"task/T-1","base_branch":"main","staging":"on"'), r.out);
});

test("under a git.branch_template of the project's own the direct merge names the task's real branch", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  s.git("branch", "-q", "-m", "task/T-1", "wip/T-1");
  rewriteState(s, (x) => x.replace(/^branch: task\/T-1$/m, "branch: wip/T-1"));
  fs.appendFileSync(path.join(s.dir, ".ai", "config.yaml"), "git.branch_template: wip/{id}\n");
  s.git("add", ".ai/config.yaml");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  assert.ok(r.out.includes("task ship: wip/T-1 conflicts with staging; resolve in"), r.out);
  const note = s.resolve();

  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 0, r.all);
  s.git("fetch", "-q", "origin");
  const msg = s.git("log", "-1", "--format=%B", "origin/staging");
  assert.ok(msg.includes("Merge wip/T-1 into staging"), msg);
  assert.ok(!msg.includes("task/T-1"), msg);
});

test("origin's staging moved since the stop: the push is refused, never forced, and retried from a fresh fetch", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  const note = s.resolve();
  s.stagingCommit("other.txt", "someone else");
  const moved = s.remoteRef("refs/heads/staging");

  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task land: origin has moved staging since the merge; merging again from a fresh fetch (push 2 of 3)"), r.out);
  assert.ok(r.out.includes(`landed ${PR} on staging by a direct merge`), r.out);
  const merged = s.remoteRef("refs/heads/staging");
  s.git("fetch", "-q", "origin");
  s.git("merge-base", "--is-ancestor", moved, merged);
  s.git("merge-base", "--is-ancestor", "task/T-1", merged);
  assert.equal(s.git("show", `${merged}:ship.txt`), "ship change\nstaging change\n");
});

test("origin refuses the push for another reason: no retry, nothing forced, the tree kept, and --abort takes it", async (t) => {
  const s = await shipSetup(t, "merge");
  s.conflict();
  const tree = s.landTree();
  let r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  const note = s.resolve();
  const hook = path.join(s.origin, "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nwhile read -r old new ref; do\n  if [ "$ref" = refs/heads/staging ]; then\n    echo "protected branch: staging" >&2\n    exit 1\n  fi\ndone\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  const before = s.remoteRef("refs/heads/staging");

  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.out.includes("not landed: origin refused the push to staging:"), r.out);
  assert.ok(r.out.includes(`Nothing was forced; ${PR} stays open. The merge with the resolution is in ${tree}`), r.out);
  assert.ok(!r.out.includes("merging again"), r.out);
  assert.equal(s.remoteRef("refs/heads/staging"), before);
  assert.ok(fs.existsSync(tree), "the tree with the resolution stays for the person");

  r = await s.run("task", "land", "T-1", "--abort");
  assert.equal(r.code, 0, r.all);
  assert.ok(!fs.existsSync(tree), "--abort removes the tree");
  assert.ok(!s.git("worktree", "list", "--porcelain").includes(".land-T-1"));
});

test("what the forge cannot say is not landed: an unknown mergeability; a closed, a draft and a merged pull request answer as they are", async (t) => {
  let s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.stub.mergeable = "UNKNOWN";
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`not landed: the forge could not say whether ${PR} merges cleanly into staging; run jig task land T-1 again`), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  s = await shipSetup(t, "pr");
  s.stub.review = "APPROVED|APPROVED";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git", "merge");
  s.stub.state = "CLOSED";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`task land: ${PR} is closed; ship T-1 again to open a new pull request into staging`), r.all);

  s.stub.state = "OPEN";
  s.stub.draft = "true";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`not landed: ${PR} is a draft; a draft is never landed`), r.out);

  s.stub.state = "MERGED";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`T-1 is already on staging (${PR} merged)`), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("GitLab: who approved reads from approved_by, a project without merge commits is not landed, and a direct merge notes the merge request", async (t) => {
  let s = await shipSetup(t, "merge");
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  s.stub.approvals = '{"approved":false,"approvals_required":0,"approved_by":[]}';
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /is not approved \(no review\)\. Ask the person/);
  s.stub.approvals = '{"approved":true,"approvals_required":0,"approved_by":[{"user":{"id":7}}]}';
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${MR} on staging (merged on the forge)`), r.out);
  assert.notEqual(s.stub.glabMergeArgv, undefined);

  // Semi-linear history merges only a branch level with staging, and its "Rebase" rewrites the commits the merge keeps
  // the ancestry of: not a merge-commit project.
  s = await shipSetup(t, "merge");
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  s.stub.approvals = '{"approved":true,"approved_by":[{"user":{"id":7}}]}';
  s.stub.project = "rebase_merge default_off";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not landed: the project does not merge with a merge commit, and this merge keeps its ancestry only with one"), r.out);
  assert.equal(s.stub.glabMergeArgv, undefined);

  s = await shipSetup(t, "merge");
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  s.stub.approvals = '{"approved":true,"approved_by":[{"user":{"id":7}}]}';
  s.stub.conflicts = "true";
  s.stub.pipeline = "null";
  s.stagingCommit("ship.txt", "staging change");
  r = await s.run(...SHIP);
  assert.equal(r.code, 5, r.all);
  const note = s.resolve();
  r = await s.run("task", "land", "T-1", "--resolved", "--note-file", note);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${MR} on staging by a direct merge`), r.out);
  assert.ok(s.stub.noteArgv?.includes("Kept both lines of ship.txt"), s.stub.noteArgv);
  assert.ok(r.all.includes(`task land: ${MR} still reads open on the forge though its head is in staging; close it by hand`), r.all);
  assert.equal(s.stub.glabMergeArgv, undefined);
});

const LAND_ROW = '{"id":"land","command":"jig task land T-1 --by human","offered":true,"reason":null}';

test("the land row of the actions table is a person's and reads no git level, and is withheld in the direct flow", async (t) => {
  let s = await shipSetup(t, "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes(LAND_ROW), r.out);
  s.local("agent.git", "merge");
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes(LAND_ROW), r.out);

  s = await shipSetup(t, "merge", "git.flow: direct");
  r = await s.run("task", "list", "--json");
  assert.ok(
    r.out.includes(
      '{"id":"land","command":"jig task land T-1 --by human","offered":false,"reason":"task land: T-1 is not on the staging flow; a task in this project lands with jig task ship"}',
    ),
    r.out,
  );
});
