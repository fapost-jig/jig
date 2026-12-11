// `jig pr draft`, `jig pr list`, `jig pr cleanup` and the usage of `jig pr` end to end, and housekeeping beside a fetched
// pull request. Moved from tests/pr.t.sh (task bash-tests-to-ts-3); the forge is the fake of pr-world.ts. Rests on
// adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone. The draft's checks that need no git are held by
// pr-draft.test.ts; here are the ones that read the fetched head.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { LEVELS, PR_URL, PrWorld } from "./pr-world.ts";

const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);

/** A fetched pull request 7 in a world of its own. */
async function fetched(t: { after(fn: () => void): void }, o: { jig?: boolean } = {}): Promise<PrWorld> {
  const w = PrWorld.github(t, o);
  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  return w;
}

test("a good draft is kept and printed as it is, by number and by URL, and a draft with CRLF is kept without the CRs", async (t) => {
  const w = await fetched(t);
  const file = w.draftFile(["=== comment R1 feature.txt", "Say why.", "", "=== comment L1 old.txt", "Gone?", "=== personal R1 feature.txt", "My own rule."]);
  let r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 0, r.all);
  const kept = path.join(fs.realpathSync.native(w.gitDir), "jig", "pr", "7", "draft.md");
  // The path is said on stderr, the draft as kept on stdout.
  assert.equal(r.err.replaceAll("\\", "/").trimEnd(), `jig: draft: ${kept.replaceAll("\\", "/")}`);
  assert.equal(r.out.trimEnd(), fs.readFileSync(file, "utf8").trimEnd());
  r = await w.jig(["pr", "draft", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "=== personal R1 feature.txt");
  // A draft saved with CRLF is kept, and shown, without the CRs.
  const crlf = path.join(w.top, "crlf.md");
  fs.writeFileSync(crlf, fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
  r = await w.jig(["pr", "draft", "7", "--from", crlf]);
  assert.equal(r.code, 0, r.all);
  assert.ok(!fs.readFileSync(path.join(w.state(), "draft.md"), "utf8").includes("\r"), "a CR was kept");
});

test("a draft is refused when it does not match the fetch: another head, an account gh does not hold, or no fetch", async (t) => {
  const w = await fetched(t);
  const head = w.rev("refs/jig/pr/7/head");
  const base = ["jig-pr-draft: 1", `url: ${PR_URL}`];
  let file = w.writeDraft([...base, `head: ${w.rev("main")}`, "login: alice", "language: en", "", "=== summary", "x"]);
  let r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 1);
  contains(r.all, `but the reviewed head is ${head}`);
  file = w.writeDraft([...base, `head: ${head}`, "login: mallory", "language: en", "", "=== summary", "x"]);
  r = await w.jig(["pr", "draft", "7", "--from", file]);
  assert.equal(r.code, 1);
  contains(r.all, "gh holds no account mallory");
  assert.equal(fs.existsSync(path.join(w.state(), "draft.md")), false);

  const none = PrWorld.github(t);
  r = await none.jig(["pr", "draft", "7", "--from", none.writeDraft(["x"])]);
  assert.equal(r.code, 1);
  contains(r.all, "pull request 7 is not fetched here");
});

test("a malformed draft is refused with the reason of its first fault", async (t) => {
  const w = await fetched(t);
  const cases: Array<[string, string]> = [
    ["=== comment X1 feature.txt", "a position is"],
    ["=== comment R0 feature.txt", "a position is"],
    ["=== comment R5-3 feature.txt", "ends after it starts"],
    ["=== comment R1 nope.txt", "not a file of the reviewed head"],
    ["=== comment L1 feature.txt", "not a file of the merge base"],
    ["=== comment R1 ../feature.txt", "without . or .."],
    ["=== summary", "a second summary"],
    ["=== note R1 feature.txt", "unknown block"],
    ["=== comment R1 feature.txt", "the last block is empty"],
  ];
  for (const [block, why] of cases) {
    const file = why === "the last block is empty" ? w.draftFile([block]) : w.draftFile([block, "text"]);
    const r = await w.jig(["pr", "draft", "7", "--from", file]);
    assert.equal(r.code, 1, `${block}: ${r.all}`);
    contains(r.all, why);
  }
  const file = w.writeDraft(["jig-pr-draft: 1", `url: ${PR_URL}`, "", "=== summary", "x"]);
  const r = await w.jig(["pr", "draft", "7", "--from", file]);
  contains(r.all, "the header has no head");
});

test("a draft's levels must hold: a block, a level on every comment, a one-line title, all four names, right after the summary", async (t) => {
  const w = await fetched(t);
  const draft = async (lines: string[]): Promise<string> => {
    const r = await w.jig(["pr", "draft", "7", "--from", w.draftFile(lines)]);
    assert.equal(r.code, 1, `${lines.join(" | ")}: ${r.all}`);
    return r.all;
  };
  contains(await draft(["=== comment P2 R1 feature.txt", "text"]), "level P2 needs a '=== levels' block");
  contains(await draft([LEVELS, "=== comment R1 feature.txt", "text"]), "every comment names its level");
  contains(await draft([LEVELS, "=== comment P4 R1 feature.txt", "text"]), "a level is P0, P1, P2 or P3: P4");
  for (const bad of ["", "```suggestion", "# Heading", "> quote", "---", "    code"]) {
    contains(await draft([LEVELS, "=== comment P1 R1 feature.txt", bad, "text"]), "starts with a one-line title in plain text");
  }
  for (const bad of ["P0 Blocker|P1 Critical|P3 Nit|P2 Minor", "P0 Blocker|P1 Critical|P2 Minor", "P0|P1 a|P2 b|P3 c", "P0  |P1 a|P2 b|P3 c"]) {
    contains(await draft(["=== levels", ...bad.split("|"), "=== comment P0 R1 feature.txt", "text"]), "names P0, P1, P2 and P3");
  }
  contains(await draft(["=== comment R1 feature.txt", "text", LEVELS]), "comes right after the summary");
  assert.equal(fs.existsSync(path.join(w.state(), "draft.md")), false);
});

test("cleanup takes back the worktree, the refs and the state, and a second one has nothing to do; list shows the pull request meanwhile", async (t) => {
  const w = await fetched(t);
  let r = await w.jig(["pr", "draft", "7", "--from", w.draftFile()]);
  assert.equal(r.code, 0, r.all);
  r = await w.jig(["pr", "list"]);
  contains(r.out, `7 ${PR_URL} head=${w.rev("refs/jig/pr/7/head")}`);
  contains(r.out, "draft=yes");
  r = await w.jig(["pr", "cleanup", PR_URL]);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.existsSync(w.reviewTree), false);
  assert.equal(w.g("for-each-ref", "refs/jig"), "");
  assert.equal(fs.existsSync(w.state()), false);
  assert.equal(w.g("worktree", "list", "--porcelain").includes("detached"), false);
  r = await w.jig(["pr", "list"]);
  contains(r.out, "no pull requests fetched in this clone");
  r = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 0);
  contains(r.out, "nothing to clean up for pull request 7");
});

test("cleanup keeps a worktree with changes, and leaves one with a branch alone", async (t) => {
  const w = await fetched(t);
  fs.appendFileSync(path.join(w.reviewTree, "feature.txt"), "edited\n");
  let r = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "git kept the worktree");
  assert.equal(fs.existsSync(path.join(w.reviewTree, "feature.txt")), true);
  assert.equal(w.hasRef("refs/jig/pr/7/head"), true, "the ref went with the worktree kept");
  assert.equal(fs.existsSync(path.join(w.state(), "record")), true);

  const other = PrWorld.github(t);
  other.g("worktree", "add", "-q", "-b", "by-hand", other.reviewTree);
  r = await other.jig(["pr", "cleanup", "7"]);
  assert.equal(r.code, 1);
  contains(r.all, "has a branch checked out");
  assert.equal(fs.existsSync(other.reviewTree), true);
});

test("housekeeping leaves a fetched pull request alone: its review tree, ref, state and log", async (t) => {
  const w = await fetched(t, { jig: true });
  const head = w.rev("refs/jig/pr/7/head");
  const r = await w.jig(["housekeeping", "--verbose"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.all.includes(".pr-7"), r.all);
  assert.equal(fs.existsSync(path.join(w.reviewTree, "feature.txt")), true);
  assert.equal(w.rev("refs/jig/pr/7/head"), head);
  assert.equal(fs.existsSync(path.join(w.state(true), "record")), true);
  const log = path.join(w.clone, ".ai", "runtime", "housekeeping.log");
  if (fs.existsSync(log)) assert.ok(!fs.readFileSync(log, "utf8").includes("pr-7"), "housekeeping logged the review tree");
});

test("jig pr names its subcommands and refuses an unknown one; the help lists fetch", async (t) => {
  const w = PrWorld.github(t);
  let r = await w.jig(["pr"]);
  assert.equal(r.code, 1);
  contains(r.all, "usage: jig pr fetch <url>");
  r = await w.jig(["pr", "bogus"]);
  assert.equal(r.code, 1);
  contains(r.all, "unknown subcommand: bogus");
  r = await w.jig(["help"]);
  contains(r.out, "pr fetch <url>");
});
