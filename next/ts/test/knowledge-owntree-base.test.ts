// What a decision does when origin's base moved since the branch `knowledge/decisions` was cut, in-process (moved from v0.51.2
// tests/knowledge.t.sh, task bash-tests-to-ts-4: test_knowledge_a_proposal_that_reached_the_base_*, _a_decision_the_branch_has_
// what_for_*, _a_source_change_that_reached_the_base_*, _taking_the_base_in_*, _a_refused_hook_*, _a_squash_*, _a_merge_after_*,
// _a_refusal_after_*, _an_uncommitted_proposal_*, _a_drop_after_a_review_*, _an_id_changed_only_here_*).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { errorCode } from "./fixture-helpers.ts";
import { kdRepo } from "./knowledge-owntree-helpers.ts";
import type { Kd } from "./knowledge-owntree-helpers.ts";

const BRANCH = "knowledge/decisions";

/** `_kd_hook_records_head`: a pre-commit hook that writes the branch the committing tree holds (empty when detached) to held.txt. */
function hookRecordsHead(kd: Kd): void {
  const hook = path.join(kd.dir, ".git/hooks/pre-commit");
  // The path is written with forward slashes: sh reads a Windows path's backslashes as escapes.
  const held = `${kd.dir.replaceAll("\\", "/")}/held.txt`;
  fs.writeFileSync(hook, `#!/bin/sh\ngit symbolic-ref -q HEAD > "${held}" || : > "${held}"\n`);
  fs.chmodSync(hook, 0o755);
}

function isAncestor(kd: Kd, ancestor: string, of: string): boolean {
  try {
    kd.git("merge-base", "--is-ancestor", ancestor, of);
    return true;
  } catch {
    return false;
  }
}

test("a proposal that reached the base after the branch was cut takes the base in, as one merge commit that names why", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const before = kd.tip(BRANCH);
  await kd.gammaOnTheBase();
  const base = kd.tip("origin/main");
  const list = await kd.k("proposed", "--json");
  assert.ok(list.out.includes('"id":"feature-beta","type":"feature","domains":[],"path":".ai/knowledge/features/beta.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'), list.out);
  assert.ok(list.out.includes('"path":".ai/knowledge/features/gamma.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'), list.out);
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"branch":"knowledge/decisions"'), r.out);
  // One merge commit on the same branch: the tip it waited at, and the base.
  assert.deepEqual(kd.parents(BRANCH), [before, base]);
  assert.equal(kd.subject(BRANCH), "Reject knowledge: feature-gamma");
  assert.ok(kd.git("log", "-1", "--format=%b", BRANCH).includes(`Takes in origin/main at ${base}: feature-gamma reached it after knowledge/decisions was cut.`));
  assert.equal(kd.statusAt(BRANCH, ".ai/knowledge/features/gamma.md"), "rejected");
  assert.equal(kd.alpha(), "active");
  // What the pull request shows is the decisions alone.
  assert.equal(kd.git("diff", "--name-only", "origin/main", BRANCH).trim(), ".ai/knowledge/features/alpha.md\n.ai/knowledge/features/gamma.md");
  // The next decision the branch already has what it needs for goes on top, unmerged.
  assert.equal((await kd.k("accept", "feature-beta", "--json")).code, 0);
  assert.equal(kd.parents(BRANCH).length, 1);
  kd.gone();
});

test("a decision the branch has what it needs for goes on top, unmerged, when the base moved", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  kd.write("docs/y.md", "more\n");
  kd.publishDocs("base moves");
  const r = await kd.k("accept", "feature-beta", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(kd.parents(BRANCH).length, 1);
  assert.equal(isAncestor(kd, "origin/main", BRANCH), false, "a decision that needed nothing from the base took it in");
  kd.gone();
});

test("a source change that reached the base after the branch was cut takes the base in", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  kd.write("docs/x.md", "second text\n");
  kd.publishDocs("source changed");
  const sources = await kd.k("sources", "--json");
  assert.ok(sources.out.includes('"decidable":true'), sources.out);
  assert.ok(!sources.out.includes('"reason":"not-on-branch"'), sources.out);
  const r = await kd.k("reject", "convention-stub", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(kd.parents(BRANCH).length, 2);
  kd.gone();
});

test("taking the base in refuses a conflict, names the files, and writes nothing", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const before = kd.tip(BRANCH);
  // The base decides the document the branch decided, the other way, and adds one the branch lacks.
  await kd.must("knowledge", "reject", "feature-alpha");
  await kd.must("knowledge", "new", "feature", "gamma", "--proposed");
  kd.publishKnowledge("alpha rejected, gamma");
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-on-branch");
  assert.ok(r.out.includes("reached main after knowledge/decisions was cut"), r.out);
  assert.ok(r.out.includes("conflicts on .ai/knowledge/features/alpha.md"), r.out);
  assert.equal(kd.tip(BRANCH), before);
  kd.gone();
});

test("a hook that refuses the merge on taking the base in leaves the branch as it was", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const before = kd.tip(BRANCH);
  await kd.gammaOnTheBase();
  const hook = path.join(kd.dir, ".git/hooks/pre-commit");
  fs.writeFileSync(hook, "#!/bin/sh\necho needs-node-modules >&2\nexit 1\n");
  fs.chmodSync(hook, 0o755);
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "commit-refused");
  assert.ok(r.out.includes("needs-node-modules"), r.out);
  assert.equal(kd.tip(BRANCH), before);
  kd.gone();
});

test("taking the base in goes on origin's tip of the branch when the local branch is behind, with the branch held by the tree", async (t) => {
  const kd = await kdRepo(t, "push");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const first = kd.tip(BRANCH);
  assert.equal((await kd.k("accept", "feature-beta", "--json")).code, 0);
  const second = kd.tip(BRANCH);
  // Here the branch is behind what origin holds of it.
  kd.git("branch", "-f", BRANCH, first);
  await kd.gammaOnTheBase();
  const base = kd.tip("origin/main");
  hookRecordsHead(kd);
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  // The tree held the branch through the merge: the hook saw it, not a detached HEAD.
  assert.equal(fs.readFileSync(path.join(kd.dir, "held.txt"), "utf8").trim(), "refs/heads/knowledge/decisions");
  assert.ok(r.out.includes('"pushed":true'), r.out);
  assert.deepEqual(kd.parents(BRANCH), [second, base]);
  assert.equal(kd.originGit("rev-parse", BRANCH).trim(), kd.tip(BRANCH));
  assert.equal(kd.alpha(), "active");
  assert.equal(kd.statusAt(BRANCH, ".ai/knowledge/features/beta.md"), "active");
  kd.gone();
});

test("after the pull request is squashed into the base, the next decision cuts a new branch name", async (t) => {
  const kd = await kdRepo(t, "push");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  await kd.gammaOnTheBase();
  assert.equal((await kd.k("reject", "feature-gamma", "--json")).code, 0);
  const old = kd.tip(BRANCH);
  // The pull request is squashed into the base.
  kd.git("checkout", "-q", BRANCH, "--", ".ai/knowledge");
  kd.git("commit", "-q", "-m", "squashed");
  kd.git("push", "-q", "origin", "main");
  kd.git("fetch", "-q", "origin");
  const r = await kd.k("accept", "feature-beta", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"branch":"knowledge/decisions-2"'), r.out);
  assert.equal(kd.tip(BRANCH), old);
  kd.gone();
});

test("after the pull request is merged into the base, the next decision fast-forwards the branch", async (t) => {
  const kd = await kdRepo(t, "push");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  await kd.gammaOnTheBase();
  assert.equal((await kd.k("reject", "feature-gamma", "--json")).code, 0);
  // The pull request is merged into the base with a merge commit.
  kd.git("merge", "-q", "--no-ff", "-m", "merged", BRANCH);
  kd.git("push", "-q", "origin", "main");
  kd.git("fetch", "-q", "origin");
  const r = await kd.k("accept", "feature-beta", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"branch":"knowledge/decisions"'), r.out);
  assert.deepEqual(kd.parents(BRANCH), [kd.tip("origin/main")]);
  kd.gone();
});

test("taking the base in joins the pull request that waits, and opens no second one", async (t) => {
  const kd = await kdRepo(t, "pr");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  await kd.gammaOnTheBase();
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"pr":"https://github.com/example/example/pull/42"'), r.out);
  assert.equal(kd.gh?.bases, 1);
  assert.equal(kd.parents(BRANCH).length, 2);
  kd.gone();
});

test("taking the base in cuts the branch from origin's when it exists only there", async (t) => {
  const kd = await kdRepo(t, "push");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const first = kd.tip(BRANCH);
  kd.git("branch", "-q", "-D", BRANCH);
  await kd.gammaOnTheBase();
  const base = kd.tip("origin/main");
  hookRecordsHead(kd);
  const r = await kd.k("reject", "feature-gamma", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(fs.readFileSync(path.join(kd.dir, "held.txt"), "utf8").trim(), "refs/heads/knowledge/decisions");
  assert.ok(r.out.includes('"branch":"knowledge/decisions"'), r.out);
  assert.deepEqual(kd.parents(BRANCH), [first, base]);
  kd.gone();
});

test("a refusal after the base would have been taken in leaves the branch as it was", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const before = kd.tip(BRANCH);
  await kd.gammaOnTheBase();
  const r = await kd.k("decide", "--reject", "feature-gamma", "--accept", "feature-nope", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-found");
  assert.equal(kd.tip(BRANCH), before);
  kd.gone();
});

test("an uncommitted proposal in a clone without origin is not on the base, and the text form writes the working tree where it is", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.git("remote", "remove", "origin");
  await kd.must("knowledge", "new", "feature", "delta", "--proposed");
  const list = await kd.k("proposed", "--json");
  assert.ok(list.out.includes('"path":".ai/knowledge/features/alpha.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'), list.out);
  assert.ok(list.out.includes('"path":".ai/knowledge/features/delta.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}'), list.out);
  const r = await kd.k("accept", "feature-delta", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-on-base");
  assert.ok(r.out.includes("is not on main as main has it"), r.out);
  assert.equal((await kd.k("accept", "feature-delta")).code, 0);
});

test("a drop after a review that waits is not proposed: there is nothing left on the branch to drop", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.publishDocs("source changed");
  assert.equal((await kd.k("reviewed", "convention-stub", "--json")).code, 0);
  const r = await kd.k("reject", "convention-stub", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-proposed");
  assert.ok(r.out.includes("source: ok"), r.out);
  kd.gone();
});

test("an id changed only here, at a path the tree has, is judged on the path and then not found", async (t) => {
  const kd = await kdRepo(t, "commit");
  const beta = path.join(kd.dir, ".ai/knowledge/features/beta.md");
  fs.writeFileSync(beta, fs.readFileSync(beta, "utf8").replace(/^id: feature-beta$/m, "id: feature-beta2"));
  // The read judges the path, which is there; the write finds no such id there.
  const list = await kd.k("proposed", "--json");
  assert.ok(
    list.out.includes('"id":"feature-beta2","type":"feature","domains":[],"path":".ai/knowledge/features/beta.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'),
    list.out,
  );
  const r = await kd.k("accept", "feature-beta2", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-found");
  kd.gone();
});
