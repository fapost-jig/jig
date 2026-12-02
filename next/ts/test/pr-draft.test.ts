// `jig pr draft`, `jig pr followup` and `jig pr reviewers`: the pure parts — the draft's checks that need no git, and
// the readers of the reviewers' lists.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { PrEnv } from "../src/core/pr/common.ts";
import { draftCheck } from "../src/core/pr/draft.ts";
import { gitlabMembers, historyCounts, mergeCandidates, prUsernames, reviewerFields, rvUrlencode } from "../src/core/pr/reviewers.ts";
import { tmpDir } from "./helpers.ts";

const HEAD = "a".repeat(40);

function world(t: { after(fn: () => void): void }): { p: PrEnv; dir: string; rec: string } {
  const dir = tmpDir(t, "pr-draft-");
  const rec = path.join(dir, "record");
  fs.writeFileSync(rec, `url: https://github.com/o/r/pull/7\nhead: ${HEAD}\nmerge_base: ${"b".repeat(40)}\naccounts: ann bob\ntoken_env: \n`);
  const p: PrEnv = {
    base: { root: dir, exec: () => Promise.reject(new Error("no process in this test")), clock: systemClock({}), env: {} },
    keys: { local: new Set(), localOnly: new Set() },
    lib: undefined,
    deadline: { at: undefined },
    out: () => {},
    err: () => {},
  };
  return { p, dir, rec };
}

function draft(dir: string, text: string): string {
  const f = path.join(dir, "draft.in");
  fs.writeFileSync(f, text);
  return f;
}

const HEADER = `jig-pr-draft: 1\nurl: https://github.com/o/r/pull/7\nhead: ${HEAD}\nlogin: ann\nlanguage: en\n\n`;

test("a draft with a summary is kept with its CRs dropped and a final newline", async (t) => {
  const w = world(t);
  const f = draft(w.dir, `${HEADER.replace(/\n/g, "\r\n")}=== summary\r\nLooks fine.`);
  assert.equal(await draftCheck(w.p, f, w.rec), `${HEADER}=== summary\nLooks fine.\n`);
});

test("the first lines that break the format are named by number", async (t) => {
  const w = world(t);
  await assert.rejects(draftCheck(w.p, draft(w.dir, "nope\n"), w.rec), /pr draft: line 1 must be 'jig-pr-draft: 1'/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, "jig-pr-draft: 1\nurl: https://x/y\n"), w.rec), /line 2: url is https:\/\/x\/y, but the fetched pull request is https:\/\/github.com\/o\/r\/pull\/7/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\n\n=== summary\nx\n`), w.rec), /line \d+: the block before it is empty/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\nx\n=== summary\nx\n`), w.rec), /a second summary/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, HEADER.replace("login: ann", "login: zed")), w.rec), /gh holds no account zed for this host \(accounts: ann bob\)/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `jig-pr-draft: 1\nurl: https://github.com/o/r/pull/7\n\n=== summary\nx\n`), w.rec), /the header has no head/);
});

test("an empty header key is a key given twice, as in bash", async (t) => {
  const w = world(t);
  await assert.rejects(draftCheck(w.p, draft(w.dir, "jig-pr-draft: 1\n: x\n"), w.rec), /line 2:  is given twice/);
});

test("a position is checked before git is asked", async (t) => {
  const w = world(t);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\nx\n=== comment X5 a.ts\ny\n`), w.rec), /a position is R<line> or L<line>/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\nx\n=== comment R5-5 a.ts\ny\n`), w.rec), /a range ends after it starts: R5-5/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\nx\n=== comment R5 ../a.ts\ny\n`), w.rec), /a path is relative to the repository/);
  await assert.rejects(draftCheck(w.p, draft(w.dir, `${HEADER}=== summary\nx\n=== comment P1 R5 a.ts\ny\n`), w.rec), /level P1 needs a '=== levels' block/);
});

test("usernames are read from inside the named array only", () => {
  const json = '{"author":{"username":"joe"},"reviewers":[{"name":"x] y","username":"ann"},{"username":"bob"}],"closed_by":{"username":"zed"}}';
  assert.deepEqual(prUsernames(json, "reviewers"), ["ann", "bob"]);
  assert.deepEqual(prUsernames(json, "approved_by"), []);
});

test("GitLab members: bots and inactive people are left out", () => {
  const lines = ['{"username":"ann","name":"Ann A","state":"active"}', '{"username":"project_5_bot_x","name":"b"}', '{"username":"cy","name":"Cy","state":"blocked"}', '{"username":"di","name":"Di","bot":true}', '{"username":"ed"}'].join("\n");
  assert.deepEqual(gitlabMembers(lines), ["ann\tAnn A", "ed\t"]);
});

test("the history is counted, most frequent first, then by login", () => {
  assert.deepEqual(historyCounts("bob\nann\nbob\ncy\n\nann\nbob"), ["3\tbob", "2\tann", "1\tcy"]);
});

test("candidates: the history's reviewers the repository may still ask, else everyone but the author", () => {
  const assignable = "me\tMe\nann\tAnn A\nbob\t\nci[bot]\tCI";
  assert.deepEqual(mergeCandidates(assignable, "2\tbob\n1\tghost\n1\tci[bot]\n1\tme", "me"), ["bob\t\t2"]);
  assert.deepEqual(mergeCandidates(assignable, "", "me"), ["ann\tAnn A\t", "bob\t\t", "ci[bot]\tCI\t"]);
});

test("fields are split by hand around an empty name; every byte of a query value is escaped", () => {
  assert.deepEqual(reviewerFields("bob\t\t2"), { login: "bob", name: "", count: "2" });
  assert.equal(rvUrlencode("dev/é"), "%64%65%76%2f%c3%a9");
});
