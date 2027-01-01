// `finding set`, `pause --stash` and `resume` wait for git between their first look and their write: what is written then
// stays, and a pause made then is not overwritten.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { stateValue } from "../src/core/storage/flat.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { taskPause, taskResume } from "../src/core/task/pause.ts";
import { git } from "./kit.ts";
import { DIR, FINDINGS, STATE, addLine, atClock, atGit, ledgerLine, project, quiet, text } from "./task-write-kit.ts";

const key = (dir: string, k: string): string | undefined => stateValue(text(dir, STATE), k);

test("finding set keeps a finding added while it was asking git about the receipt", async (t) => {
  const dir = project(t);
  addLine(dir, FINDINGS, ledgerLine("F1", "P2", "open", "first"));
  fs.writeFileSync(path.join(dir, DIR, "receipt"), "stage: review\ntree: 0000000000000000000000000000000000000000\n");
  const ctx = atGit(dir, "", () => addLine(dir, FINDINGS, ledgerLine("F2", "P0", "open", "second")));
  await taskFinding(ctx, ["set", "T-1", "F1", "deferred"], quiet, quiet);
  assert.deepEqual(text(dir, FINDINGS).split("\n").map((l) => l.split("\t")[2]), ["deferred", "open", undefined]);
});

test("pause --stash and resume keep a key written while git stashed and applied", async (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, "sample"), "changed\n");
  await taskPause(atGit(dir, "stash push", () => addLine(dir, STATE, "domains: during-pause\n")), ["T-1", "--stash"], quiet);
  assert.equal(key(dir, "domains"), "during-pause");
  assert.equal(key(dir, "paused_stash"), git(dir, "rev-parse", "stash@{0}").trim());
  await taskResume(atGit(dir, "stash apply", () => addLine(dir, STATE, "notes_through: abc\n")), ["T-1"], quiet);
  assert.equal(key(dir, "notes_through"), "abc");
  assert.equal(key(dir, "paused"), undefined);
  assert.equal(key(dir, "paused_stash"), undefined);
  assert.equal(text(dir, "sample"), "changed\n");
});

const OTHER = "2222222222222222222222222222222222222222";

test("resume leaves a pause made while it applied its stash", async (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, "sample"), "changed\n");
  await taskPause(atGit(dir, "nothing", quiet), ["T-1", "--stash"], quiet);
  const sha = git(dir, "rev-parse", "stash@{0}").trim();
  const ctx = atGit(dir, "stash apply", () => fs.writeFileSync(path.join(dir, STATE), text(dir, STATE).replace(sha, OTHER)));
  await assert.rejects(
    taskResume(ctx, ["T-1"], quiet),
    (e) => e instanceof JigError && e.code === "stale-revision" && e.message === `task resume: T-1 was paused again meanwhile, and that pause stays; the stash ${sha} is applied here`,
  );
  assert.equal(key(dir, "paused"), "true");
  assert.equal(key(dir, "paused_stash"), OTHER);
});

test("pause --stash leaves a pause made while it stashed, and names its own stash", async (t) => {
  const dir = project(t);
  fs.writeFileSync(path.join(dir, "sample"), "changed\n");
  const ctx = atGit(dir, "stash push", () => addLine(dir, STATE, `paused: true\npaused_stash: ${OTHER}\n`));
  let message = "";
  await assert.rejects(taskPause(ctx, ["T-1", "--stash"], quiet), (e) => {
    message = e instanceof JigError && e.code === "already-paused" ? e.message : String(e);
    return true;
  });
  const sha = git(dir, "rev-parse", "stash@{0}").trim();
  assert.equal(message, `task pause: already paused: T-1; your changes are in the stash ${sha}, take them back with: git stash apply ${sha}`);
  assert.equal(key(dir, "paused_stash"), OTHER);
});

test("resume says a pause another command ended meanwhile is ended, not that it was paused again", async (t) => {
  const lifted = (dir: string): void => fs.writeFileSync(path.join(dir, STATE), text(dir, STATE).replace(/^paused.*\n/gm, ""));
  const refused = async (dir: string, ctx: Parameters<typeof taskResume>[0], words: string): Promise<void> => {
    await assert.rejects(taskResume(ctx, ["T-1"], quiet), (e) => {
      assert.ok(e instanceof JigError && e.code === "stale-revision", String(e));
      assert.equal(e.message, words);
      return true;
    });
    assert.equal(key(dir, "paused"), undefined);
  };
  const words = "task resume: T-1 is not paused any more: another command ended its pause meanwhile";

  const stashed = project(t);
  fs.writeFileSync(path.join(stashed, "sample"), "changed\n");
  await taskPause(atGit(stashed, "nothing", quiet), ["T-1", "--stash"], quiet);
  const sha = git(stashed, "rev-parse", "stash@{0}").trim();
  await refused(stashed, atGit(stashed, "stash apply", () => lifted(stashed)), `${words}; the stash ${sha} is applied here`);

  const bare = project(t);
  await taskPause(atGit(bare, "nothing", quiet), ["T-1"], quiet);
  await refused(bare, atClock(bare, () => lifted(bare)), words);
});
