// The review commands of `jig knowledge` that tests/knowledge.t.sh of v0.51.2 held and no other test of the port does
// (task bash-tests-to-ts-4): paths add|remove, the paths report of a task cut from another branch, stale --strict on a
// clean project, reviewed with the clock's day, and summary on a new document.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PINNED_DAY } from "./fixture-helpers.ts";
import { commitAll, doc, gitIn, jigKnowledge, project, read, task, write } from "./knowledge-helpers.ts";
import { installTemplates } from "./knowledge-validate-helpers.ts";

const F = ".ai/knowledge/features/widget.md";

test("paths remove drops one glob and keeps the other; an id nobody has is refused by add and by remove", async (t) => {
  const dir = project(t);
  doc(dir, "features/widget.md", { id: "feature-widget", type: "feature", status: "active" });
  await jigKnowledge(dir, ["paths", "add", "feature-widget", "src/widget/**"]);
  await jigKnowledge(dir, ["paths", "add", "feature-widget", "src/other/**"]);
  const r = await jigKnowledge(dir, ["paths", "remove", "feature-widget", "src/widget/**"]);
  assert.deepEqual([r.code, r.out], [0, `removed    ${F}  src/widget/**\n`]);
  assert.equal(read(dir, F), '---\nid: feature-widget\ntype: feature\nstatus: active\npaths:\n  - "src/other/**"\n---\n');
  for (const verb of ["add", "remove"]) {
    const bad = await jigKnowledge(dir, ["paths", verb, "no-such-id", "src/**"]);
    assert.equal(bad.code, 1);
    assert.equal(bad.err, "jig: error: knowledge: no document with id: no-such-id\n");
  }
});

test("paths: a task cut from an epic branch is judged against its own base, the checkout without a task against the project's", async (t) => {
  const dir = project(t);
  gitIn(dir, ["checkout", "-q", "-b", "epic/y"]);
  write(dir, "epic.sh", "x\n");
  commitAll(dir, "epic work");
  gitIn(dir, ["checkout", "-q", "-b", "task/kp", "epic/y"]);
  write(dir, "own.sh", "x\n");
  commitAll(dir, "own work");
  task(dir, "kp", { status: "active", branch: "task/kp", base_branch: "epic/y" });
  const own = await jigKnowledge(dir, ["paths", "--task", "kp"]);
  assert.equal(own.out, "uncovered: ./  (1 file)\nknowledge paths: 1 uncovered directories, 0 unmatched globs\n");
  const all = await jigKnowledge(dir, ["paths"]);
  assert.equal(all.out, "uncovered: ./  (2 files)\nknowledge paths: 1 uncovered directories, 0 unmatched globs\n");
});

test("stale --strict passes on a document reviewed after its code changed", async (t) => {
  const dir = project(t);
  write(dir, "README.md", "x\n");
  commitAll(dir);
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "active", paths: ["README.md"], reviewed_at: "2099-01-01" });
  const r = await jigKnowledge(dir, ["stale", "--strict"]);
  assert.deepEqual([r.code, r.out], [0, "knowledge stale: 1 documents with paths, 0 stale, 0 unreviewed, 0 orphaned, 0 planned, 0 changed sources\n"]);
});

test("reviewed stamps the clock's day when no date is given, and refuses an id nobody has", async (t) => {
  const dir = project(t);
  doc(dir, "features/widget.md", { id: "feature-widget", type: "feature", status: "active" });
  const day = PINNED_DAY;
  const r = await jigKnowledge(dir, ["reviewed", "feature-widget"]);
  assert.deepEqual([r.code, r.out], [0, `reviewed   ${F}  ${day}\n`]);
  assert.ok(read(dir, F).split("\n").includes(`reviewed_at: ${day}`));
  const bad = await jigKnowledge(dir, ["reviewed", "no-such-id"]);
  assert.equal(bad.code, 1);
  assert.equal(bad.err, "jig: error: knowledge: no document with id: no-such-id\n");
});

test("summary on a new document clears the check's no-summary warning", async (t) => {
  const dir = project(t);
  installTemplates(dir);
  await jigKnowledge(dir, ["new", "feature", "thing", "--domains", "core"]);
  assert.match((await jigKnowledge(dir, ["check"])).out, /^WARN \.ai\/knowledge\/features\/thing\.md: no summary; /m);
  const r = await jigKnowledge(dir, ["summary", "feature-thing", "What the thing is for."]);
  assert.deepEqual([r.code, r.out], [0, "summary    .ai/knowledge/features/thing.md\n"]);
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.doesNotMatch(check.out, /no summary/);
  assert.ok(read(dir, ".ai/knowledge/features/thing.md").split("\n").includes("summary: What the thing is for."));
});
