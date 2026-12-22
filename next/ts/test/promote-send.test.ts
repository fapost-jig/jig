// `sendPromotion` (steps 11 and 12 of `jig task promote`) on a repository built once and copied for each test, with the fake
// forge of test/promote-kit.ts (convention-test-layers, layer 2): the pull request opened into the base with its title and
// body, one already open, a staging pull request that is not the promotion, `promote_url` and the board's note. A version
// raise, a draft and what is carried are promote-send-release.test.ts; a branch to push and the refusals that send nothing
// are promote-send-push.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { readForgeCache } from "../src/core/staging/forgecache.ts";
import { writeFile } from "./kit.ts";
import { has, lacks, PR3, PR5, PR7, PromoForge, promoteBase, promoteRun, send, sendInput, short, stateOf } from "./promote-kit.ts";

const workspace = promoteBase("workspace");

test("a promotion opens the pull request into the base, and tells the board and the task", async (t) => {
  const dir = await workspace(t);
  const p = promoteRun(dir);
  const sent = await send(p, sendInput(dir, { haveWs: true }));
  assert.deepEqual([sent.url, sent.alreadyOpen, sent.pm, sent.may, sent.draft, sent.release], [PR7, false, "human", false, false, undefined]);
  has(p.out(), `pr ${PR7}`);
  const argv = p.forge.createArgv as string;
  has(argv, "--base\nmain");
  has(argv, "--head\ntask/T-1");
  has(argv, "Work of T-1");
  has(p.forge.createBody as string, `Promotes task/T-1 to main, tested on staging at ${short(dir, "origin/staging")}.`);
  has(stateOf(dir, "T-1"), `promote_url: ${PR7}`);
  lacks(stateOf(dir, "T-1"), "pr_url:");
  // The board hears of the promotion's pull request at once: open, into the base.
  const row = ((await readForgeCache(p.ctx)).find((l) => l.startsWith("task/T-1\t")) ?? "").split("\t");
  assert.deepEqual([row[0], row[1], row[2], row[6]], ["task/T-1", "main", "open", PR7]);
});

test("the title of the staging pull request is the promotion's, and it is named in the body", async (t) => {
  const dir = await workspace(t);
  const forge = new PromoForge();
  forge.stagingRow = `${PR3}\tT-1: the work\n`;
  const p = promoteRun(dir, { forge });
  await send(p, sendInput(dir));
  has(forge.createArgv as string, "T-1: the work");
  has(forge.createBody as string, `Staging pull request: ${PR3}`);
});

test("a second run prints the same link and opens nothing", async (t) => {
  const dir = await workspace(t);
  const forge = new PromoForge();
  forge.openMain = `${PR5}\n`;
  const p = promoteRun(dir, { forge });
  const sent = await send(p, sendInput(dir));
  has(p.out(), `pr ${PR5} (already open)`);
  assert.equal(forge.createArgv, undefined);
  assert.deepEqual([sent.url, sent.alreadyOpen], [PR5, true]);
});

test("a staging pull request is not taken for the promotion", async (t) => {
  const dir = await workspace(t);
  const forge = new PromoForge();
  forge.headOnly = `${PR3}\n`;
  const p = promoteRun(dir, { forge });
  const sent = await send(p, sendInput(dir));
  assert.equal(sent.url, PR7);
  has(p.out(), `pr ${PR7}`);
  lacks(p.out(), "pull/3 (already open)");
  has(forge.calls.join("\n"), "pr list --head task/T-1 --base main");
});

test("a title and a body file given are the pull request's own", async (t) => {
  const dir = await workspace(t);
  writeFile(dir, "body.md", "the body\n");
  const p = promoteRun(dir);
  await send(p, sendInput(dir, { title: "The title", bodyFile: path.join(dir, "body.md") }));
  has(p.forge.createArgv as string, "The title");
  assert.equal(p.forge.createBody, "the body\n");
});

