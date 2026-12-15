// `jig spec item` on an open epic, and on a spec that lives only on its own branch (moved from v0.51.2 tests/spec.t.sh, task
// bash-tests-to-ts-4): an edit to a roadmap whose epic is open goes to the epic through a pull request and never as a push;
// an epic that is not here is refused; a spec only on an unpushed branch of its own is a person's, and a write will not
// publish it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { githubForge } from "./owntree-fixture-helpers.ts";
import { checkTree, declareEpic, ownTree, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

/** What the epic's ref is in the clone, on origin, and where the write branch forks from it. */
function epicRefs(dir: string): { here: string; origin: string; fork: string } {
  return {
    here: git(dir, "rev-parse", "epic/idea-x").trim(),
    origin: git(dir, "--git-dir=origin.git", "rev-parse", "epic/idea-x").trim(),
    fork: git(dir, "merge-base", "spec/idea-x", "epic/idea-x").trim(),
  };
}

test("an item added to an open epic's roadmap reaches the epic through a pull request and never a push", async (t) => {
  const dir = ownTree(t, "pr");
  declareEpic(dir);
  const { f, gh } = githubForge(dir);
  const epic = git(dir, "rev-parse", "epic/idea-x").trim();
  const r = await jig(dir, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "On the epic", "--json"], { forge: f });
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"branch":"spec/idea-x","base":"epic/idea-x"'), r.out);
  assert.ok(gh.creates.flat().join("\n").includes("--base\nepic/idea-x\n--head\nspec/idea-x"), gh.creates.flat().join(" "));
  const refs = epicRefs(dir);
  assert.equal(refs.here, epic);
  assert.equal(refs.origin, epic);
  assert.equal(refs.fork, epic);
});

test("--merged on an open epic reaches it through a pull request too", async (t) => {
  const dir = checkTree(t, "pr");
  declareEpic(dir);
  const { f, gh } = githubForge(dir);
  const epic = git(dir, "rev-parse", "epic/idea-x").trim();
  const r = await jig(dir, ["spec", "item", "check", "idea-x", "--merged", "--json"], { forge: f });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('"branch":"spec/idea-x","base":"epic/idea-x"'), r.out);
  assert.ok(gh.creates.flat().join("\n").includes("--base\nepic/idea-x\n--head\nspec/idea-x"), gh.creates.flat().join(" "));
  const refs = epicRefs(dir);
  assert.equal(refs.here, epic);
  assert.equal(refs.origin, epic);
  assert.equal(refs.fork, epic);
  assert.ok(writtenRoadmap(dir).includes("- [x] `t-1` — Closed item"), writtenRoadmap(dir));
});

test("an epic that is not here is refused", async (t) => {
  const dir = ownTree(t, "push");
  declareEpic(dir);
  git(dir, "branch", "-q", "-D", "epic/idea-x");
  git(dir, "update-ref", "-d", "refs/remotes/origin/epic/idea-x");
  git(dir, "--git-dir=origin.git", "update-ref", "-d", "refs/heads/epic/idea-x");
  const r = await jig(dir, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Lost", "--json"]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"epic-missing"'), r.out);
});

test("a spec only on its own unpushed branch is a person's: refused until it is pushed, then written on", async (t) => {
  const dir = ownTree(t, "push");
  git(dir, "switch", "-q", "-c", "spec/fresh");
  writeFile(dir, ".ai/specs/fresh/spec.md", "# Fresh\n");
  writeFile(dir, ".ai/specs/fresh/roadmap.md", "## Phase 1 — One\n");
  commitAll(dir, "fresh");
  git(dir, "switch", "-q", "main");
  // Not pushed, so it is a person's and a write will not publish it.
  let r = await jig(dir, ["spec", "item", "add", "fresh", "--phase", "1", "--text", "Reached", "--json"]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"branch-has-other-commits"'), r.out);
  git(dir, "push", "-q", "origin", "spec/fresh");
  r = await jig(dir, ["spec", "item", "add", "fresh", "--phase", "1", "--text", "Reached", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"branch":"spec/fresh"'), r.out);
  assert.ok(r.out.includes('"commits":2'), r.out);
});
