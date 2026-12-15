// `jig spec ship` consumes the draft its commit made redundant (moved from v0.51.2 tests/spec.t.sh, task
// bash-tests-to-ts-4): a draft goes to trash once the commit that declares its spec stands, and stays in every other case.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PINNED_DAY, exists } from "./fixture-helpers.ts";
import { closed, declared } from "./spec-ship-helpers.ts";
import { jig, localConfig, readFile } from "./task-helpers.ts";

const trash = (id: string): string => `.ai/runtime/trash/${PINNED_DAY}/idea-${id}`;

/** `sdraft <id> [text]`: a draft written through the command. */
async function sdraft(dir: string, id: string, text: string): Promise<void> {
  const r = await jig(dir, ["spec", "draft", "write", id, "--from", "-"], { stdin: `${text}\n` });
  assert.equal(r.code, 0, r.err);
}

const ship = (dir: string, ...extra: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "ship", "idea-x", ...extra]);

test("a ship that declares a spec moves its draft to trash once it committed, and no other draft", async (t) => {
  const dir = await declared(t, "idea-x");
  localConfig(dir, "agent.git: commit");
  await sdraft(dir, "idea-x", "the conversation");
  await sdraft(dir, "idea-other", "another idea");

  const r = await ship(dir, "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes(`draft consumed: idea-x -> ${trash("idea-x")}`), r.out);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-x"), false);
  assert.equal(readFile(dir, `${trash("idea-x")}/draft.md`), "the conversation\n");
  assert.ok(exists(dir, ".ai/workspace/ideas/idea-other/draft.md"), "a draft of another id is not this spec's");
});

test("a ship with no draft says nothing of one", async (t) => {
  const dir = await declared(t, "idea-x");
  localConfig(dir, "agent.git: commit");
  const r = await ship(dir, "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(!(r.out + r.err).includes("draft"), r.out + r.err);
});

test("a ship at agent.git none, a ship that commits nothing, and a ship refused before the commit leave the draft", async (t) => {
  // At none: exit 3, the draft is the person's until a commit holds its content.
  const none = await declared(t, "idea-x");
  await sdraft(none, "idea-x", "the conversation");
  let r = await ship(none, "--message-file", "msg.txt");
  assert.equal(r.code, 3, r.err + r.out);
  assert.ok(!r.out.includes("draft consumed"), r.out);
  assert.equal(readFile(none, ".ai/workspace/ideas/idea-x/draft.md"), "the conversation\n");

  // A draft written after the commit is what a later session decided, and is not in git.
  const again = await declared(t, "idea-x");
  localConfig(again, "agent.git: commit");
  await ship(again, "--message-file", "msg.txt");
  await sdraft(again, "idea-x", "decided since");
  r = await ship(again, "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("nothing staged; no commit"), r.out);
  assert.ok(!r.out.includes("draft consumed"), r.out);
  assert.equal(readFile(again, ".ai/workspace/ideas/idea-x/draft.md"), "decided since\n");

  // Refused before the commit: the message file is required.
  const refused = await declared(t, "idea-x");
  localConfig(refused, "agent.git: commit");
  await sdraft(refused, "idea-x", "the conversation");
  r = await ship(refused);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("--message-file is required"), r.out + r.err);
  assert.ok(exists(refused, ".ai/workspace/ideas/idea-x/draft.md"));
});

// The push comes after the commit, and the commit is what holds the content: a ship that dies on the way out has consumed
// the draft already, because the next run commits nothing and would never come back for it.
test("a ship consumes the draft before a push that fails", async (t) => {
  const dir = await declared(t, "idea-x");
  localConfig(dir, "agent.git: push");
  await sdraft(dir, "idea-x", "the conversation");
  const r = await ship(dir, "--message-file", "msg.txt");
  assert.equal(r.code, 1, `there is no origin to push to: ${r.err}${r.out}`);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(r.out.includes("draft consumed: idea-x"), r.out);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-x"), false);
});

test("a ship that removes a spec leaves a draft of the same id: the commit holds none of it", async (t) => {
  const dir = closed(t, "idea-x");
  localConfig(dir, "agent.git: commit");
  await sdraft(dir, "idea-x", "not in git: the commit is a removal");
  const r = await ship(dir, "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("mode: remove"), r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok(!r.out.includes("draft consumed"), r.out);
  assert.ok(exists(dir, ".ai/workspace/ideas/idea-x/draft.md"));
});

test("a ship warns and succeeds when the draft cannot be moved to trash", async (t) => {
  const dir = await declared(t, "idea-x");
  localConfig(dir, "agent.git: commit");
  await sdraft(dir, "idea-x", "the conversation");
  // Trash cannot be made: a file stands where its directory goes.
  fs.rmSync(path.join(dir, ".ai/runtime/trash"), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, ".ai/runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai/runtime/trash"), "");
  const r = await ship(dir, "--message-file", "msg.txt");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("committed "), r.out);
  assert.ok((r.out + r.err).includes("warning: spec ship: could not move the draft idea-x to trash"), r.out + r.err);
  assert.ok(!r.out.includes("draft consumed"), r.out);
  assert.equal(readFile(dir, ".ai/workspace/ideas/idea-x/draft.md"), "the conversation\n");
});
