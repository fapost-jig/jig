// `jig spec epic` (core/spec/epic.ts) end to end, in-process, with the real git: the arguments and refusals, declaring
// the Epic: line, cutting the branch, `--finish`, `--reopen`, and what `jig spec list` says of a spec built on an epic.
// Moved from v0.51.2 tests/spec.t.sh (the "spec epic" and "spec list: epic states" sections; task bash-tests-to-ts-4).
// One lifecycle test walks a project through the steps the bash tests rebuilt each time, so a scenario is a step of it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { PINNED_DAY, both, exists, plainRepo, suiteCtx } from "./fixture-helpers.ts";
import { epicProject, epicReadyToFinish, legacyFinishLine, writeSpec } from "./spec-epic-helpers.ts";
import { git, jig, ok, readFile, taskProject } from "./task-helpers.ts";

const ROADMAP = ".ai/specs/idea-x/roadmap.md";

describe("jig spec epic: arguments and refusals that change nothing", () => {
  let dir = "";
  const sc = suiteCtx();
  before(async () => {
    dir = await epicProject(sc, "idea-x");
    // A spec whose roadmap names two epics, and one with no Destination: line to put the Epic: line after.
    writeSpec(dir, "dup", "Destination: x\n\nEpic: epic/a\nEpic: epic/b\n");
    writeSpec(dir, "bare", "Nothing here.\n");
  });

  test("a missing, an invalid or an unknown spec id is refused", async () => {
    const missing = await jig(dir, ["spec", "epic"]);
    assert.equal(missing.code, 1);
    assert.match(both(missing), /spec epic: missing spec id/);
    const bad = await jig(dir, ["spec", "epic", "-bad"]);
    assert.equal(bad.code, 1);
    assert.match(both(bad), /spec epic: invalid spec id: -bad/);
    const unknown = await jig(dir, ["spec", "epic", "no-such-spec"]);
    assert.equal(unknown.code, 1);
    assert.match(both(unknown), /no such spec, or it has no roadmap: \.ai\/specs\/no-such-spec\/roadmap\.md/);
  });

  test("an unexpected argument is refused, and --finish with --reopen in either order", async () => {
    const wat = await jig(dir, ["spec", "epic", "idea-x", "--wat"]);
    assert.equal(wat.code, 1);
    assert.match(both(wat), /unexpected argument: --wat/);
    for (const args of [["--finish", "--reopen"], ["--reopen", "--finish"]]) {
      const r = await jig(dir, ["spec", "epic", "idea-x", ...args]);
      assert.equal(r.code, 1);
      assert.match(both(r), /--finish and --reopen exclude each other/);
    }
  });

  test("--leftovers-handled without --finish dies and trashes nothing; --finish without a declared epic dies", async () => {
    const handled = await jig(dir, ["spec", "epic", "idea-x", "--leftovers-handled"]);
    assert.equal(handled.code, 1);
    assert.match(both(handled), /spec epic: --leftovers-handled goes with --finish/);
    assert.equal(exists(dir, ".ai/runtime/trash"), false);
    const none = await jig(dir, ["spec", "epic", "idea-x", "--finish"]);
    assert.equal(none.code, 1);
    assert.match(both(none), /declares no epic/);
  });

  test("two conflicting Epic: lines fail", async () => {
    const r = await jig(dir, ["spec", "epic", "dup"]);
    assert.equal(r.code, 1);
    assert.match(both(r), /declares more than one epic; keep one Epic: line/);
  });

  test("a roadmap without a Destination: line dies and is left as it was", async () => {
    const r = await jig(dir, ["spec", "epic", "bare"]);
    assert.equal(r.code, 1);
    assert.match(both(r), /has no Destination: line to put the Epic: line after/);
    assert.ok(!readFile(dir, ".ai/specs/bare/roadmap.md").includes("Epic:"));
  });
});

test("the id is checked before the project is: an invalid one, then an uninitialised project", (t) => {
  const dir = plainRepo(t);
  return (async () => {
    const bad = await jig(dir, ["spec", "epic", "-bad"]);
    assert.equal(bad.code, 1);
    assert.match(both(bad), /invalid spec id/);
    assert.doesNotMatch(both(bad), /not initialised/);
    const plain = await jig(dir, ["spec", "epic", "idea-x"]);
    assert.equal(plain.code, 1);
    assert.match(both(plain), /not initialised/);
  })();
});

test("declaring puts the Epic: line after a Destination: paragraph, whether it wraps or ends the file", async (t) => {
  const dir = await epicProject(t, "idea-x");
  const r = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(r.code, 0);
  const text = both(r);
  assert.ok(text.includes(".ai/specs/idea-x/roadmap.md: Epic: epic/idea-x"));
  assert.ok(text.includes("commit .ai/specs/idea-x/roadmap.md and merge it into main"));
  assert.ok(text.includes("run `jig spec epic idea-x` again to cut epic/idea-x"));
  const lines = readFile(dir, ROADMAP).split("\n");
  assert.ok(lines.includes("Epic: epic/idea-x"));
  // Right after the Destination: paragraph (the template's one-line `Issue:` comment ends it), with a blank line between.
  const at = lines.findIndex((l) => l.startsWith("Destination:"));
  assert.ok(lines[at + 1]?.startsWith("<!-- An epic whose items share one tracker card"));
  assert.equal(lines[at + 2], "");
  assert.equal(lines[at + 3], "Epic: epic/idea-x");
  // The branch is not cut yet: the line has to reach main first.
  assert.equal(git(dir, "branch", "--list", "epic/idea-x"), "");

  // A destination sentence that wraps over several lines: the Epic: line must not land inside it.
  writeSpec(dir, "wrap", "# Roadmap\n\nDestination: one sentence\nthat wraps\nover three lines.\n\n## Phase 1\n");
  assert.equal((await jig(dir, ["spec", "epic", "wrap"])).code, 0);
  assert.equal(
    readFile(dir, ".ai/specs/wrap/roadmap.md"),
    "# Roadmap\n\nDestination: one sentence\nthat wraps\nover three lines.\n\nEpic: epic/wrap\n\n## Phase 1\n",
  );

  // A destination that ends the file.
  writeSpec(dir, "tail", "# Roadmap\n\nDestination: the last\nparagraph.\n");
  assert.equal((await jig(dir, ["spec", "epic", "tail"])).code, 0);
  assert.equal(readFile(dir, ".ai/specs/tail/roadmap.md"), "# Roadmap\n\nDestination: the last\nparagraph.\n\nEpic: epic/tail\n");
});

test("an epic is cut on the freshest main once its line is there, and every later run says it exists", async (t) => {
  const dir = await epicProject(t, "idea-x");
  // Declares the line in the working copy only: deliberately left uncommitted.
  await ok(dir, ["spec", "epic", "idea-x"]);
  const early = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(early.code, 1);
  assert.match(both(early), /the Epic: line of \.ai\/specs\/idea-x\/roadmap\.md is not on main yet; merge it into main first/);

  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "declare epic");
  // The Epic: line has reached main, but the branch itself was never cut.
  const missing = await jig(dir, ["spec", "list"]);
  assert.equal(missing.code, 0);
  assert.ok(both(missing).includes("epic/idea-x — branch missing"));

  const sha = git(dir, "rev-parse", "main").trim();
  const cut = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(cut.code, 0);
  assert.ok(both(cut).includes(`created: epic/idea-x at ${sha}`));
  assert.ok(both(cut).includes("push it with `git push -u origin epic/idea-x`"));
  assert.equal(git(dir, "rev-parse", "epic/idea-x").trim(), sha);
  // No checkout: still on main.
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "main");

  const again = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(again.code, 0);
  assert.equal(both(again).trim(), "exists: epic/idea-x");

  // --finish runs on the epic or on a branch cut from it, and this checkout is on main.
  const finish = await jig(dir, ["spec", "epic", "idea-x", "--finish"]);
  assert.equal(finish.code, 1);
  assert.match(both(finish), /--finish runs on epic\/idea-x or on a branch cut from it; switch to one first/);

  // Stays on main: the branch exists, but progress is read on the epic.
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.ok(both(list).includes("epic/idea-x — progress is on the epic"));

  // An epic that exists only on origin is found by the fetch.
  git(dir, "clone", "-q", "--bare", ".", "origin.git");
  git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
  git(dir, "push", "-q", "origin", "main", "epic/idea-x");
  git(dir, "branch", "-D", "epic/idea-x");
  const remote = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(remote.code, 0);
  assert.equal(both(remote).trim(), "exists: epic/idea-x");
});

test("on the epic, a spec's progress carries the suffix; a leftover blocks --finish until it is handled", async (t) => {
  const dir = await epicReadyToFinish(t, "idea-x");
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.ok(both(list).includes("(on epic/idea-x)"));

  const present = await jig(dir, ["spec", "epic", "idea-x", "--reopen"]);
  assert.equal(present.code, 1);
  assert.match(both(present), /spec epic: \.ai\/specs\/idea-x is here; --reopen restores a spec that --finish removed/);

  // The template roadmap ships with unfinished items in both phases: --finish refuses, as `spec close` does.
  const refused = await jig(dir, ["spec", "epic", "idea-x", "--finish"]);
  assert.equal(refused.code, 1);
  const text = both(refused);
  assert.ok(
    text.includes(
      "spec epic: .ai/specs/idea-x still holds what knowledge does not (above); move each one to another spec or task, or drop it, then run again with --leftovers-handled",
    ),
  );
  assert.ok(text.includes("  item: `<task-id>`"));
  assert.ok(text.includes("  item: fog:"));
  assert.ok(exists(dir, ".ai/specs/idea-x"));

  // A legacy "— finished" line: --finish still refuses it, pointing at dropping the line rather than at --reopen.
  legacyFinishLine(dir, "idea-x", "epic/idea-x");
  const legacy = await jig(dir, ["spec", "epic", "idea-x", "--finish"]);
  assert.equal(legacy.code, 1);
  assert.ok(
    both(legacy).includes(
      'spec epic: .ai/specs/idea-x/roadmap.md marks epic epic/idea-x finished, as an older jig did; drop "— finished" from the line, then run --finish again',
    ),
  );
  assert.ok(exists(dir, ".ai/specs/idea-x"));

  // Declaring on a finished epic suggests dropping the mark to reopen it.
  git(dir, "checkout", "-q", "main");
  const declare = await jig(dir, ["spec", "epic", "idea-x"]);
  assert.equal(declare.code, 1);
  assert.ok(
    both(declare).includes(
      'spec epic: .ai/specs/idea-x/roadmap.md marks epic epic/idea-x finished, as an older jig did; a finished epic\'s spec is removed now — delete the spec, or drop "— finished" to reopen it',
    ),
  );

  // Main moves on: the epic no longer contains the latest main.
  git(dir, "checkout", "-q", "--", ROADMAP);
  fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
  git(dir, "add", "new.txt");
  git(dir, "commit", "-q", "-m", "new work on main");
  git(dir, "checkout", "-q", "epic/idea-x");
  const behind = await jig(dir, ["spec", "epic", "idea-x", "--finish"]);
  assert.equal(behind.code, 1);
  assert.match(both(behind), /epic\/idea-x does not contain the latest main; merge main into it first/);
});

test("--finish with the leftovers handled removes the spec; --reopen restores it from HEAD or from history", async (t) => {
  const dir = await epicReadyToFinish(t, "idea-x");
  const dest = `.ai/runtime/trash/${PINNED_DAY}/spec-idea-x`;
  const done = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(done.code, 0);
  assert.ok(both(done).includes(`removed: .ai/specs/idea-x -> ${dest}`));
  assert.ok(both(done).includes("commit the removal, then open the pull request from epic/idea-x into main"));
  assert.equal(exists(dir, ".ai/specs/idea-x"), false);
  assert.ok(exists(dir, `${dest}/roadmap.md`));
  // The spec directory is gone outright: there is nothing left for `spec list` to report.
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.equal(both(list), "");

  // The removal is uncommitted: the spec comes back from HEAD, and the index stays untouched.
  const head = git(dir, "rev-parse", "--short", "HEAD").trim();
  const back = await jig(dir, ["spec", "epic", "idea-x", "--reopen"]);
  assert.equal(back.code, 0);
  assert.ok(both(back).includes(`restored: .ai/specs/idea-x from ${head}`));
  assert.ok(both(back).includes("fix it with ordinary tasks, then run `jig spec epic idea-x --finish` again"));
  assert.ok(exists(dir, ROADMAP));
  assert.ok(exists(dir, ".ai/specs/idea-x/spec.md"));
  assert.ok(readFile(dir, ROADMAP).split("\n").includes("Epic: epic/idea-x"));
  git(dir, "diff", "--cached", "--quiet");

  // A committed removal, with an unrelated commit landing on the epic afterwards: the deletion commit found is the one
  // that removed the spec, not the later unrelated one.
  await ok(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "finish epic idea-x");
  const del = git(dir, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(dir, "unrelated.txt"), "unrelated\n");
  git(dir, "add", "unrelated.txt");
  git(dir, "commit", "-q", "-m", "unrelated work on the epic");
  const history = await jig(dir, ["spec", "epic", "idea-x", "--reopen"]);
  assert.equal(history.code, 0);
  assert.ok(both(history).includes(`restored: .ai/specs/idea-x from ${git(dir, "rev-parse", "--short", `${del}^`).trim()}`));
  assert.ok(readFile(dir, ROADMAP).split("\n").includes("Epic: epic/idea-x"));
  git(dir, "diff", "--cached", "--quiet");
});

test("--reopen runs on the epic or a branch cut from it, and needs a removed spec in the history", async (t) => {
  const dir = await epicReadyToFinish(t, "idea-x");
  await ok(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "finish epic idea-x");
  git(dir, "checkout", "-q", "main");
  git(dir, "rm", "-rq", ".ai/specs/idea-x");
  git(dir, "commit", "-q", "-m", "drop the spec from main");
  git(dir, "checkout", "-q", "-b", "other-branch");
  const off = await jig(dir, ["spec", "epic", "idea-x", "--reopen"]);
  assert.equal(off.code, 1);
  assert.match(both(off), /spec epic: --reopen runs on epic\/idea-x or on a branch cut from it; switch to one first/);

  const none = taskProject(t);
  const never = await jig(none, ["spec", "epic", "never-existed", "--reopen"]);
  assert.equal(never.code, 1);
  assert.match(both(never), /spec epic: no removed spec never-existed in the history of this branch/);
});
