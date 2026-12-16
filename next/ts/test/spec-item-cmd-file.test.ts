// `jig spec item file --task|--new` (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): an item gets the task in
// front, written in Jig's own tree on `spec/<id>`, and the task is linked (or filed with `--new`) once the commit that names
// it stands; every refusal comes before anything is filed, and a link or a filing that fails afterwards is an answer.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, exists, noSymlinks, readOnlyDirs, taskMd } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { aheadOfMain, handleOf, ownTree, revisionOf, workspaceOf, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig, stateValue, writeFile } from "./task-helpers.ts";

const file = (dir: string, item: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "item", "file", "idea-x", item, ...args, "--json"]);

test("an item is filed under a task that exists, and the task is linked to the spec", async (t) => {
  const dir = ownTree(t, "commit");
  workspaceOf(dir, "t-1", "active");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const gamma = await handleOf(dir, "fog: gamma area — why");
  let r = await file(dir, alpha, "--task", "t-1");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes(`"id":"${alpha}"`), r.out);
  assert.ok(r.out.includes('"task":"t-1"'), r.out);
  assert.ok(writtenRoadmap(dir).includes("- [ ] `t-1` — Alpha item\n  continued here"), writtenRoadmap(dir));
  assert.ok(taskMd(dir, "t-1").includes("Spec: .ai/specs/idea-x/ — Phase 1"), taskMd(dir, "t-1"));
  // What `jig spec link` would run next says it is done, and what the roadmap on main says did not stop it.
  r = await jig(dir, ["spec", "link", "idea-x", "t-1"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok((r.out + r.err).includes("already linked"), r.out + r.err);

  // A fog item stops being fog.
  workspaceOf(dir, "t-2", "active");
  r = await file(dir, gamma, "--task", "t-2");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"fog":false'), r.out);
  assert.ok(writtenRoadmap(dir).includes("- [ ] `t-2` — gamma area — why"), writtenRoadmap(dir));
});

test("every refusal of file --task says its code and writes nothing", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const beta = await handleOf(dir, "Beta item");
  const refuse = async (item: string, args: readonly string[], want: string, also?: string): Promise<void> => {
    const r = await file(dir, item, ...args);
    assert.ok(r.out.includes(`"code":"${want}"`), `${args.join(" ")}: ${r.out}`);
    if (also !== undefined) assert.ok(r.out.includes(also), r.out);
  };
  await refuse(alpha, [], "usage");
  await refuse(alpha, ["--task", "../x"], "usage");
  await refuse(alpha, ["--task", "nope"], "not-found");
  workspaceOf(dir, "started", "active", {}, "task/started");
  await refuse(alpha, ["--task", "started"], "not-linkable", "is started on task/started");
  workspaceOf(dir, "done-t", "consolidated");
  await refuse(alpha, ["--task", "done-t"], "not-linkable");
  workspaceOf(dir, "t-1", "active");
  writeFile(dir, ".ai/workspace/tasks/t-1/task.md", "# t-1\n\nSpec: .ai/specs/other/ — Phase 1\n");
  await refuse(alpha, ["--task", "t-1"], "not-linkable", "is linked to spec other");
  workspaceOf(dir, "t-2", "active");
  await refuse(beta, ["--task", "t-2"], "not-linkable", "is checked");
  await refuse(alpha, ["--task", "t-2", "--bogus"], "usage");
  assert.equal(aheadOfMain(dir), 0);
});

test("a link that fails is an answer, and the commit stands", { ...readOnlyDirs }, async (t) => {
  const dir = ownTree(t, "commit");
  workspaceOf(dir, "t-1", "active");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const tdir = path.join(dir, ".ai/workspace/tasks/t-1");
  fs.chmodSync(tdir, 0o555);
  let r;
  try {
    r = await file(dir, alpha, "--task", "t-1");
  } finally {
    fs.chmodSync(tdir, 0o755);
  }
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"committed":true'), r.out);
  assert.ok(r.out.includes("jig spec link idea-x t-1"), r.out);
  assert.ok(exists(dir, ".ai/runtime/writes/spec-idea-x"));
});

test("an item that names a task is refused another, and --new files nothing for it", async (t) => {
  const dir = ownTree(t, "commit");
  workspaceOf(dir, "t-1", "active");
  workspaceOf(dir, "t-2", "active");
  const alpha = await handleOf(dir, "Alpha item continued here");
  let r = await file(dir, alpha, "--task", "t-1");
  assert.equal(r.code, 0, r.err + r.out);
  r = await file(dir, alpha, "--task", "t-2");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"already-filed"'), r.out);
  assert.ok(r.out.includes("already names task t-1"), r.out);

  // --new: the item is checked first, so naming a task and taking its id at once reads as the item's case.
  const next = ownTree(t, "commit");
  const a = await handleOf(next, "Alpha item continued here");
  r = await file(next, a, "--new", "t-1");
  assert.equal(r.code, 0, r.err + r.out);
  r = await file(next, a, "--new", "t-2");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"already-filed"'), r.out);
  r = await file(next, a, "--new", "t-1");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"already-filed"'), r.out);
  assert.equal(exists(next, ".ai/workspace/tasks/t-2"), false);
});

test("--new files the task with the revision of the read, and links it", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const rev = await revisionOf(dir);
  let r = await file(dir, alpha, "--new", "t-new", "--goal", "Make the thing", "--revision", String(rev));
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"task":"t-new"'), r.out);
  assert.ok(r.out.includes('"committed":true'), r.out);
  assert.ok(writtenRoadmap(dir).includes("- [ ] `t-new` — Alpha item"), writtenRoadmap(dir));
  assert.ok(exists(dir, ".ai/workspace/tasks/t-new/state"));
  assert.ok(taskMd(dir, "t-new").includes("Make the thing"), taskMd(dir, "t-new"));
  assert.ok(taskMd(dir, "t-new").includes("Spec: .ai/specs/idea-x/ — Phase 1"), taskMd(dir, "t-new"));
  r = await jig(dir, ["spec", "link", "idea-x", "t-new"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok((r.out + r.err).includes("already linked"), r.out + r.err);
  // With no goal the task has the template's.
  const gamma = await handleOf(dir, "fog: gamma area — why");
  r = await file(dir, gamma, "--new", "t-bare");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"fog":false'), r.out);
  assert.ok(exists(dir, ".ai/workspace/tasks/t-bare/task.md"));
});

test("--new with a stale revision files nothing", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const rev = await revisionOf(dir);
  const r = await file(dir, alpha, "--new", "t-new", "--revision", String(rev + 1));
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"stale-revision"'), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/t-new"), false);
  assert.equal(aheadOfMain(dir), 0);
});

test("every refusal of --new comes before anything is filed", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const beta = await handleOf(dir, "Beta item");
  const refuse = async (argv: readonly string[], want: string, also?: string, status = 1): Promise<void> => {
    const r = await jig(dir, ["spec", "item", ...argv, "--json"]);
    assert.ok(r.out.includes(`"code":"${want}"`), `${argv.join(" ")}: ${r.out}`);
    assert.equal(r.code, status, r.out);
    if (also !== undefined) assert.ok(r.out.includes(also), r.out);
  };
  await refuse(["file", "idea-x", alpha, "--new", "t-new", "--task", "t-old"], "usage");
  await refuse(["file", "idea-x", alpha, "--goal", "x", "--task", "t-old"], "usage");
  await refuse(["file", "idea-x", alpha, "--new", "../x"], "usage");
  await refuse(["file", "idea-x", alpha, "--new", "t-new", "--goal", ""], "usage");
  await refuse(["file", "idea-x", alpha, "--task", ""], "usage");
  await refuse(["file", "idea-x", alpha, "--task", "", "--new", "t-new"], "usage");
  await refuse(["file", "idea-x", alpha, "--new", "t-new", "--goal", "# heading"], "usage");
  await refuse(["file", "idea-x", alpha, "--new", "t-new", "--bogus"], "usage");
  await refuse(["add", "idea-x", "--phase", "1", "--text", "x", "--new", "t-new"], "usage");
  await refuse(["file", "idea-x", "i-000000000000", "--new", "t-new"], "not-found");
  await refuse(["file", "idea-x", beta, "--new", "t-new"], "not-linkable", "is checked");
  await refuse(["file", "nope", alpha, "--new", "t-new"], "not-found");
  workspaceOf(dir, "t-taken", "active");
  await refuse(["file", "idea-x", alpha, "--new", "t-taken"], "already-exists", "task already exists: t-taken");
  assert.equal(exists(dir, ".ai/workspace/tasks/t-new"), false);
  assert.equal(aheadOfMain(dir), 0);
  assert.ok(writtenRoadmapOnMain(dir).includes("- [ ] Alpha item"));
});

/** The roadmap on main (`_si_roadmap` with no write branch yet reads main's). */
function writtenRoadmapOnMain(dir: string): string {
  return writtenRoadmap(dir, "main");
}

test("--new at agent.git none refuses and files nothing", async (t) => {
  const dir = ownTree(t, "none");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const r = await file(dir, alpha, "--new", "t-new");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"git-not-allowed"'), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/t-new"), false);
});

test("--new with the write branch checked out files nothing", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  git(dir, "checkout", "-q", "-b", "spec/idea-x");
  const r = await file(dir, alpha, "--new", "t-new");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"branch-checked-out"'), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/t-new"), false);
});

test("--new for a task that cannot be filed is an answer, and the commit stands", { ...readOnlyDirs }, async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const tasks = path.join(dir, ".ai/workspace/tasks");
  fs.mkdirSync(tasks, { recursive: true });
  fs.chmodSync(tasks, 0o555);
  let r;
  try {
    r = await file(dir, alpha, "--new", "t-new");
  } finally {
    fs.chmodSync(tasks, 0o755);
  }
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"committed":true'), r.out);
  assert.ok(r.out.includes("could not file the task t-new"), r.out);
  assert.ok(r.out.includes("jig spec link idea-x t-new"), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/t-new"), false);
});

test("--new in a checkout that borrows its task workspaces files nothing", { ...noSymlinks }, async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  fs.mkdirSync(path.join(dir, "elsewhere-tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".ai/workspace"), { recursive: true });
  fs.rmSync(path.join(dir, ".ai/workspace/tasks"), { recursive: true, force: true });
  fs.symlinkSync(path.join(dir, "elsewhere-tasks"), path.join(dir, ".ai/workspace/tasks"), "dir");
  const r = await file(dir, alpha, "--new", "t-new");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-linkable"'), r.out);
  assert.ok(r.out.includes("borrows its task workspaces"), r.out);
  assert.equal(exists(dir, "elsewhere-tasks/t-new"), false);
  assert.equal(aheadOfMain(dir), 0);
});

test("--new in a worktree that is not the clone files nothing", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const wt = tmpDir(t, "jig-ts-wt-");
  git(dir, "worktree", "add", "-q", "-b", "side", wt);
  const r = await file(wt, alpha, "--new", "t-new");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-linkable"'), r.out);
  assert.ok(r.out.includes("keeps no task workspaces of the clone"), r.out);
  assert.equal(exists(wt, ".ai/workspace/tasks/t-new"), false);
});

/** `ownTree` whose spec idea-x declares `Issue: PROJ-12` (and whose project reads issues by a pattern, unless `pattern` is false). */
function sharedTree(t: Parameters<typeof ownTree>[0], pattern = true): string {
  const dir = ownTree(t, "commit");
  const rm = path.join(dir, ".ai/specs/idea-x/roadmap.md");
  fs.writeFileSync(rm, fs.readFileSync(rm, "utf8").replace("# Roadmap: Idea X\n", "# Roadmap: Idea X\n\nIssue: PROJ-12\n"));
  if (pattern) fs.appendFileSync(path.join(dir, ".ai/config.yaml"), "task.issue_pattern: '[A-Z]+-[0-9]+'\n");
  commitAll(dir, "an issue the items share");
  git(dir, "push", "-q", "origin", "main");
  return dir;
}

test("--new on a spec that declares Issue: files an id that carries it, and refuses one without it, naming the id", async (t) => {
  const dir = sharedTree(t);
  const alpha = await handleOf(dir, "Alpha item continued here");
  let r = await file(dir, alpha, "--new", "sandbox-switch");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-linkable"'), r.out);
  assert.ok(r.out.includes("sandbox-switch carries none; file it as PROJ-12-sandbox-switch"), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/sandbox-switch"), false);
  assert.equal(exists(dir, ".ai/workspace/tasks/PROJ-12-sandbox-switch"), false);
  assert.equal(aheadOfMain(dir), 0);

  r = await file(dir, alpha, "--new", "PROJ-12-sandbox-switch");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"task":"PROJ-12-sandbox-switch"'), r.out);
  assert.ok(writtenRoadmap(dir).includes("- [ ] `PROJ-12-sandbox-switch` — Alpha item"), writtenRoadmap(dir));
  assert.equal(stateValue(dir, "PROJ-12-sandbox-switch", "issue"), "PROJ-12");
  assert.ok(taskMd(dir, "PROJ-12-sandbox-switch").includes("Spec: .ai/specs/idea-x/ — Phase 1"), taskMd(dir, "PROJ-12-sandbox-switch"));
  const log = git(dir, "log", "-1", "--format=%s", "spec/idea-x").trim();
  assert.equal(log, "File PROJ-12-sandbox-switch from the roadmap of idea-x");
});

test("--new on a spec that declares Issue: refuses another issue, an unreadable pattern and a bad line, and writes nothing", async (t) => {
  const dir = sharedTree(t);
  const alpha = await handleOf(dir, "Alpha item continued here");
  let r = await file(dir, alpha, "--new", "PROJ-99-other");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-linkable"'), r.out);
  assert.ok(r.out.includes("the items of idea-x share PROJ-12, and PROJ-99-other carries PROJ-99"), r.out);
  assert.equal(exists(dir, ".ai/workspace/tasks/PROJ-99-other"), false);
  assert.equal(aheadOfMain(dir), 0);

  // Without task.issue_pattern the line is no whole issue.
  const bare = sharedTree(t, false);
  r = await file(bare, await handleOf(bare, "Alpha item continued here"), "--new", "sandbox-switch");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"usage"'), r.out);
  assert.ok(r.out.includes("Issue: PROJ-12, which is not a whole issue by task.issue_pattern"), r.out);
  assert.equal(exists(bare, ".ai/workspace/tasks/sandbox-switch"), false);
  assert.equal(exists(bare, ".ai/workspace/tasks/PROJ-12-sandbox-switch"), false);
  assert.equal(aheadOfMain(bare), 0);
});

test("--task on a spec that declares Issue: links a task that carries it and refuses one that does not, naming the id", async (t) => {
  const dir = sharedTree(t);
  const alpha = await handleOf(dir, "Alpha item continued here");
  const gamma = await handleOf(dir, "fog: gamma area — why");
  workspaceOf(dir, "sandbox-switch", "active");
  workspaceOf(dir, "PROJ-99-x", "active");
  workspaceOf(dir, "PROJ-12-y", "active");
  let r = await file(dir, alpha, "--task", "sandbox-switch");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"code":"not-linkable"'), r.out);
  assert.ok(r.out.includes("sandbox-switch carries none; file it as PROJ-12-sandbox-switch"), r.out);
  r = await file(dir, alpha, "--task", "PROJ-99-x");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("PROJ-99-x carries PROJ-99"), r.out);
  assert.equal(aheadOfMain(dir), 0);
  assert.ok(!taskMd(dir, "sandbox-switch").includes("Spec:"));
  r = await file(dir, gamma, "--task", "PROJ-12-y");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(writtenRoadmap(dir).includes("- [ ] `PROJ-12-y` — gamma area — why"), writtenRoadmap(dir));
});
