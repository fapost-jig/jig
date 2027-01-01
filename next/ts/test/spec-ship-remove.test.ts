// `jig spec ship` of a spec that is gone (`spec close`): the level that gates every mode, and the removal committed on
// `close/<id>`, pushed, and opened as a pull request into main. Moved from v0.51.2 tests/spec.t.sh (task
// bash-tests-to-ts-4); the declare and epic modes are in spec-ship-declare and -epic, the final one in -epic and spec-final-*.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addOrigin, both, commitAll, head, rev } from "./fixture-helpers.ts";
import { SpecShip, closed, declared, finished, hasRef, setLocal, shipProject, writeSpecFromTemplates } from "./spec-ship-helpers.ts";
import { git, writeFile } from "./task-helpers.ts";

const MSG = ["--message-file", "msg.txt"];

test("the level of the clone gates the ship: none exits 3 and changes nothing, an invalid one dies", async (t) => {
  const dir = await declared(t, "idea-x");
  const ship = new SpecShip(dir);

  let r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 3, both(r));
  assert.ok(both(r).includes("spec ship: agent.git is none in this clone"), both(r));
  assert.equal(head(dir), "main");
  assert.ok(git(dir, "status", "--porcelain", "--", ".ai/specs/idea-x").includes("A  .ai/specs/idea-x/roadmap.md"));

  // agent.git in the project's config is not read: only the clone's own settings are (adr-20260921).
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "agent.git: pr\n");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 3, both(r));

  setLocal(dir, "agent.git", "yolo");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("spec ship: invalid agent.git: yolo (expected none|commit|push|pr|merge)"), both(r));
});

test("a spec that is neither here nor removed in the history of the branch dies", async (t) => {
  const dir = shipProject(t);
  setLocal(dir, "agent.git", "pr");
  const r = await new SpecShip(dir).ship("nope");
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("no spec nope here, and none removed in the history of this branch"), both(r));
});

test("a removal at commit is cut on close/<id> and commits only the spec, naming what it leaves out", async (t) => {
  const dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  writeFile(dir, "stray.txt", "stray\n");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.ok(out.includes("mode: remove"), out);
  assert.ok(out.includes("switched to close/idea-x"), out);
  assert.ok(out.includes("stopped at commit"), out);
  assert.equal(head(dir), "close/idea-x");
  assert.equal(git(dir, "show", "--name-only", "--format=", "HEAD").trim(), ".ai/specs/idea-x/roadmap.md\n.ai/specs/idea-x/spec.md");
  assert.ok(git(dir, "status", "--porcelain").includes("?? stray.txt"));
  // jig_ship_commit is shared with task ship and upgrade: what the commit leaves out is named in a warning.
  assert.ok(out.includes("spec ship: these changes are not part of this commit; stage them and ship again if they belong to it:"), out);
  assert.ok(out.includes("stray.txt"), out);
  assert.ok(!out.includes("msg.txt"), out);
});

test("a removal already committed on the default branch cuts no branch", async (t) => {
  const dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "commit", "-q", "-m", "remove idea-x by hand");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("nothing of .ai/specs/idea-x/ is left to commit"), both(r));
  assert.equal(head(dir), "main");
  assert.ok(!hasRef(dir, "refs/heads/close/idea-x"), "a branch was cut for a removal with nothing to commit");
});

test("a removed spec that declared two epics is refused", async (t) => {
  const dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "reset", "-q", "--hard", "HEAD");
  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "\nEpic: epic/a\nEpic: epic/b\n");
  commitAll(dir, "two epics");
  git(dir, "rm", "-rq", ".ai/specs/idea-x");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("declares more than one epic"), both(r));
});

test("a removal that is not staged yet is staged by the ship itself", async (t) => {
  const dir = shipProject(t);
  writeSpecFromTemplates(dir, "idea-x");
  commitAll(dir, "add spec");
  fs.rmSync(path.join(dir, ".ai", "specs", "idea-x"), { recursive: true, force: true });
  writeFile(dir, "msg.txt", "Close\n\nDone.\n");
  setLocal(dir, "agent.git", "commit");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("mode: remove"), both(r));
  assert.equal(git(dir, "ls-files", "--", ".ai/specs/idea-x"), "");
});

test("a removal at push pushes the close branch and stops", async (t) => {
  const dir = closed(t, "idea-x");
  addOrigin(dir);
  setLocal(dir, "agent.git", "push");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("pushed close/idea-x"), both(r));
  assert.ok(both(r).includes("stopped at push"), both(r));
  assert.ok(git(dir, "ls-remote", "origin", "refs/heads/close/idea-x").includes("refs/heads/close/idea-x"));
});

test("a removal at pr opens the pull request into main", async (t) => {
  const dir = closed(t, "idea-x");
  addOrigin(dir);
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("mode: remove"), both(r));
  assert.ok(both(r).includes("pr https://github.com/example/example/pull/99"), both(r));
  const argv = ship.stub.createArgv ?? "";
  assert.ok(argv.includes("--base\nmain\n"), argv);
  assert.ok(argv.includes("--head\nclose/idea-x\n"), argv);
  assert.ok(argv.includes("--title\nClose idea-x\n"), argv);
  assert.ok(ship.calls().includes("gh pr create --base main --head close/idea-x"), ship.calls());
});

test("a removal at none exits 3 and stays on main", async (t) => {
  const dir = closed(t, "idea-x");
  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 3, both(r));
  assert.equal(head(dir), "main");
});

test("a removal needs a message file", async (t) => {
  const dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  const r = await new SpecShip(dir).ship("idea-x");
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("removing commits; --message-file is required"), both(r));
});

test("a removal refuses what is staged outside the spec, and an epic branch", async (t) => {
  let dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  writeFile(dir, "other.txt", "x\n");
  git(dir, "add", "other.txt");
  let before = rev(dir, "HEAD");

  let r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("a removal commits only .ai/specs/idea-x/; staged outside it:"), both(r));
  assert.ok(both(r).includes("other.txt"), both(r));
  assert.equal(rev(dir, "HEAD"), before);
  assert.equal(head(dir), "main");

  dir = closed(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "checkout", "-q", "-b", "epic/other");
  before = rev(dir, "HEAD");
  r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("epic/other is an epic branch; the removal goes into main from a branch of its own"), both(r));
  assert.equal(rev(dir, "HEAD"), before);
});

test("a removed spec with an open epic is still the epic's final pull request", async (t) => {
  const dir = await finished(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("mode: final"), both(r));
  assert.ok(!both(r).includes("mode: remove"), both(r));
});

