// The live status page the task writers redraw, the unattended run (`autopilot.unattended`, `autopilot_mode`, `approve` and
// `decide`, the report's blocks), the report's block of changed linked sources, and the agent's own approval at the gate. Moved
// from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci (an unattended run answers nothing and decides for itself,
// and says so in its report) and on the linked-sources-in-pr-body design (a linked source the task edited waits for a
// human's review). Outside the tests of this file: the redraw's building blocks are in status.test.ts, the gate's --json
// refusals in task-gate.test.ts, the run's verbs in task-autopilot.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { git, jigTask, localConfig, ok, readFile, started, state, stateValue, taskProject, writeFile } from "./task-helpers.ts";
import { commitAll, linkScene, nestedProject, startFiled } from "./task-worktree-helpers.ts";

const T = "\t";
const PAGE = ".ai/runtime/status.html";
const journal = (dir: string, id = "T-1"): string => readFile(dir, `.ai/workspace/tasks/${id}/autopilot`);
const ap = (dir: string, ...args: string[]): ReturnType<typeof jigTask> => jigTask(dir, ["autopilot", ...args]);
const unattended = (dir: string): void => localConfig(dir, "autopilot.unattended: true");
const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** A clean project whose launcher exists: the page is redrawn only where `.ai/scripts/jig` is (`jig_status_page_touch`). */
function pageProject(t: TestContext): string {
  const dir = taskProject(t);
  writeFile(dir, ".ai/scripts/jig", "#!/bin/sh\n");
  commitAll(dir, "launcher");
  return dir;
}

/** A started T-1 and the page drawn once (`jig status --html`), which is what asks for the page to be kept. */
async function paged(t: TestContext): Promise<string> {
  const dir = pageProject(t);
  await started(dir, "T-1");
  await ok(dir, ["status", "--html"]);
  return dir;
}

// --- the live status page ------------------------------------------------------------------------------------------------

test("no page is made by task new, task set or autopilot start where none was asked for", async (t) => {
  const dir = pageProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  assert.equal(exists(dir, PAGE), false);
  await ok(dir, ["task", "set", "T-1", "status", "active"]);
  assert.equal(exists(dir, PAGE), false);
  await ok(dir, ["task", "start", "T-1"]);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  assert.equal(exists(dir, PAGE), false);
});

test("a page that exists follows the task writers: a new task, a status, a finding, a stop and the repair limit", async (t) => {
  const dir = pageProject(t);
  await ok(dir, ["status", "--html"]);
  await ok(dir, ["task", "new", "T-9"]);
  assert.ok(readFile(dir, PAGE).includes("<code>T-9</code>"));
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  await ok(dir, ["status", "--html"]);
  const statusOf = (): string | undefined => /task T-1 class=\S* status=(\w+)/.exec(readFile(dir, PAGE))?.[1];
  assert.equal(statusOf(), "active");
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  assert.equal(statusOf(), "ready");

  const added = await ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "src/x.sh:10", "--summary", "bad thing"]);
  assert.ok(readFile(dir, PAGE).includes(`${added.trim()} P1 open src/x.sh:10`), readFile(dir, PAGE));

  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "needs a human decision"]);
  const stopped = readFile(dir, PAGE);
  assert.ok(stopped.includes("Autopilot stopped and is waiting for you"));
  assert.ok(stopped.includes("needs a human decision"));
});

test("the third repair stops the run and the page says so", async (t) => {
  const dir = await paged(t);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  assert.ok(!readFile(dir, PAGE).includes("Autopilot stopped and is waiting for you"));
  const r = await ap(dir, "T-1", "repair", "--reason", "r3");
  assert.equal(r.code, 3);
  assert.ok(readFile(dir, PAGE).includes("Autopilot stopped and is waiting for you"));
});

const readonlySkip = { skip: process.platform === "win32" ? "a read-only directory still takes files on Windows" : false };

test("a redraw that fails changes neither the command's output, its exit code nor the page", readonlySkip, async (t) => {
  const dir = pageProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["status", "--html"]);
  const before = readFile(dir, PAGE);
  const runtime = path.join(dir, ".ai", "runtime");
  // The redraw is made in this directory: a directory that takes no new file fails it, as the broken launcher did in bash.
  fs.chmodSync(runtime, 0o555);
  try {
    fs.writeFileSync(path.join(runtime, "probe"), "");
    fs.rmSync(path.join(runtime, "probe"));
    return t.skip("mode 555 does not stop writing here (root)");
  } catch {
    // Not writable: the scenario holds.
  }
  let r;
  try {
    r = await jigTask(dir, ["set", "T-1", "class", "T2"]);
  } finally {
    fs.chmodSync(runtime, 0o755);
  }
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "");
  assert.equal(r.err, "");
  assert.equal(readFile(dir, PAGE), before);
  assert.equal(stateValue(dir, "T-1", "class"), "T2");
});

test("a command run from a task's worktree redraws the main checkout's page, and makes none in the worktree", linkScene, async (t) => {
  const dir = nestedProject(t);
  writeFile(dir, ".ai/scripts/jig", "#!/bin/sh\n");
  commitAll(dir, "launcher");
  await ok(dir, ["task", "new", "T-1", "--class", "T1"]);
  const { r, wt } = await startFiled(dir, "T-1");
  assert.equal(r.code, 0, r.err);
  await ok(dir, ["status", "--html"]);
  assert.equal(exists(wt, PAGE), false);
  assert.ok(readFile(dir, PAGE).includes("class=T1"));

  await ok(wt, ["task", "set", "T-1", "class", "T2"]);
  assert.equal(exists(wt, PAGE), false);
  const page = readFile(dir, PAGE);
  assert.ok(page.includes("class=T2"), page);
});

// --- the run's mode ------------------------------------------------------------------------------------------------------

test("start records the mode: attended by default, unattended from the clone's own settings, and the project's key is ignored", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  let r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "autopilot: on\ndepth: full (route.depth)\nautopilot git: none (agent.git)\n");
  assert.equal(stateValue(dir, "T-1", "autopilot_mode"), "attended");
  await ok(dir, ["task", "autopilot", "T-1", "end"]);

  // The tracked config is the team's: the key is read from `.ai/config.local.yaml` only.
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "autopilot.unattended: true\n");
  r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot_mode"), "attended");
  await ok(dir, ["task", "autopilot", "T-1", "end"]);

  unattended(dir);
  r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "autopilot: on (unattended)\ndepth: full (route.depth)\nautopilot git: none (agent.git)\n");
  assert.equal(stateValue(dir, "T-1", "autopilot_mode"), "unattended");
  assert.ok(journal(dir).includes(`${T}start${T}unattended`), journal(dir));
});

test("the mode holds for the run when the key changes mid-run; an unattended run's third repair still stops it with exit 3", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "");
  const r = await ap(dir, "T-1", "decide", "--reason", "kept the old API");
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot_mode"), "unattended");

  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  const stop = await ap(dir, "T-1", "repair", "--reason", "r3");
  assert.equal(stop.code, 3);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
});

test("approve and decide are refused in an attended run, without a run, and without a one-line reason", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  let r = await ap(dir, "T-1", "approve", "--reason", "design");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("run is attended; stop and ask the human instead"), r.err);
  r = await ap(dir, "T-1", "decide", "--reason", "choice");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("run is attended"), r.err);
  assert.ok(!journal(dir).includes(`${T}decide${T}`), "a refused decide was journaled");
  assert.ok(!journal(dir).includes(`${T}approve${T}`), "a refused approve was journaled");

  // An unattended clone, a task whose run has not started: nothing to decide in.
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  unattended(dir);
  r = await ap(dir, "T-1", "decide", "--reason", "x");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("no active autopilot run"), r.err);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  r = await ap(dir, "T-1", "approve");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task autopilot approve: --reason is required"), r.err);
  r = await ap(dir, "T-1", "decide", "--reason", "a\tb");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("--reason must be a single line with no tab"), r.err);
});

test("the report lists what an unattended run decided and approved itself, and has no such blocks for an attended run", async (t) => {
  const attended = taskProject(t);
  await started(attended, "T-1");
  await ok(attended, ["task", "autopilot", "T-1", "start"]);
  const quiet = await ap(attended, "T-1", "report");
  assert.equal(quiet.code, 0);
  for (const word of ["Decided without you", "Approved by the agent", "unattended"]) assert.ok(!quiet.out.includes(word), quiet.out);

  const dir = taskProject(t);
  await started(dir, "T-1");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  let r = await ap(dir, "T-1", "approve", "--reason", "design.md approved at the gate");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "approve: design.md approved at the gate\n");
  await ok(dir, ["task", "autopilot", "T-1", "decide", "--reason", "kept the old flag name: renaming it breaks callers"]);
  await ok(dir, ["task", "autopilot", "T-1", "decide", "--reason", "did not delete the old directory"]);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);

  r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("Decided without you:\n- kept the old flag name: renaming it breaks callers\n- did not delete the old directory"), r.out);
  assert.ok(r.out.includes("Approved by the agent, not a human:\n- design.md approved at the gate"), r.out);
  assert.ok(r.out.includes("autopilot: done, repairs: 0/2, unattended"), r.out);
});

// --- the report's changed linked sources ---------------------------------------------------------------------------------

/** A clean project with `src` committed and linked as a knowledge source (`_task_linked_source`), T-1 not yet started. */
async function linked(t: TestContext, src: string, type = "convention", slug = "style", nested = false): Promise<string> {
  const dir = nested ? nestedProject(t) : taskProject(t);
  writeFile(dir, src, "line one\n");
  commitAll(dir, `add ${src}`);
  await ok(dir, ["knowledge", "new", type, slug, "--source", src, "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "accept", `${type}-${slug}`]);
  commitAll(dir, `link ${src}`);
  return dir;
}

const BLOCK = "Changed linked sources — need your review (jig-accept):";

test("the report lists a changed linked source with its size, marks a decision record, and leaves out what a human reviewed", async (t) => {
  const dir = await linked(t, "docs/style.md");
  writeFile(dir, "docs/adr/0009-thing.md", "line one\n");
  commitAll(dir, "add adr");
  await ok(dir, ["knowledge", "new", "adr", "thing", "--source", "docs/adr/0009-thing.md", "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "accept", "adr-thing"]);
  commitAll(dir, "link adr");
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);

  // An edit of a file nobody linked is not a linked source's.
  writeFile(dir, "other.md", "unrelated\n");
  let r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("Changed linked sources"), r.out);

  fs.appendFileSync(path.join(dir, "docs/style.md"), "line two\nline three\n");
  r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  // One line per stub, with the size of the edit and the command to read it; the block sits before the summary lines.
  assert.ok(
    r.out.includes(`\n${BLOCK}\n- convention-style: docs/style.md (modified, +2 -0) — jig knowledge sources --diff convention-style\ndepth: `),
    r.out,
  );

  fs.appendFileSync(path.join(dir, "docs/adr/0009-thing.md"), "amended\n");
  r = await ap(dir, "T-1", "report");
  assert.ok(r.out.includes("- adr-thing: docs/adr/0009-thing.md (modified, +1 -0, a decision record) — jig knowledge sources --diff adr-thing"), r.out);

  // A source a person reviewed is theirs: it leaves the block, the other stays.
  await ok(dir, ["knowledge", "reviewed", "convention-style"]);
  r = await ap(dir, "T-1", "report");
  assert.ok(!r.out.includes("convention-style:"), r.out);
  assert.ok(r.out.includes("- adr-thing:"), r.out);
  await ok(dir, ["knowledge", "reviewed", "adr-thing"]);
  r = await ap(dir, "T-1", "report");
  assert.ok(!r.out.includes("Changed linked sources"), r.out);
});

test("the report lists a deleted linked source without a size, and says when the task's branch is not checked out to look at", async (t) => {
  const dir = await linked(t, "docs/style.md");
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  git(dir, "rm", "-q", "docs/style.md");
  let r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("- convention-style: docs/style.md (deleted) — jig knowledge sources --diff convention-style"), r.out);

  git(dir, "reset", "-q", "--hard");
  git(dir, "checkout", "-q", "main");
  r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("Changed linked sources: not checked, task/T-1 is not checked out in this clone"), r.out);
});

test("the report reads the linked sources in the task's worktree", linkScene, async (t) => {
  const dir = await linked(t, "docs/style.md", "convention", "style", true);
  await ok(dir, ["task", "new", "T-1"]);
  const { r: started1, wt } = await startFiled(dir, "T-1");
  assert.equal(started1.code, 0, started1.err);
  await ok(wt, ["task", "autopilot", "T-1", "start"]);
  fs.appendFileSync(path.join(wt, "docs/style.md"), "line two\n");

  const r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("- convention-style: docs/style.md (modified, +1 -0) — jig knowledge sources --diff convention-style"), r.out);
});

// --- the agent's own approval, and the keys only the commands write ---------------------------------------------------------

/** A started T3 task T-1 with a design to approve. */
async function t3(t: TestContext): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T3", "--goal", "The goal."]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "# design\n");
  return dir;
}

test("the gate is a human's by default, the agent's only inside an unattended run, and a refusal records nothing", async (t) => {
  const dir = await t3(t);
  let r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("the gate is the human's"), r.err);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 1);
  assert.ok(!/^gate:/m.test(state(dir, "T-1")), "a refused self-approval recorded the gate");
  r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "robot"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("task gate: invalid --by: robot (expected human|agent)"), r.err);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);

  r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "gate_by"), "human");
});

test("inside an unattended run the agent's approval is recorded as the agent's", async (t) => {
  const dir = await t3(t);
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const r = await jigTask(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "gate: approved by the agent\n");
  assert.equal(stateValue(dir, "T-1", "gate"), "approved");
  assert.equal(stateValue(dir, "T-1", "gate_by"), "agent");
});

test("task set refuses the keys the run, the gate and the triage write", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T3"]);
  const before = state(dir, "T-1");
  for (const key of ["autopilot_mode", "gate_by", "triage_task", "triage_of"]) {
    const r = await jigTask(dir, ["set", "T-1", key, "x"]);
    assert.equal(r.code, 1, key);
    assert.ok(r.err.includes(`task set: key is not writable: ${key}`), r.err);
  }
  assert.equal(state(dir, "T-1"), before);
});
