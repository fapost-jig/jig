// `jig spec ship` of a spec whose epic is cut here (mode epic: the epic pushed, nothing committed) and of an epic's
// final pull request (mode final: the removal committed on `finish/<id>`, pushed, opened into main). Moved from v0.51.2
// tests/spec.t.sh (task bash-tests-to-ts-4); the final merge in an unattended run is in spec-ship-merge.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addOrigin, both, head, rev } from "./fixture-helpers.ts";
import { fixtureTask } from "./spec-epic-helpers.ts";
import { SpecShip, cut, epicReady, finished, hasRef, originGit, setLocal } from "./spec-ship-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

const MSG = ["--message-file", "msg.txt"];
const PR = "pr https://github.com/example/example/pull/99";

test("an epic cut here is pushed at push, and its commit left to the human at commit", async (t) => {
  let dir = await cut(t, "idea-x");
  setLocal(dir, "agent.git", "push");
  let r = await new SpecShip(dir).ship("idea-x");
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("mode: epic"), both(r));
  assert.ok(both(r).includes("pushed epic/idea-x"), both(r));
  assert.equal(rev(dir, "epic/idea-x"), originGit(dir, "rev-parse", "refs/heads/epic/idea-x").trim());
  assert.equal(head(dir), "main");

  dir = await cut(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  r = await new SpecShip(dir).ship("idea-x");
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("stopped at commit: pushing epic/idea-x is the human's"), both(r));
  assert.ok(!hasRef(path.join(dir, "origin.git"), "refs/heads/epic/idea-x"), "epic/idea-x was pushed at agent.git: commit");
});

test("pushing the epic commits nothing, so something staged is refused", async (t) => {
  const dir = await cut(t, "idea-x");
  setLocal(dir, "agent.git", "push");
  writeFile(dir, "x.txt", "x\n");
  git(dir, "add", "x.txt");
  const r = await new SpecShip(dir).ship("idea-x");
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("pushing epic/idea-x commits nothing, and something is staged"), both(r));
});

test("an epic is never pushed by force when origin moved past it", async (t) => {
  const dir = await cut(t, "idea-x");
  setLocal(dir, "agent.git", "push");
  const ship = new SpecShip(dir);
  await ship.ship("idea-x");
  // Someone else pushes to the epic; this clone commits on it too.
  const other = path.join(dir, "other");
  git(dir, "clone", "-q", "origin.git", "other");
  git(other, "checkout", "-q", "epic/idea-x");
  writeFile(other, "t.txt", "theirs\n");
  git(other, "add", "t.txt");
  git(other, "commit", "-q", "-m", "theirs");
  git(other, "push", "-q", "origin", "epic/idea-x");
  fs.rmSync(other, { recursive: true, force: true });
  git(dir, "checkout", "-q", "epic/idea-x");
  writeFile(dir, "o.txt", "ours\n");
  git(dir, "add", "o.txt");
  git(dir, "commit", "-q", "-m", "ours");

  const r = await ship.ship("idea-x");
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("spec ship: git push failed"), both(r));
});

test("the final pull request commits the removal on finish/<id>, pushes it, and opens the pull request into main", async (t) => {
  const dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "pr");
  const epicBefore = originGit(dir, "rev-parse", "refs/heads/epic/idea-x").trim();
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.ok(out.includes("mode: final"), out);
  assert.ok(out.includes("committed "), out);
  assert.ok(out.includes("switched to finish/idea-x"), out);
  assert.ok(out.includes("pushed finish/idea-x"), out);
  assert.ok(!out.includes("pushed epic/idea-x"), out);
  assert.equal(head(dir), "finish/idea-x");
  assert.equal(originGit(dir, "rev-parse", "refs/heads/epic/idea-x").trim(), epicBefore);
  assert.ok(out.includes(PR), out);
  assert.equal(git(dir, "ls-files", "--", ".ai/specs/idea-x"), "");
  const argv = ship.stub.createArgv ?? "";
  assert.ok(argv.includes("--base\nmain\n"), argv);
  assert.ok(argv.includes("--head\nfinish/idea-x\n"), argv);
  assert.ok(argv.includes("--title\nFinish idea-x\n"), argv);
});

test("a release branch cut from the epic still ships on finish/<id>, and spec epic --finish runs on it", async (t) => {
  let dir = await epicReady(t, "idea-x");
  addOrigin(dir);
  git(dir, "checkout", "-q", "-b", "release/1.0.0");
  await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  git(dir, "add", "-A", ".ai/specs/idea-x");
  writeFile(dir, "msg.txt", "Finish idea-x\n\nThe epic, finished.\n");
  setLocal(dir, "agent.git", "pr");
  const epicBefore = originGit(dir, "rev-parse", "refs/heads/epic/idea-x").trim();
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("switched to finish/idea-x"), both(r));
  assert.ok(both(r).includes("pushed finish/idea-x"), both(r));
  assert.equal(originGit(dir, "rev-parse", "refs/heads/epic/idea-x").trim(), epicBefore);
  assert.ok((ship.stub.createArgv ?? "").includes("--head\nfinish/idea-x\n"), ship.stub.createArgv);

  // `spec epic --finish` itself runs on a branch cut from the epic.
  dir = await epicReady(t, "idea-x");
  git(dir, "checkout", "-q", "-b", "release/1.0.0");
  const f = await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  assert.equal(f.code, 0, both(f));
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md")));
});

test("a pull request already open is reported instead of a second one", async (t) => {
  const dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);
  ship.stub.existing = "https://github.com/example/example/pull/7";

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("pr https://github.com/example/example/pull/7 (already open)"), both(r));
  assert.equal(ship.stub.createArgv, undefined);
  assert.ok(!ship.calls().includes("pr create"), ship.calls());
});

test("the final pull request refuses an unstaged removal, an epic without the latest main, and a run off the epic", async (t) => {
  let dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "reset", "-q", "--", ".ai/specs/idea-x");
  let r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("the removal of .ai/specs/idea-x/ is not staged"), both(r));

  // main moved on without the epic: a commit on main made without leaving the epic or touching its index.
  dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  const next = git(dir, "commit-tree", "-p", "main", "-m", "new work on main", "main^{tree}").trim();
  git(dir, "update-ref", "refs/heads/main", next);
  r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("epic/idea-x does not contain the latest main; merge main into it first"), both(r));

  dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "commit", "-q", "-m", "finish");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "release", "epic/idea-x");
  r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("an epic's final pull request runs on epic/idea-x or on a branch cut from it; switch to one first"), both(r));
});

test("a feature epic that raises the version is refused before anything is sent", async (t) => {
  const dir = await finished(t, "idea-x", "1.0.0");
  setLocal(dir, "agent.git", "pr");
  fs.writeFileSync(path.join(dir, "VERSION"), "1.1.0\n");
  git(dir, "add", "VERSION");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(
    both(r).includes(
      "spec ship: a feature epic does not raise the version; the release is made apart from it (jig-release). Take the version raise out of epic/idea-x, or declare the epic a release with a Release: line",
    ),
    both(r),
  );
  assert.equal(originGit(dir, "for-each-ref", "refs/heads/finish").trim(), "");
  assert.equal(head(dir), "epic/idea-x");
  assert.equal(ship.stub.createArgv, undefined);
});

test("a feature epic whose commits already raise the version is refused", async (t) => {
  const dir = await epicReady(t, "idea-x", "1.0.0");
  // The bump reaches the epic as an item shipped by its route, so the finish itself goes through.
  const base = rev(dir, "HEAD");
  git(dir, "checkout", "-q", "-b", "task/bump");
  fs.writeFileSync(path.join(dir, "VERSION"), "1.0.1\n");
  git(dir, "commit", "-q", "-am", "bump on the epic");
  const shipped = rev(dir, "HEAD");
  git(dir, "checkout", "-q", "epic/idea-x");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge bump", "task/bump");
  fixtureTask(dir, "bump", "task/bump", "consolidated", { class: "T1", base_branch: "epic/idea-x", base_commit: base, shipped_head: shipped });
  addOrigin(dir);
  await jig(dir, ["spec", "epic", "idea-x", "--finish", "--leftovers-handled"]);
  git(dir, "add", "-A", ".ai/specs/idea-x");
  writeFile(dir, "msg.txt", "Finish idea-x\n\nThe epic, finished.\n");
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("a feature epic does not raise the version"), both(r));
  assert.equal(ship.stub.createArgv, undefined);
});

test("a feature epic that leaves the version alone ships", async (t) => {
  const dir = await finished(t, "idea-x", "1.0.0");
  setLocal(dir, "agent.git", "pr");
  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(PR), both(r));
});

