// Which stash a resume applies, through the core (convention-test-layers, layer 2): the one its own pause made, never one an
// earlier pause made and an earlier resume already applied (ADR-0012, fapost-jig/jig#1056). What a pause and a resume write, and a
// stash that conflicts, are task-pause.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import type { Selectors } from "../src/core/context/selectors.ts";
import { stateValue } from "../src/core/storage/flat.ts";
import { taskPause, taskResume } from "../src/core/task/pause.ts";
import { commitAll, coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const STATE = ".ai/workspace/tasks/T-1/state";
const QUEUE = "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n";
const quiet = (): void => undefined;

/** T-1 live on `main`, one committed file `sample` of one line, `base`, and a clean tree. */
const project = repoOnce("pause-stash", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, "sample", "base\n");
  commitAll(dir, "base");
  writeFile(dir, STATE, "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\ncreated_at: 2026-11-27\n");
  return dir;
});

const stashOf = (dir: string): string | undefined => stateValue(readFile(dir, STATE), "paused_stash");
const pause = (dir: string, ...args: string[]) => taskPause(coreCtx(dir), ["T-1", ...args], quiet);
const resume = (dir: string) => taskResume(coreCtx(dir), ["T-1"], quiet);

test("a resume applies the stash of its own pause: after a stash cycle a plain pause brings nothing back, and the next stash is the new one", async (t) => {
  const dir = project(t);
  writeFile(dir, "sample", "first\n");
  await pause(dir, "--stash");
  const first = git(dir, "rev-parse", "stash@{0}").trim();
  await resume(dir);
  assert.equal(readFile(dir, "sample"), "first\n");

  // The edit is thrown away on purpose; nothing is stashed by the second pause.
  writeFile(dir, "sample", "base\n");
  await pause(dir);
  const plain = await resume(dir);
  assert.equal(readFile(dir, "sample"), "base\n", "the discarded edit came back");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.ok(plain.record?.includes('"stash":null'), plain.record);

  writeFile(dir, "sample", "second\n");
  await pause(dir, "--stash");
  await resume(dir);
  assert.equal(readFile(dir, "sample"), "second\n");
  // Applied, never popped: the first stash can still be taken back by hand.
  assert.ok(git(dir, "stash", "list", "--format=%H").includes(first));
});

test("a stash an older Jig left recorded after its resume is dropped by the next pause, whichever command makes it", async (t) => {
  const old = "1111111111111111111111111111111111111111";
  const selectors: Selectors = { task: "T-1", taskNamed: true, noTask: false, stage: "plan", files: "x", domains: "", topics: "", ids: "", catalog: false, all: false };
  const ways: [string, (dir: string) => Promise<unknown>][] = [
    ["pause", (dir) => pause(dir)],
    ["pause --stash on a clean tree", (dir) => pause(dir, "--stash")],
    ["pause --if-requested", (dir) => pause(dir, "--if-requested", "--stage", "plan")],
    ["context resolve --stage", (dir) => resolveContext(coreCtx(dir), selectors, { out: quiet, err: quiet })],
  ];
  for (const [name, way] of ways) {
    const dir = project(t);
    writeFile(dir, STATE, `${readFile(dir, STATE)}paused_stash: ${old}\n`);
    if (name.includes("requested") || name.includes("resolve")) writeFile(dir, ".ai/runtime/queue", QUEUE);
    await way(dir);
    assert.equal(stateValue(readFile(dir, STATE), "paused"), "true", name);
    assert.equal(stashOf(dir), undefined, name);
  }
});
