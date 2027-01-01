// `jig spec ship` of a spec that is here and whose epic is not on main yet: the declaration committed on `spec/<id>`,
// pushed, and opened as a pull request into main, and what the ship checks before it sends anything. Moved from v0.51.2
// tests/spec.t.sh (task bash-tests-to-ts-4).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ExecCmd } from "../src/core/exec.ts";
import { addOrigin, both, head, rev } from "./fixture-helpers.ts";
import { SpecShip, declared, hasRef, originGit, setLocal } from "./spec-ship-helpers.ts";
import { git, writeFile } from "./task-helpers.ts";

const MSG = ["--message-file", "msg.txt"];

/** `sship_move_main`: origin's main gains `file` with `content`, committed from a second clone, so the checkout is behind it until the ship fetches. */
function moveMain(dir: string, file: string, content: string): void {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "jig-ts-other-"));
  try {
    git(other, "clone", "-q", path.join(dir, "origin.git"), ".");
    fs.mkdirSync(path.dirname(path.join(other, file)), { recursive: true });
    fs.writeFileSync(path.join(other, file), `${content}\n`);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "main moves");
    git(other, "push", "-q", "origin", "main");
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
}

test("a declaration at commit leaves main, is committed on spec/<id>, and nothing goes to main", async (t) => {
  const dir = await declared(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  const mainSha = rev(dir, "main");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.ok(out.includes("mode: declare"), out);
  assert.ok(out.includes("switched to spec/idea-x"), out);
  assert.ok(out.includes("committed "), out);
  assert.ok(out.includes("stopped at commit: push is the human's"), out);
  assert.equal(head(dir), "spec/idea-x");
  assert.equal(rev(dir, "main"), mainSha, "nothing may be committed to main");
  assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Declare idea-x");
});

test("a declaration needs a message file, and refuses what is staged outside the spec or under the workspace", async (t) => {
  const dir = await declared(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  const ship = new SpecShip(dir);

  let r = await ship.ship("idea-x");
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("declaring commits; --message-file is required"), both(r));
  assert.equal(head(dir), "main");

  writeFile(dir, "other.txt", "other\n");
  git(dir, "add", "other.txt");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("a declaration commits only .ai/specs/idea-x/; staged outside it:"), both(r));
  assert.ok(both(r).includes("other.txt"), both(r));
  assert.equal(head(dir), "main");
  git(dir, "reset", "-q", "other.txt");

  writeFile(dir, ".ai/workspace/tasks/T-1/notes.md", "x\n");
  git(dir, "add", "-f", ".ai/workspace/tasks/T-1/notes.md");
  r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("staged changes under .ai/workspace/ or .ai/runtime/ are not shippable"), both(r));
});

test("a declaration refuses when its branch exists already", async (t) => {
  const dir = await declared(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  git(dir, "branch", "spec/idea-x");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("spec/idea-x exists already; switch to it and run again"), both(r));
  assert.equal(head(dir), "main");
});

test("a declaration at pr pushes the branch and opens the pull request into main", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.ok(out.includes("mode: declare"), out);
  assert.ok(out.includes("pushed spec/idea-x"), out);
  assert.ok(out.includes("pr https://github.com/example/example/pull/99"), out);
  assert.ok(out.includes("once spec/idea-x is merged into main, run `jig spec epic idea-x` to cut epic/idea-x"), out);
  assert.ok(hasRef(path.join(dir, "origin.git"), "refs/heads/spec/idea-x"), "spec/idea-x was not pushed");
  const argv = ship.stub.createArgv ?? "";
  assert.ok(argv.includes("--base\nmain\n"), argv);
  assert.ok(argv.includes("--head\nspec/idea-x\n"), argv);
  assert.ok(argv.includes("--title\nDeclare idea-x\n"), argv);
});

test("a ship that would open a pull request refuses before pushing when the account of the clone is not held", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  git(dir, "remote", "set-url", "origin", "https://github.com/example/example.git");
  git(dir, "remote", "set-url", "--push", "origin", path.join(dir, "origin.git"));
  setLocal(dir, "agent.git", "pr");
  setLocal(dir, "github.account", "dave");
  const headBefore = rev(dir, "HEAD");
  const ship = new SpecShip(dir);
  // gh holds no token for that account: the refusal under test.
  ship.forge.rules.unshift({ match: /^auth token --hostname github\.com --user dave$/, answer: { code: 1, stderr: "no oauth token found for github.com account dave" } });

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("github.account is dave"), both(r));
  assert.ok(both(r).includes("Nothing was sent; the commit is on this machine"), both(r));
  assert.equal(rev(dir, "HEAD~1"), headBefore, "the refusal left more or less than the one local commit");
  assert.ok(!hasRef(path.join(dir, "origin.git"), "refs/heads/spec/idea-x"), "spec/idea-x was pushed");
  assert.equal(ship.stub.createArgv, undefined);
});

test("a declaration that conflicts with the main origin moved to is refused before anything is pushed", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  const mainSha = rev(dir, "main");
  moveMain(dir, ".ai/specs/idea-x/roadmap.md", "a different roadmap");
  setLocal(dir, "agent.git", "pr");
  const statusBefore = git(dir, "status", "--porcelain", "--untracked-files=no").split("\n").filter((l) => !l.startsWith("A  .ai/specs/idea-x/"));
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  const out = both(r);
  assert.ok(out.includes("does not merge into origin/main without conflicts"), out);
  assert.ok(out.includes(".ai/specs/idea-x/roadmap.md"), out);
  assert.ok(out.includes("Nothing was pushed"), out);
  assert.ok(!hasRef(path.join(dir, "origin.git"), "refs/heads/spec/idea-x"), "spec/idea-x was pushed");
  assert.equal(ship.stub.createArgv, undefined);
  // The commit took the staged spec; what else was modified stays as it was.
  const statusAfter = git(dir, "status", "--porcelain", "--untracked-files=no").split("\n");
  assert.deepEqual(statusAfter, statusBefore, "the check changed the tree or the index");
  assert.equal(head(dir), "spec/idea-x");
  assert.equal(rev(dir, "HEAD~1"), mainSha, "the refusal left more or less than the one local commit");
});

test("main moved, but not under the declaration: the branch still merges cleanly and ships", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  moveMain(dir, "other.txt", "unrelated");
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("pushed spec/idea-x"), both(r));
  assert.ok(both(r).includes("pr https://github.com/example/example/pull/99"), both(r));
  assert.notEqual(ship.stub.createArgv, undefined, "no pull request was opened");
  assert.ok(originGit(dir, "rev-parse", "--verify", "--quiet", "refs/heads/spec/idea-x").trim() !== "");
});

test("a git that cannot check the merge (merge-tree --write-tree, before 2.38) makes the ship warn and go on", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  moveMain(dir, ".ai/specs/idea-x/roadmap.md", "a different roadmap");
  setLocal(dir, "agent.git", "pr");
  const ship = new SpecShip(dir);

  const r = await ship.jigVia(
    (inner) => (cmd: ExecCmd, args, opts) =>
      cmd === "git" && args.includes("merge-tree")
        ? Promise.resolve({ code: 129, stdout: Buffer.from(""), stderr: Buffer.from("usage: git merge-tree <base-tree> <branch1> <branch2>\n") })
        : inner(cmd, args, opts),
    "spec",
    "ship",
    "idea-x",
    ...MSG,
  );
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("could not check whether spec/idea-x merges into main without conflicts"), both(r));
  assert.ok(both(r).includes("pushed spec/idea-x"), both(r));
});

test("a declaration at merge opens the pull request and never merges it", async (t) => {
  const dir = await declared(t, "idea-x");
  addOrigin(dir);
  setLocal(dir, "agent.git", "merge");
  setLocal(dir, "autopilot.unattended", "true");
  const ship = new SpecShip(dir);

  const r = await ship.ship("idea-x", ...MSG);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes("mode: declare"), both(r));
  assert.ok(both(r).includes("pr https://github.com/example/example/pull/99"), both(r));
  assert.ok(!both(r).includes("merged https"), both(r));
  assert.equal(ship.stub.mergeArgv, undefined);
  assert.ok(!ship.calls().includes("pr merge"), ship.calls());
});

test("a spec whose Release: line is not a level is refused", async (t) => {
  const dir = await declared(t, "idea-x");
  setLocal(dir, "agent.git", "commit");
  fs.appendFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "Release: soon\n");

  const r = await new SpecShip(dir).ship("idea-x", ...MSG);
  assert.equal(r.code, 1, both(r));
  assert.ok(both(r).includes("records an invalid release level: soon"), both(r));
});
