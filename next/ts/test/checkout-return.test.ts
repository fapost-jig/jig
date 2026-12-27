// A paused task leaves the checkout free, and `jig checkout task <id>` brings it back (fapost-jig/jig#1055,
// adr-20261227-a-pause-frees-the-checkout), through the core (convention-test-layers, layer 2): what `task start` refuses after a
// pause, what a pause says of the checkout it leaves, what a resume says of a checkout on another branch, and every refusal of
// the return. The rule `jig status` prints is checkout-held.test.ts, the same rule asked by `jig upgrade` upgrade-checkout.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkoutTask } from "../src/core/checkout/task.ts";
import { physicalDir } from "../src/core/os/files.ts";
import { taskPause, taskResume } from "../src/core/task/pause.ts";
import { taskStart } from "../src/core/task/start.ts";
import { commitAll, coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { has, head, lacks, refusal } from "./promote-kit.ts";

const quiet = (): void => undefined;
const state = (id: string): string => `.ai/workspace/tasks/${id}/state`;
const task = (id: string, branch = ""): string =>
  `task_id: ${id}\nclass: T1\nstatus: active\n${branch === "" ? "" : `branch: ${branch}\nbase_commit: 0000000000000000000000000000000000000000\n`}created_at: 2026-11-27\n`;

/** C-1 started on `C-1` and worked here a moment ago; C-2 filed; `main` one commit behind; a clean tree. */
const project = repoOnce("checkout-return", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.branch_template: {id}\n");
  writeFile(dir, "sample", "base\n");
  commitAll(dir, "base");
  git(dir, "switch", "-q", "-c", "C-1");
  writeFile(dir, "sample", "one\n");
  commitAll(dir, "work of C-1");
  writeFile(dir, state("C-1"), task("C-1", "C-1"));
  writeFile(dir, state("C-2"), task("C-2"));
  for (const id of ["C-1", "C-2"]) writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n\n## Goal\n\nDo it.\n`);
  writeFile(dir, ".ai/runtime/working/C-1", "command: task artifact append C-1 plan\n");
  return dir;
});

const pause = async (dir: string, ...args: string[]): Promise<string> => (await taskPause(coreCtx(dir), ["C-1", ...args], quiet)).out;
const start = (dir: string, id = "C-2"): Promise<string> => taskStart(coreCtx(dir), [id], quiet);
const back = (dir: string, id = "C-1"): Promise<string> => checkoutTask(async () => coreCtx(dir), [id], quiet);
/** A `jig verify` going on in this checkout: its lock, held by a process that is alive and not this one. */
const verifying = (dir: string): void => writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${dir}\npid: ${process.ppid}\nttl: 1800\n`);

test("a pause frees the checkout: another task's start is refused before it and goes through after it", async (t) => {
  const dir = project(t);
  has((await refusal(start(dir))).message, "this checkout is in use: task C-1");
  assert.equal(head(dir), "C-1");
  has(await pause(dir), "checkout: another task may start here; this checkout stays on C-1\n");
  assert.equal(await start(dir), "C-2\n");
  assert.equal(head(dir), "C-2");
});

test("a paused task's changes still stop a start, and the pause says so instead of calling the checkout free", async (t) => {
  const dir = project(t);
  writeFile(dir, "sample", "two\n");
  const said = await pause(dir);
  has(said, "checkout: not free for another task: 1 file(s) here have uncommitted changes");
  lacks(said, "another task may start here");
  has((await refusal(start(dir))).message, "uncommitted changes in the working tree");
  assert.equal(head(dir), "C-1");

  // Untracked files alone stop nobody: they would go along, and the pause counts them.
  const loose = project(t);
  writeFile(loose, "a.txt", "a\n");
  writeFile(loose, "b.txt", "b\n");
  const count = await pause(loose);
  has(count, "checkout: 2 untracked file(s) here would go along to the next task's branch");
  has(count, "--stash");
  lacks(count, "another task may start here");

  const stashed = project(t);
  writeFile(stashed, "sample", "two\n");
  has(await pause(stashed, "--stash"), "checkout: another task may start here");
});

test("a verify running here keeps the checkout from another task after a pause, unless a start moves no branch", async (t) => {
  const dir = project(t);
  verifying(dir);
  has(await pause(dir), "checkout: `jig verify` is running here; another task starts once it ends");
  has((await refusal(start(dir))).message, "`jig verify` is running in this checkout");
  assert.equal(head(dir), "C-1");
  has((await refusal(back(dir, "C-1").then(async () => { git(dir, "switch", "-q", "main"); return back(dir); }))).message, "`jig verify` is running in this checkout");
  assert.equal(head(dir), "main");

  const one = project(t);
  writeFile(one, ".ai/config.yaml", "forge: none\ngit.branch_per_task: false\n");
  commitAll(one, "one branch for all");
  verifying(one);
  lacks(await pause(one), "`jig verify` is running");
  assert.equal(await start(one), "C-1\n");
});

test("a pause warns of another live session on the task, also when this session worked it last", async (t) => {
  const dir = project(t);
  const taken = (session: string, more = ""): void => writeFile(dir, `.ai/runtime/taken/C-1/${session}`, `checkout: ${dir}\nsince: 2026-11-27T10:00:00Z\ncommand: verify\n${more}`);
  taken("mine");
  taken("over", "ended: 2026-11-27T11:00:00Z\n");
  const said = async (): Promise<string> => {
    let err = "";
    // An adapter names the session; the framework source it lives in is this repository.
    const ctx = coreCtx(dir, { env: { CLAUDE_CODE_SESSION_ID: "mine" } });
    await taskPause(ctx, ["C-1"], (s) => void (err += s));
    await taskResume(ctx, ["C-1"], quiet);
    return err;
  };
  assert.equal(await said(), "", "its own record and an ended one are nobody else");
  taken("theirs");
  const past = Date.now() / 1000 - 300;
  fs.utimesSync(path.join(dir, ".ai/runtime/taken/C-1/theirs"), past, past);
  has(await said(), "another session works on C-1 too (`jig verify`, 5m ago");
});

test("the return: switched, back where it was, and the stash applied on the task's own branch", async (t) => {
  const dir = project(t);
  writeFile(dir, "sample", "two\n");
  await pause(dir, "--stash");
  await start(dir);
  const text = await refusal(taskResume(coreCtx(dir), ["C-1"], quiet));
  assert.equal(text.code, "wrong-checkout");
  has(text.message, "switch to C-1 first: jig checkout task C-1");
  assert.equal(readFile(dir, "sample"), "base\n");
  const said = await back(dir);
  has(said, "checkout: switched from C-2 to C-1\n");
  has(said, "jig task resume C-1");
  assert.equal(git(dir, "status", "--porcelain"), "", "the return touched the stash");
  assert.match(readFile(dir, state("C-1")), /^paused: true$/m);
  assert.equal(await back(dir), "checkout: this checkout is on C-1 already\n");
  await taskResume(coreCtx(dir), ["C-1"], quiet);
  assert.equal(readFile(dir, "sample"), "two\n");
});

test("a resume away from the task's branch says where the checkout is, as text and as data; on it, it says nothing", async (t) => {
  const dir = project(t);
  const resume = async (): Promise<{ out: string; checkout: unknown }> => {
    const r = await taskResume(coreCtx(dir), ["C-1"], quiet);
    return { out: r.out, checkout: (JSON.parse(r.record as string) as { checkout: unknown }).checkout };
  };
  const root = physicalDir(dir) as string;
  await pause(dir);
  let r = await resume();
  lacks(r.out, "checkout:");
  assert.deepEqual(r.checkout, { branch: "C-1", task_branch: "C-1", path: root, ready: true });

  await pause(dir);
  git(dir, "switch", "-q", "main");
  r = await resume();
  has(r.out, "checkout: this checkout is on main, not on C-1; to work on it here: jig checkout task C-1\n");
  assert.deepEqual(r.checkout, { branch: "main", task_branch: "C-1", path: null, ready: false });

  await pause(dir);
  const wt = `${root}/wt`;
  git(dir, "worktree", "add", "-q", wt, "C-1");
  r = await resume();
  has(r.out, `checkout: C-1 is checked out in ${wt}; work on it there\n`);
  assert.deepEqual(r.checkout, { branch: "main", task_branch: "C-1", path: wt, ready: false });
});
