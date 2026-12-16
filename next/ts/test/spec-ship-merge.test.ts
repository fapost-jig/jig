// `jig spec ship` of an epic's final pull request: when the ship merges it (at agent.git merge, in an unattended run
// only, with a merge commit, once CI passed and the epic is whole), when it leaves the merge to a person, and the
// release epics whose notes must name the tip of main. Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4); the
// fake forge answers `gh` as the bash tests' `mfin_stub_gh` did.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { both, head } from "./fixture-helpers.ts";
import { hasRef, mergeReady, originGit, setLocal, unsetLocal } from "./spec-ship-helpers.ts";
import { git, writeFile } from "./task-helpers.ts";

const MSG = ["--message-file", "msg.txt"];
const PATTERN = "[A-Z]+-[0-9]+";
const URL = "https://github.com/example/example/pull/99";

/** A task of the epic with a state file and, when `branch` is true, a branch of its own that the epic does not contain. */
function taskOfEpic(dir: string, id: string, status: string): void {
  const c = git(dir, "commit-tree", "-p", "HEAD", "-m", "work", "HEAD^{tree}").trim();
  git(dir, "branch", `task/${id}`, c);
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nstatus: ${status}\nbranch: task/${id}\nbase_branch: epic/idea-x\n`);
}

test("an unattended merge goes in with a merge commit only, then leaves the finish branch behind and keeps the epic", async (t) => {
  const ship = await mergeReady(t, "idea-x");
  const dir = ship.dir;

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.ok(out.includes("mode: final"), out);
  assert.ok(!out.includes("release: "), out);
  assert.ok(out.includes(`merged ${URL}`), out);
  // The shipped commit from HEAD's reflog: after the merge this checkout is back on main and the finish branch is gone.
  const shipped = git(dir, "log", "-g", "-1", "--format=%H", "--grep=^Release idea-x", "HEAD").trim();
  assert.ok(shipped !== "");
  const argv = ship.stub.mergeArgv ?? "";
  assert.ok(argv.includes(`--match-head-commit\n${shipped}\n`), argv);
  assert.ok(argv.includes("--merge"), argv);
  // The finish branch leaves with the release; the epic is never Jig's to delete (adr-20261007).
  assert.ok(out.includes("spec ship: back on main"), out);
  assert.ok(out.includes("spec ship: deleted branch finish/idea-x"), out);
  assert.equal(head(dir), "main");
  assert.ok(!hasRef(dir, "refs/heads/finish/idea-x"), "the finish branch is still here");
  assert.ok(hasRef(dir, "refs/heads/epic/idea-x"), "the epic branch was deleted");
  assert.ok(!ship.calls().includes("--admin"), ship.calls());
  assert.ok(!ship.calls().includes("--auto"), ship.calls());
  assert.ok(!(ship.stub.createArgv ?? "").includes("--draft"), ship.stub.createArgv);
});

test("a release epic prints its recorded level, and a feature epic's merge ignores release.merge", async (t) => {
  let ship = await mergeReady(t, "idea-x", { release: "patch" });
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("release: patch"), both(r));
  assert.ok(both(r).includes("merged "), both(r));

  // A feature epic raises no version: release.merge is about releases, so it does not hold the merge of one.
  ship = await mergeReady(t, "idea-x");
  setLocal(ship.dir, "release.merge", "human");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(`merged ${URL}`), both(r));
  assert.ok(!both(r).includes("release.merge"), both(r));
});

test("a release epic ships when its notes name the tip of main", async (t) => {
  const ship = await mergeReady(t, "idea-x", { release: "minor" });
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("release: minor"), both(r));
  assert.ok(both(r).includes("pushed finish/idea-x"), both(r));
  assert.ok(both(r).includes(`merged ${URL}`), both(r));
});

test("a release epic without a notes trailer is not sent", async (t) => {
  const ship = await mergeReady(t, "idea-x", { release: "minor", noNotes: true });
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  const out = both(r);
  assert.ok(out.includes("spec ship: not sent: the epic raises the version, and none of its commits names the commit its release notes describe"), out);
  // Where the trailer goes: the check reads only the epic's commits, so a trailer in this ship's own --message-file would never count.
  assert.ok(out.includes("the trailer counts only on a commit the epic already has, never in spec ship's own --message-file"), out);
  assert.ok(out.includes("jig task set <task> notes_through <sha>, ship that task into the epic, then run spec ship again"), out);
  assert.equal(originGit(ship.dir, "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(head(ship.dir), "epic/idea-x");
  assert.equal(ship.stub.createArgv, undefined);
  assert.equal(ship.stub.mergeArgv, undefined);
});

test("a release epic is not sent when main moved past the commit its notes describe", async (t) => {
  const ship = await mergeReady(t, "idea-x", { release: "minor", mainAfterNotes: true });
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  const out = both(r);
  assert.ok(out.includes("spec ship: not sent: the epic raises the version, and 1 commit(s) reached the base after the commit the release notes describe"), out);
  assert.ok(out.includes("work merged after the notes"), out);
  assert.ok(out.includes("ship that task into the epic, then run spec ship again"), out);
  assert.equal(originGit(ship.dir, "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(ship.stub.createArgv, undefined);
});

test("the merge is the human's outside an unattended run, release epic or not, and when release.merge is human", async (t) => {
  let ship = await mergeReady(t, "idea-x");
  setLocal(ship.dir, "autopilot.unattended", "false");
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(`pr ${URL}`), both(r));
  assert.ok(both(r).includes("not merged: the epic's final merge is the human's outside an unattended run"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x", { release: "patch" });
  setLocal(ship.dir, "autopilot.unattended", "false");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: the epic's final merge is the release, and outside an unattended run it is the human's"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x", { release: "patch" });
  setLocal(ship.dir, "release.merge", "human");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(`pr ${URL}`), both(r));
  assert.ok(both(r).includes("not merged: release.merge is human in this clone; the release's merge is the person's"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
});

test("an unattended clone goes by autopilot.git, and an attended one by agent.git", async (t) => {
  // adr-20260921 (amended 2026-10-08): a person who held their runs to `pr` is not merged past by `agent.git: merge`.
  let ship = await mergeReady(t, "idea-x");
  setLocal(ship.dir, "autopilot.git", "pr");
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("spec ship: git level pr (autopilot.git)"), both(r));
  assert.ok(both(r).includes(`pr ${URL}`), both(r));
  assert.ok(!both(r).includes("merged "), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x");
  setLocal(ship.dir, "agent.git", "pr");
  setLocal(ship.dir, "autopilot.git", "merge");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("spec ship: git level merge (autopilot.git)"), both(r));
  assert.ok(both(r).includes(`merged ${URL}`), both(r));

  ship = await mergeReady(t, "idea-x");
  setLocal(ship.dir, "autopilot.unattended", "false");
  setLocal(ship.dir, "agent.git", "pr");
  setLocal(ship.dir, "autopilot.git", "none");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("spec ship: git level pr (agent.git)"), both(r));
  assert.ok(both(r).includes(`pr ${URL}`), both(r));
});

test("autopilot.unattended in the project's config does not make a run unattended", async (t) => {
  const ship = await mergeReady(t, "idea-x");
  unsetLocal(ship.dir, "autopilot.unattended");
  fs.appendFileSync(path.join(ship.dir, ".ai", "config.yaml"), "autopilot.unattended: true\n");
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: the epic's final merge is the human's outside an unattended run"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
});

test("the merge is held where merge commits are not allowed, on a major release, and on a red check", async (t) => {
  let ship = await mergeReady(t, "idea-x");
  ship.stub.repo = "false true true";
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: the repository does not allow merge commits, and this merge keeps its ancestry only with one"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x", { release: "major" });
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("release: major"), both(r));
  assert.ok((ship.stub.createArgv ?? "").includes("--draft"), ship.stub.createArgv);
  assert.ok((ship.stub.createBody ?? "").includes("Needs a human: major release?"), ship.stub.createBody);
  assert.ok((ship.stub.createBody ?? "").includes("The epic, finished."), ship.stub.createBody);
  assert.ok(both(r).includes("not merged: a major release needs a human; the pull request is a draft"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x");
  ship.stub.checks = "fail";
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: a check failed"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
});

test("the merge is held while the epic has unchecked roadmap items or a task of it not merged into it", async (t) => {
  let ship = await mergeReady(t, "idea-x", { extra: "`t-2` — the item nobody finished" });
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: the epic is not finished: 1 roadmap item(s) unchecked, first: `t-2` — the item nobody finished"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);

  ship = await mergeReady(t, "idea-x");
  taskOfEpic(ship.dir, "t-9", "ready");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("not merged: task(s) cut from epic/idea-x not merged into it: t-9"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
});

test("an abandoned or an archived task of the epic does not hold the merge", async (t) => {
  for (const status of ["abandoned", "archived"]) {
    const ship = await mergeReady(t, "idea-x");
    taskOfEpic(ship.dir, "t-9", status);
    const r = await ship.ship("idea-x", ...MSG);
    assert.equal(r.code, 0, `${status}: ${both(r)}`);
    assert.ok(both(r).includes(`merged ${URL}`), `${status}: ${both(r)}`);
  }
});

test("an epic without the latest main is refused at merge, and nothing is merged", async (t) => {
  const ship = await mergeReady(t, "idea-x");
  // main moved on without the epic: a commit on main made without leaving the epic or touching its index.
  git(ship.dir, "update-ref", "refs/heads/main", git(ship.dir, "commit-tree", "-p", "main", "-m", "new work on main", "main^{tree}").trim());
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("epic/idea-x does not contain the latest main"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
});


test("an epic whose roadmap declares Issue: names it in the commit's first line and the pull request's title", async (t) => {
  const ship = await mergeReady(t, "idea-x", { head: ["Issue: PROJ-12"], pattern: PATTERN });
  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("issue PROJ-12 added to the message's first line"), both(r));
  const argv = ship.stub.createArgv ?? "";
  assert.ok(argv.includes("--title\nPROJ-12 Release idea-x\n"), argv);
  const shipped = git(ship.dir, "log", "-g", "-1", "--format=%s", "--grep=Release idea-x", "HEAD").trim();
  assert.equal(shipped, "PROJ-12 Release idea-x");
  // The file the person wrote is not changed: a copy of it carried the issue.
  assert.equal(fs.readFileSync(path.join(ship.dir, "msg.txt"), "utf8").split("\n")[0], "Release idea-x");
});

test("an epic's final pull request keeps its title when the message already names the issue, and without Issue: it is untouched", async (t) => {
  let ship = await mergeReady(t, "idea-x", { head: ["Issue: PROJ-12"], pattern: PATTERN });
  writeFile(ship.dir, "msg.txt", "PROJ-12 Release idea-x\n\nThe epic, finished.\n");
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(!both(r).includes("added to the message's first line"), both(r));
  assert.ok((ship.stub.createArgv ?? "").includes("--title\nPROJ-12 Release idea-x\n"), ship.stub.createArgv);

  ship = await mergeReady(t, "idea-x", { pattern: PATTERN });
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok((ship.stub.createArgv ?? "").includes("--title\nRelease idea-x\n"), ship.stub.createArgv);
});

test("an Issue: line that is no whole issue, or two that disagree, refuses the final ship before anything is sent", async (t) => {
  let ship = await mergeReady(t, "idea-x", { head: ["Issue: PROJ-12"] });
  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("Issue: PROJ-12, which is not a whole issue by task.issue_pattern"), both(r));
  assert.equal(ship.stub.createArgv, undefined);
  assert.equal(originGit(ship.dir, "for-each-ref", "refs/heads/finish").trim(), "");

  ship = await mergeReady(t, "idea-x", { head: ["Issue: PROJ-12", "Issue: PROJ-13"], pattern: PATTERN });
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("Issue: lines that disagree"), both(r));
  assert.equal(ship.stub.createArgv, undefined);
});
