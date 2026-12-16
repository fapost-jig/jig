// `jig spec link <spec-id> <task-id>` (core/spec/link.ts) end to end, in-process: the Spec: line it writes under the
// heading of a filed task's task.md, and every refusal. Moved from v0.51.2 tests/spec.t.sh (the "spec link" section;
// task bash-tests-to-ts-4). The refusals that change nothing share one project; the scenarios that rearrange the
// workspace directory build their own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { both, noSymlinks, suiteCtx, taskMd } from "./fixture-helpers.ts";
import { writeSpec } from "./spec-epic-helpers.ts";
import { git, jig, ok, taskProject } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const TASK = "# Fix the thing\n\n## Goal\n\nThe thing works.\n";
const ROADMAP = "# Roadmap — Release\n\nDestination: the release is out.\n\n## Phase 1 — Release\n\n- [ ] `T-1` — fix the thing\n- [ ] `notes` — release notes\n";

/** `spec_link_fixture`: a spec `rel` whose Phase 1 names T-1, and T-1 filed with a brief of its own. */
async function linkProject(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  writeSpec(dir, "rel", ROADMAP, "# Release\n");
  await ok(dir, ["task", "new", "T-1", "--from", "-"], { stdin: TASK });
  return dir;
}

describe("jig spec link: what it writes and what it refuses", () => {
  let dir = "";
  const sc = suiteCtx();
  before(async () => {
    dir = await linkProject(sc);
    // One task for each refusal, every one named by a roadmap item of `rel` (but T-2, which none names).
    writeSpec(
      dir,
      "rel",
      `${ROADMAP}- [ ] \`T-oth\` — linked elsewhere\n- [ ] \`T-ab\` — abandoned\n- [ ] \`T-ar\` — archived\n- [ ] \`T-st\` — started\n- [ ] \`T-flat\` — no heading\n`,
      "# Release\n",
    );
    writeSpec(dir, "two", "## Phase 1 — A\n\n- [ ] `T-dup` — one\n\n## Phase 2 — Later\n\n- [ ] `T-dup` — the rest of it\n", "# Two\n");
    writeSpec(dir, "flat", "- [ ] `T-out` — fix the thing\n", "# Flat\n");
    for (const id of ["T-2", "T-dup", "T-oth", "T-ab", "T-ar", "T-st", "T-flat", "T-out"]) await ok(dir, ["task", "new", id]);
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-oth/task.md"), "Spec: .ai/specs/other/\n");
    await ok(dir, ["task", "abandon", "T-ab", "--reason", "not needed"]);
    await ok(dir, ["task", "archive", "T-ar"]);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "spec");
    await ok(dir, ["task", "start", "T-st"]);
    git(dir, "checkout", "-q", "main");
  });

  test("the phase line goes under the heading, and `spec done` reads it; a second link says already linked", async () => {
    const r = await jig(dir, ["spec", "link", "rel", "T-1"]);
    assert.equal(r.code, 0);
    assert.equal(both(r).trim(), "spec link: T-1 linked: Spec: .ai/specs/rel/ — Phase 1");
    const lines = taskMd(dir, "T-1").split("\n");
    assert.equal(lines[0], "# Fix the thing");
    assert.equal(lines[1], "");
    assert.equal(lines[2], "Spec: .ai/specs/rel/ — Phase 1");
    assert.ok(taskMd(dir, "T-1").includes("The thing works."));

    const before = taskMd(dir, "T-1");
    const twice = await jig(dir, ["spec", "link", "rel", "T-1"]);
    assert.equal(twice.code, 0);
    assert.equal(both(twice).trim(), "spec link: T-1 already linked to rel");
    assert.equal(taskMd(dir, "T-1"), before);

    // The line is the one `spec done` reads.
    const done = await jig(dir, ["spec", "done", "T-1"]);
    assert.equal(done.code, 0);
    assert.ok(both(done).includes("spec done: T-1 checked in .ai/specs/rel/roadmap.md"));
  });

  test("a task.md with no heading gets the line on top", async () => {
    fs.writeFileSync(path.join(dir, ".ai/workspace/tasks/T-flat/task.md"), "no heading here\n");
    const r = await jig(dir, ["spec", "link", "rel", "T-flat"]);
    assert.equal(r.code, 0);
    const lines = taskMd(dir, "T-flat").split("\n");
    assert.equal(lines[0], "Spec: .ai/specs/rel/ — Phase 1");
    assert.equal(lines[2], "no heading here");
  });

  test("an item outside any phase links without one", async () => {
    const r = await jig(dir, ["spec", "link", "flat", "T-out"]);
    assert.equal(r.code, 0);
    assert.ok(taskMd(dir, "T-out").includes("Spec: .ai/specs/flat/"));
    assert.ok(!taskMd(dir, "T-out").includes("Phase"));
  });

  test("a task the roadmap does not name, or names in two phases, is refused and left alone", async () => {
    const none = await jig(dir, ["spec", "link", "rel", "T-2"]);
    assert.equal(none.code, 1);
    assert.ok(both(none).includes("spec link: no item in .ai/specs/rel/roadmap.md names T-2"));
    assert.ok(!taskMd(dir, "T-2").includes("Spec:"));
    const two = await jig(dir, ["spec", "link", "two", "T-dup"]);
    assert.equal(two.code, 1);
    assert.ok(both(two).includes("items naming T-dup sit in more than one phase"));
  });

  test("a started, an abandoned, an archived or an elsewhere-linked task is refused", async () => {
    const started = await jig(dir, ["spec", "link", "rel", "T-st"]);
    assert.equal(started.code, 1);
    assert.ok(both(started).includes("spec link: T-st is started on task/T-st; a started task is not moved"));
    assert.ok(!taskMd(dir, "T-st").includes("Spec:"));
    const abandoned = await jig(dir, ["spec", "link", "rel", "T-ab"]);
    assert.equal(abandoned.code, 1);
    assert.ok(both(abandoned).includes("spec link: T-ab is abandoned; only a live task is linked"));
    const archived = await jig(dir, ["spec", "link", "rel", "T-ar"]);
    assert.equal(archived.code, 1);
    assert.ok(both(archived).includes("spec link: T-ar is archived; only a live task is linked"));
    const elsewhere = await jig(dir, ["spec", "link", "rel", "T-oth"]);
    assert.equal(elsewhere.code, 1);
    assert.ok(both(elsewhere).includes("spec link: T-oth is linked to spec other; unlink it there first"));
  });

  test("an unknown spec, an unknown or invalid task and a missing argument are refused", async () => {
    const spec = await jig(dir, ["spec", "link", "nope", "T-1"]);
    assert.equal(spec.code, 1);
    assert.ok(both(spec).includes("spec link: no such spec in this checkout: .ai/specs/nope"));
    const ghost = await jig(dir, ["spec", "link", "rel", "ghost"]);
    assert.equal(ghost.code, 1);
    assert.ok(both(ghost).includes("spec link: unknown task: ghost"));
    const bad = await jig(dir, ["spec", "link", "rel", "-bad"]);
    assert.equal(bad.code, 1);
    assert.ok(both(bad).includes("spec link: invalid task id: -bad"));
    const missing = await jig(dir, ["spec", "link", "rel"]);
    assert.equal(missing.code, 1);
    assert.ok(both(missing).includes("spec link: missing argument"));
  });
});

test("a checkout that borrows its task directory is refused, and the owner's task.md stays as it was", noSymlinks, async (t) => {
  const dir = await linkProject(t);
  const owner = `${dir}.owner-tasks`;
  t.after(() => fs.rmSync(owner, { recursive: true, force: true }));
  fs.renameSync(path.join(dir, ".ai/workspace/tasks"), owner);
  fs.symlinkSync(owner, path.join(dir, ".ai/workspace/tasks"), "dir");
  const r = await jig(dir, ["spec", "link", "rel", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("spec link: this checkout borrows its task workspaces"));
  assert.ok(!fs.readFileSync(path.join(owner, "T-1/task.md"), "utf8").includes("Spec:"));
});

// A link one level above the tasks directory is not seen by the checks on the directory and on the task, and carried
// the write into task.md outside.
test("a workspace link that leads outside the checkout is refused by `spec link` and `spec remove`", noSymlinks, async (t) => {
  const dir = await linkProject(t);
  const outside = `${dir}.outside`;
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.cpSync(path.join(dir, ".ai/workspace"), outside, { recursive: true });
  fs.rmSync(path.join(dir, ".ai/workspace"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, ".ai/workspace"), "dir");
  const link = await jig(dir, ["spec", "link", "rel", "T-1"]);
  assert.equal(link.code, 1);
  assert.ok(both(link).includes("spec link: the workspace of T-1 is not inside this checkout"));
  assert.ok(!fs.readFileSync(path.join(outside, "tasks/T-1/task.md"), "utf8").includes("Spec:"));

  // `spec remove` rewrites every linked task's task.md; through a link at `.ai/workspace` that was a write outside.
  fs.appendFileSync(path.join(outside, "tasks/T-1/task.md"), "Spec: .ai/specs/rel/\n");
  const remove = await jig(dir, ["spec", "remove", "rel"]);
  assert.ok(both(remove).includes("is not inside this checkout"));
  assert.ok(fs.readFileSync(path.join(outside, "tasks/T-1/task.md"), "utf8").includes("Spec: .ai/specs/rel/"));
});

test("a spec that declares Issue: links a task that carries it, and refuses one that does not without renaming it", async (t) => {
  const dir = taskProject(t, "git.base_branch: main\ntask.issue_pattern: '[A-Z]+-[0-9]+'\n");
  writeSpec(dir, "rel", "# Roadmap\n\nIssue: PROJ-12\n\n## Phase 1 — One\n\n- [ ] `plain` — no issue\n- [ ] `PROJ-99-x` — another\n- [ ] `PROJ-12-y` — the card\n", "# Release\n");
  for (const id of ["plain", "PROJ-99-x", "PROJ-12-y"]) await ok(dir, ["task", "new", id]);
  const none = await jig(dir, ["spec", "link", "rel", "plain"]);
  assert.equal(none.code, 1);
  assert.ok(both(none).includes("spec link: the items of rel share PROJ-12, and plain carries none; file it as PROJ-12-plain"), both(none));
  assert.ok(!taskMd(dir, "plain").includes("Spec:"));
  const other = await jig(dir, ["spec", "link", "rel", "PROJ-99-x"]);
  assert.equal(other.code, 1);
  assert.ok(both(other).includes("PROJ-99-x carries PROJ-99"), both(other));
  assert.ok(!taskMd(dir, "PROJ-99-x").includes("Spec:"));
  const own = await jig(dir, ["spec", "link", "rel", "PROJ-12-y"]);
  assert.equal(own.code, 0, both(own));
  assert.ok(taskMd(dir, "PROJ-12-y").includes("Spec: .ai/specs/rel/ — Phase 1"));
});

test("an Issue: line that is no whole issue by task.issue_pattern refuses spec link", async (t) => {
  const dir = taskProject(t);
  writeSpec(dir, "rel", "# Roadmap\n\nIssue: PROJ-12\n\n## Phase 1 — One\n\n- [ ] `PROJ-12-y` — the card\n", "# Release\n");
  await ok(dir, ["task", "new", "PROJ-12-y"]);
  const r = await jig(dir, ["spec", "link", "rel", "PROJ-12-y"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("Issue: PROJ-12, which is not a whole issue by task.issue_pattern"), both(r));
  assert.ok(!taskMd(dir, "PROJ-12-y").includes("Spec:"));
});
