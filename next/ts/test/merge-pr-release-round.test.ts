// `jig task merge-pr` by the agent does not merge an epic's final pull request a round is on, as `jig task ship` does not
// (core/task/adopted.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet, rewriteState } from "./land-kit.ts";
import { mergePr, shipped } from "./merge-pr-kit.ts";
import { has } from "./promote-kit.ts";
import { tmpDir } from "./helpers.ts";

const release = landBase("release");
const direct = landBase("direct");

const adopted = (dir: string, branch: string): void =>
  rewriteState(dir, (x) => x.replace(/^branch: .*$/m, `branch: ${branch}`).replace(/^(created_at:)/m, "branch_adopted: 2026-12-26T00:00:00Z\n$1"));

test("a round on finish/* is the person's merge, a release the agent could otherwise merge included", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "agent");
  git(dir, "branch", "-q", "-m", "finish/x");
  adopted(dir, "finish/x");
  shipped(dir, { branch: "finish/x" });
  const r = await mergePr(t, dir);
  has(r.refused, "persons-merge: ");
  has(r.refused, "this is an epic's final pull request");
  has(r.refused, "jig task merge-pr T-1 --by human");
  assert.equal(r.merged, undefined);
});

test("a round that carries an epic is held, judged by the pull request's head wherever the checkout is", async (t) => {
  const dir = await direct(t);
  git(dir, "stash", "-q");
  git(dir, "switch", "-q", "main");
  writeFile(dir, ".ai/specs/x/roadmap.md", "# Roadmap\n\nEpic: epic/x\n");
  git(dir, "add", ".ai/specs");
  git(dir, "commit", "-q", "-m", "spec");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "epic/x");
  writeFile(dir, "epic.txt", "epic\n");
  git(dir, "add", "epic.txt");
  git(dir, "commit", "-q", "-m", "epic work");
  git(dir, "push", "-q", "origin", "epic/x");
  git(dir, "switch", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "take the epic", "epic/x");
  git(dir, "rm", "-q", "-r", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "finish");
  git(dir, "push", "-q", "origin", "task/T-1");
  adopted(dir, "task/T-1");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "pr_url: https://github.com/example/example/pull/99\npr_into: main\n$1"));

  // The head of the pull request is a commit only origin has, and the checkout is on another branch.
  const other = `${tmpDir(t)}/other`;
  git(dir, "clone", "-q", "--branch", "task/T-1", `${dir}/origin.git`, other);
  git(other, "commit", "-q", "--allow-empty", "-m", "a fix made elsewhere");
  git(other, "push", "-q", "origin", "task/T-1");
  const head = git(other, "rev-parse", "HEAD").trim();
  git(dir, "switch", "-q", "main");

  const r = await mergePr(t, dir, { head });
  has(r.refused, "persons-merge: ");
  has(r.refused, "this is an epic's final pull request");
  assert.equal(r.merged, undefined);
});

test("a round on finish/* is held into a branch that is not the base too, as a ship holds it", async (t) => {
  const dir = await direct(t);
  git(dir, "push", "-q", "origin", "main:old-main");
  git(dir, "branch", "-q", "-m", "finish/x");
  adopted(dir, "finish/x");
  shipped(dir, { branch: "finish/x" });
  const r = await mergePr(t, dir, { base: "old-main" });
  has(r.refused, "persons-merge: ");
  assert.equal(r.merged, undefined);
});
