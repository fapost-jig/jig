// `jig task promote` through the whole CLI (convention-test-layers, layer 3): a real run of the command on a repository with real
// git and the fake forge, to show that the command line reaches the core's answer — the lines, the exit code, the task's
// `promote_url`, the board's note, a person's promotion with its `--json` envelope — and what the dispatcher itself says (the
// usage, a refusal that is a person's exit 3, a coded refusal in the envelope). What the promotion decides is in
// test/promote-merge.test.ts (the merge), promote-gates.test.ts, promote-judge-*.test.ts, promote-send*.test.ts and
// promote-all.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks, localSet, PR7, PromoForge, promoteBase, rev, rewriteState, short, stateOf } from "../promote-kit.ts";
import { jig } from "../task-helpers.ts";
import { makeProject, tmpDir } from "../helpers.ts";

const base = promoteBase("workspace");

/** `jig <argv>` in `dir`, the fake forge answering for `forge`. */
const run = (dir: string, forge: PromoForge, ...argv: string[]): ReturnType<typeof jig> => jig(dir, argv, { forge: { rules: forge.rules(), calls: [] } });

test("jig task promote opens the pull request into the base and says so", async (t) => {
  const dir = await base(t);
  const forge = new PromoForge();
  const r = await run(dir, forge, "task", "promote", "T-1");
  assert.equal(r.code, 0, r.err);
  has(r.out, `task promote: tested commit ${short(dir, "origin/staging")} of staging`);
  has(r.out, `pr ${PR7}`);
  has(r.out, "task promote: the merge is the person's (git.promote_merge: human)");
  has(forge.createArgv as string, "--base\nmain");
  has(forge.createArgv as string, "--head\ntask/T-1");
  has(stateOf(dir, "T-1"), `promote_url: ${PR7}`);
  assert.equal(r.err, "");
});

test("a person's promotion opens it at agent.git none and answers in one JSON envelope", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  rewriteState(dir, "T-1", (x) => x.replace(/^status: .*$/m, "status: ready"));
  const forge = new PromoForge();
  const r = await run(dir, forge, "task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, '"task":{"id":"T-1"');
  has(
    r.out,
    `"promote":{"pull_request":"${PR7}","already_open":false,"pushed":false,"tested_commit":"${rev(dir, "origin/staging")}","in_base":false,"merge":{"outcome":"person","reason":"git.promote_merge: human"}}}`,
  );
  has(r.err, "task promote: tested commit");
  lacks(r.out, "tested commit");
  has(stateOf(dir, "T-1"), `promote_url: ${PR7}`);
});

test("a call with no task prints the usage and fails", async (t) => {
  // The dispatcher's own words: any project will do, with no task and no origin.
  const r = await run(makeProject(tmpDir(t), "git.base_branch: main\n"), new PromoForge(), "task", "promote");
  assert.equal(r.code, 1);
  has(r.err, "usage: jig task promote <id>");
  has(r.err, "jig task promote --commit <sha> --all");
});

test("below agent.git pr the pull request is the person's: exit 3 in the text form, a coded refusal under --json", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const forge = new PromoForge();
  const text = await run(dir, forge, "task", "promote", "T-1");
  assert.equal(text.code, 3, text.err);
  has(text.err, "task promote: agent.git is none in this clone; opening the pull request into main is the person's. Nothing was pushed.");
  const json = await run(dir, forge, "task", "promote", "T-1", "--json");
  assert.equal(json.code, 1, json.err);
  assert.equal(/"error":\{"code":"([^"]*)"/.exec(json.out)?.[1], "git-level", json.out);
  assert.equal(forge.createArgv, undefined);
});
