// `jig spec drop --json`: the item of an abandoned task, closed in Jig's own tree (moved from v0.51.2 tests/spec.t.sh, task
// bash-tests-to-ts-4). The text form edits this checkout (spec-drop-command.test.ts); this one never moves a checkout, so none
// of its checkout refusals apply (adr-20261104-a-write-goes-in-jigs-own-tree).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { githubForge, snapshot, treeGone } from "./owntree-fixture-helpers.ts";
import { aheadOfMain, declareEpic, dropTree, revisionOf, workspaceOf, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

const drop = (dir: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "drop", ...args, "--json"]);
const clean = { tree: false, lock: false, worktrees: 1 };
const roadmapHere = (dir: string): string => fs.readFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "utf8");

test("the item is closed on the spec branch and no checkout moves", async (t) => {
  const dir = dropTree(t, "commit");
  const head = git(dir, "rev-parse", "main");
  const before = snapshot(dir);
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(snapshot(dir), before, "a checkout moved");
  assert.equal(git(dir, "rev-parse", "main"), head, "main moved");
  assert.equal(r.out.split("\n").length - 1, 1, "one line");
  assert.ok(r.out.includes('"data":{"spec":"idea-x","task":"t-1","item":{"id":"i-'), r.out);
  assert.ok(
    r.out.includes('"text":"`t-1` — the thing — dropped (2026-11-01): superseded","checked":true,"task":"t-1","fog":false,"phase":1},"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'),
    r.out,
  );
  assert.ok(r.out.includes('"commits":1,"pushed":false,"pr":null,"merged":false,"committed":true,"level":"commit"'), r.out);
  assert.equal(aheadOfMain(dir), 1);
  assert.ok(writtenRoadmap(dir).includes("- [x] `t-1` — the thing — dropped (2026-11-01): superseded"), writtenRoadmap(dir));
  assert.ok(roadmapHere(dir).includes("- [ ] `t-1` — the thing"), "the checkout's roadmap changed");
  assert.equal(git(dir, "log", "-1", "--format=%s", "spec/idea-x").trim(), "Close t-1 in the roadmap of idea-x");
  assert.equal(git(dir, "log", "-1", "--format=%b", "spec/idea-x").replace(/^\n+/gm, "").trim(), "superseded");
  assert.equal(git(dir, "show", "--name-only", "--format=", "spec/idea-x").trim(), ".ai/specs/idea-x/roadmap.md");
  assert.deepEqual(treeGone(dir), clean);
});

test("it names where the task moved", async (t) => {
  const dir = dropTree(t, "commit");
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/t-1/state"), "moved_to: pkg/mon#t-9\n");
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(writtenRoadmap(dir).includes("— moved to pkg/mon#t-9 (2026-11-01): superseded"), writtenRoadmap(dir));
  assert.equal(git(dir, "log", "-1", "--format=%b", "spec/idea-x").replace(/^\n+/gm, "").trim(), "Moved to pkg/mon#t-9. superseded");
});

test("a stale revision is refused and writes nothing; the revision of the read is taken", async (t) => {
  const dir = dropTree(t, "commit");
  const before = await revisionOf(dir);
  const r = await drop(dir, "t-1", "--revision", String(before + 5));
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"stale-revision"'), r.out);
  assert.equal(await revisionOf(dir), before, "a refused drop moved the revision");
  assert.equal(aheadOfMain(dir), 0);
  assert.deepEqual(treeGone(dir), clean);
  const ok = await drop(dir, "t-1", "--revision", String(before));
  assert.equal(ok.code, 0, ok.out + ok.err);
});

test("a second drop is already closed and writes nothing more", async (t) => {
  const dir = dropTree(t, "commit");
  assert.equal((await drop(dir, "t-1")).code, 0);
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"already-closed"'), r.out);
  assert.equal(aheadOfMain(dir), 1);
  assert.deepEqual(treeGone(dir), clean);
});

test("every refusal says its code and writes nothing", async (t) => {
  const dir = dropTree(t, "commit");
  const refuse = async (args: readonly string[], want: string, also?: string): Promise<void> => {
    const r = await drop(dir, ...args);
    assert.ok(r.out.includes(`"code":"${want}"`), `${args.join(" ")}: ${r.out}`);
    if (also !== undefined) assert.ok(r.out.includes(also), r.out);
  };
  const spec = (id: string, ...lines: string[]): void => fs.appendFileSync(path.join(dir, `.ai/workspace/tasks/${id}/task.md`), `${lines.join("\n")}\n`);
  const r = await jig(dir, ["spec", "drop", "--json"]);
  assert.ok(r.out.includes('"code":"usage"'), r.out);
  await refuse(["t-1", "extra"], "usage");
  await refuse(["t-1", "--revision"], "usage");
  await refuse(["t-1", "--revision", "08"], "usage");
  await refuse(["bad!id"], "usage");
  await refuse(["nope"], "not-found", "unknown task: nope");
  // A live task is not abandoned.
  workspaceOf(dir, "t-2", "active");
  spec("t-2", "Spec: .ai/specs/idea-x/");
  await refuse(["t-2"], "wrong-status");
  // An abandoned task linked to no spec.
  workspaceOf(dir, "t-3", "abandoned");
  await refuse(["t-3"], "not-found", "t-3 is not linked to a spec");
  // Linked to two.
  workspaceOf(dir, "t-4", "abandoned");
  spec("t-4", "Spec: .ai/specs/idea-x/", "Spec: .ai/specs/other/");
  await refuse(["t-4"], "failed", "links to more than one spec");
  // Linked to a spec the base does not have.
  workspaceOf(dir, "t-5", "abandoned");
  spec("t-5", "Spec: .ai/specs/nope/");
  await refuse(["t-5"], "not-found");
  // An item that names no such task.
  workspaceOf(dir, "t-6", "abandoned");
  spec("t-6", "Spec: .ai/specs/idea-x/");
  await refuse(["t-6"], "not-found", "no item in the roadmap of idea-x");
  assert.equal(aheadOfMain(dir), 0);
  assert.deepEqual(treeGone(dir), clean);
});

test("a task archived from abandoned is taken, one archived from active is refused", async (t) => {
  const dir = dropTree(t, "commit");
  const state = path.join(dir, ".ai/workspace/tasks/t-1/state");
  fs.writeFileSync(state, `${fs.readFileSync(state, "utf8").replace(/^status: abandoned/m, "status: archived")}archived_from: active\n`);
  let r = await drop(dir, "t-1");
  assert.ok(r.out.includes('"code":"wrong-status"'), r.out);
  fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace("archived_from: active", "archived_from: abandoned"));
  r = await drop(dir, "t-1");
  assert.equal(r.code, 0, r.out + r.err);
});

test("at agent.git none a drop is refused and writes nothing", async (t) => {
  const dir = dropTree(t, "none");
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"git-not-allowed"'), r.out);
  assert.equal(aheadOfMain(dir), 0);
  assert.ok(roadmapHere(dir).includes("- [ ] `t-1` — the thing"));
  assert.deepEqual(treeGone(dir), clean);
});

// It does not matter which branch this checkout is on, nor whether it is the task's own: the text form refuses there and this
// one does not look.
test("the JSON form ignores the checkout the text form refuses in", async (t) => {
  const dir = dropTree(t, "commit");
  const state = path.join(dir, ".ai/workspace/tasks/t-1/state");
  fs.writeFileSync(state, `${fs.readFileSync(state, "utf8").replace(/^base_commit:.*\n/m, "")}branch: task/t-1\nbase_commit: ${git(dir, "rev-parse", "HEAD").trim()}\n`);
  git(dir, "switch", "-q", "-c", "task/t-1");
  const text = await jig(dir, ["spec", "drop", "t-1"]);
  assert.equal(text.code, 3, text.out + text.err);
  assert.ok((text.out + text.err).includes("is checked out here on its own branch"), text.out + text.err);
  const before = snapshot(dir);
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "task/t-1");
});

test("a revision without --json still answers in text", async (t) => {
  const dir = dropTree(t, "commit");
  const rev = await revisionOf(dir);
  const r = await jig(dir, ["spec", "drop", "t-1", "--revision", String(rev)]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes("spec drop: t-1 closed in .ai/specs/idea-x/roadmap.md"), r.out);
  assert.ok(r.out.includes("branch: spec/idea-x (into main)"), r.out);
  assert.ok(writtenRoadmap(dir).includes("- [x] `t-1` — the thing — dropped (2026-11-01): superseded"), writtenRoadmap(dir));
});

test("a CRLF roadmap stays CRLF and every open item of the task is closed", async (t) => {
  const dir = dropTree(t, "commit");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "# R\r\n\r\n## Phase 1 — One\r\n\r\n- [ ] `t-1` — first\r\n- [ ] `t-1` — second\r\n  continued\r\n");
  commitAll(dir, "crlf");
  git(dir, "push", "-q", "origin", "main");
  const r = await drop(dir, "t-1");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('"text":"`t-1` — first — dropped (2026-11-01): superseded","checked":true'), r.out);
  const text = writtenRoadmap(dir);
  const lines = text.split("\n").length - 1;
  assert.equal(lines, 7);
  assert.equal((text.match(/\r/g) ?? []).length, lines);
  assert.equal(text.replace(/\r/g, "").split("\n").filter((l) => l.startsWith("- [ ]")).length, 0);
});

test("on an open epic the edit goes to the epic through a pull request and never a push", async (t) => {
  const dir = dropTree(t, "pr");
  declareEpic(dir);
  const { f, gh } = githubForge(dir);
  const epic = git(dir, "rev-parse", "epic/idea-x").trim();
  const r = await jig(dir, ["spec", "drop", "t-1", "--json"], { forge: f });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('"branch":"spec/idea-x","base":"epic/idea-x"'), r.out);
  assert.equal(git(dir, "rev-parse", "epic/idea-x").trim(), epic);
  assert.equal(git(dir, "--git-dir=origin.git", "rev-parse", "epic/idea-x").trim(), epic);
  assert.ok(gh.creates.flat().join("\n").includes("--base\nepic/idea-x\n--head\nspec/idea-x"), gh.creates.flat().join(" "));
});
