// `jig context resolve` and its `staging:` lines (convention-test-layers, layer 2): when it says nothing and asks git nothing,
// when it says it cannot tell, and what it costs. The naming itself is staging-files*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import { stagingFileLines } from "../src/core/staging/files.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { configSet, has, Hist, lacks, promoteScene, rev } from "./promote-kit.ts";

const scene = promoteScene("context-staging-files", () => new Hist().commit("staging", "Label", { "label.txt": "s\n" }));

const stateOf = (dir: string, extra = ""): void => writeFile(dir, ".ai/workspace/tasks/T-9/state", `task_id: T-9\nstatus: active\nbranch: task/T-9\n${extra}`);

async function resolve(dir: string, o: { stage?: string; task?: string; files?: string } = {}): Promise<string> {
  let out = "";
  const task = o.task ?? "T-9";
  const s = { task, taskNamed: false, noTask: task === "", stage: o.stage ?? "analyze", files: o.files ?? "label.txt", domains: "", topics: "", ids: "", catalog: false, all: false };
  await resolveContext(coreCtx(dir), s, { out: (x) => (out += x), err: (x) => (out += x) });
  return out;
}

test("the lines stand after the findings and before the workspace rows", async (t) => {
  const dir = await scene(t);
  stateOf(dir, "base_branch: main\n");
  writeFile(dir, ".ai/workspace/tasks/T-9/task.md", "# T-9\n");
  const out = await resolve(dir);
  has(out, "staging:   label.txt  changed on staging, not in main");
  assert.ok(out.indexOf("staging:   compared") < out.indexOf("workspace:"), out);
});

test("where the question does not stand nothing is said, and git is asked nothing about staging", async (t) => {
  const dir = await scene(t);
  const silent = async (what: string, state: string, o: { stage?: string; task?: string; files?: string } = {}): Promise<void> => {
    stateOf(dir, state);
    lacks(await resolve(dir, o), "staging:");
    const ctx = coreCtx(dir);
    assert.equal(await stagingFileLines(ctx, o.task ?? "T-9", (o.files ?? "label.txt").split("\n"), o.stage ?? "analyze"), "", what);
    assert.deepEqual(ctx.gitCalls, [], what);
  };
  await silent("a shipped head", "shipped_head: abc\n");
  await silent("a pull request", "pr_url: https://github.com/example/example/pull/7\n");
  await silent("a task of an epic", "base_branch: epic/spec\n");
  await silent("an adopted branch", "branch_adopted: 2026-01-01T00:00:00Z\n");
  for (const stage of ["review", "architecture-review", "verify", "consolidate"]) await silent(stage, "", { stage });
  await silent("no task", "", { task: "" });
  await silent("no files", "", { files: "" });
  configSet(dir, "git.flow", "direct");
  await silent("the direct flow", "");
});

test("what cannot be compared is said: no origin/staging, a shallow clone", async (t) => {
  const dir = await scene(t);
  stateOf(dir);
  writeFile(dir, ".git/shallow", `${rev(dir, "main~1")}\n`);
  has(await resolve(dir), "staging:   cannot tell whether staging changed these files: this clone is shallow (git fetch --unshallow)");
  writeFile(dir, ".git/shallow", "");
  git(dir, "update-ref", "-d", "refs/remotes/origin/staging");
  has(await resolve(dir), "origin/staging is not here (git fetch origin +refs/heads/staging:refs/remotes/origin/staging)");
});

test("with no divergence it costs at most 5 git processes, and nothing is ever fetched", async (t) => {
  const dir = await scene(t);
  stateOf(dir);
  const quiet = coreCtx(dir);
  assert.equal(await stagingFileLines(quiet, "T-9", ["untouched.txt"], "analyze"), "");
  assert.ok(quiet.gitCalls.length <= 5, quiet.gitCalls.join("\n"));
  const named = coreCtx(dir);
  has(await stagingFileLines(named, "T-9", ["label.txt"], "analyze"), "label.txt");
  for (const call of [...quiet.gitCalls, ...named.gitCalls]) assert.ok(!/ fetch | ls-remote /.test(` ${call} `), call);
});
