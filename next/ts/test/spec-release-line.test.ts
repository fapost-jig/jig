// `jig spec epic` and the next step it names by agent.git, and the Release: line an epic declares. Moved from v0.51.2
// tests/spec.t.sh (task bash-tests-to-ts-4); the refusal of an invalid Release: line by `spec ship` is in
// spec-ship-declare.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { both, commitAll } from "./fixture-helpers.ts";
import { epicReady, setLocal, shipProject } from "./spec-ship-helpers.ts";
import { git, jig, ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** `epic_setup`, `jig spec new idea-x`, back on main: a spec with no epic yet. */
async function newSpec(t: TestCtx): Promise<string> {
  const dir = shipProject(t);
  await ok(dir, ["spec", "new", "idea-x"]);
  git(dir, "checkout", "-q", "main");
  return dir;
}

const roadmap = (dir: string): string => fs.readFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "utf8");

test("declaring the epic names spec ship when the agent commits, and no longer the hand merge", async (t) => {
  const dir = await newSpec(t);
  setLocal(dir, "agent.git", "pr");
  const r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(
    both(r).includes("stage .ai/specs/idea-x/ and run `jig spec ship idea-x` (agent.git: pr — it commits, pushes and opens the pull request into main)"),
    both(r),
  );
  assert.ok(!both(r).includes("commit .ai/specs/idea-x/roadmap.md and merge it"), both(r));
});

test("cutting the epic names spec ship when the agent pushes, and leaves the push to the human at commit", async (t) => {
  let dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x"]);
  commitAll(dir, "declare epic");
  setLocal(dir, "agent.git", "push");
  let r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("push it with `jig spec ship idea-x`"), both(r));

  dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x"]);
  commitAll(dir, "declare epic");
  setLocal(dir, "agent.git", "commit");
  r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("push it with `git push -u origin epic/idea-x` — yours at agent.git: commit"), both(r));
});

test("finishing the epic names spec ship and what stays the human's, by agent.git", async (t) => {
  let dir = await epicReady(t, "idea-x");
  setLocal(dir, "agent.git", "merge");
  let r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("and merges it once CI passed only in an unattended run)"), both(r));

  dir = await epicReady(t, "idea-x");
  setLocal(dir, "agent.git", "push");
  r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(
    both(r).includes("run `jig spec ship idea-x` (agent.git: push — it commits and pushes epic/idea-x; the pull request into main is yours)"),
    both(r),
  );
});

test("--release is written right under the Epic: line, and only a level is accepted", async (t) => {
  let dir = await newSpec(t);
  let r = await jig(dir, ["spec", "epic", "idea-x", "--release", "minor"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(".ai/specs/idea-x/roadmap.md: Release: minor"), both(r));
  const lines = roadmap(dir).split("\n");
  const at = lines.indexOf("Epic: epic/idea-x");
  assert.ok(at >= 0 && lines[at + 1] === "Release: minor", "Release: line not right under the Epic: line");

  dir = await newSpec(t);
  r = await jig(dir, ["spec", "epic", "idea-x", "--release", "huge"]);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("invalid release level: huge (expected patch|minor|major)"), both(r));
  assert.ok(!roadmap(dir).includes("Epic:"), roadmap(dir));
});

test("the release level is recorded only when declaring the epic", async (t) => {
  const dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x"]);

  let r = await jig(dir, ["spec", "epic", "idea-x", "--release", "major"]);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("declares epic/idea-x already; the release level is recorded when the epic is declared"), both(r));

  r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--release", "major"]);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("--release goes with declaring the epic"), both(r));
});

test("an invalid Release: line, or two of them, is refused", async (t) => {
  let dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x"]);
  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "Release: minor, probably\n");
  let r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("records an invalid release level: minor, probably (expected Release: patch|minor|major)"), both(r));

  dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x", "--release", "minor"]);
  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "Release: major\n");
  r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("records more than one release level; keep one Release: line"), both(r));
});

test("finishing reports the recorded release, names the version bump of a release epic, and says a feature epic has none", async (t) => {
  let dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x", "--release", "minor"]);
  commitAll(dir, "declare epic");
  await jig(dir, ["spec", "epic", "idea-x"]);
  git(dir, "checkout", "-q", "epic/idea-x");
  let r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("release: minor"), both(r));

  dir = await newSpec(t);
  await ok(dir, ["spec", "epic", "idea-x", "--release", "minor"]);
  commitAll(dir, "declare epic");
  await jig(dir, ["spec", "epic", "idea-x"]);
  git(dir, "checkout", "-q", "epic/idea-x");
  setLocal(dir, "agent.git", "pr");
  r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("stage the removal with the version bump and run"), both(r));

  dir = await epicReady(t, "idea-x");
  r = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("release: none — a feature epic; the release is made apart by jig-release"), both(r));
  assert.ok(!both(r).includes("version bump"), both(r));
  assert.ok(both(r).includes("commit the removal, then open the pull request"), both(r));
});
