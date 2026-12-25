// A conflicting pull request landed at the person's word at git level `pr` (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): the request starts the merge in the temporary tree, the
// resolution goes to staging only with a word of its own, a plain `land` shows the open conflict and can send nothing, and a
// new conflict asks again. The first test is the whole road through `taskLand`; the others start at the phase they are about.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { Stub } from "./forge-stub.ts";
import { PR, askedLines, conflicting, landBase, landCall, landTree, localSet, refusal, resolve, resolvedRun, rev, sendRun, shippedHead } from "./land-kit.ts";
import { Hist, has, lacks } from "./promote-kit.ts";
import { git, writeFile } from "./kit.ts";

const base = landBase("conflict");
/** Origin's staging branch, read in the bare repository inside the project. */
const staging = (dir: string): string => rev(`${dir}/origin.git`, "refs/heads/staging");
const ASKED = ["T-1", "--asked", "land it"];
const resolved = (note: string, words = "yes, send it"): string[] => ["T-1", "--resolved", "--note-file", note, "--asked", words];

/** The project at `level` on staging with a conflicting, approved pull request. */
async function at(t: Parameters<typeof base>[0], level: string): Promise<{ dir: string; stub: Stub }> {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", level);
  return { dir, stub: conflicting(dir) };
}

test("at pr a conflict lands with no change of settings: land --asked, resolve, --resolved --asked; without the second word nothing is sent", async (t) => {
  const { dir, stub } = await at(t, "pr");
  const before = staging(dir);
  const stop = await landCall(dir, ASKED, { stub });
  assert.equal(stop.answer?.rc, 5, stop.out + stop.err);
  has(stop.out, `resolve in ${landTree(dir)}:\n  ship.txt\n`);
  has(
    stop.out,
    'Resolve every conflict there (any file, the task\'s or not), git add and run the tests that cover them. Then show the person how each conflict was resolved and, once they agree: jig task land T-1 --resolved --note-file <file> --asked "<their words>". jig task land T-1 --abort gives up.\n',
  );
  const note = `${dir}.note`;
  fs.writeFileSync(note, "Kept both.\n");
  // Not added yet: refused as ever, and the word is not written down.
  has((await refusal(resolvedRun(dir, stub, note, {}, "yes"))).message, "still unmerged or not added");
  assert.equal(askedLines(dir).length, 1);

  resolve(dir);
  const plain = await landCall(dir, ["T-1", "--resolved", "--note-file", note], { stub });
  assert.deepEqual(plain.answer, { rc: 3, data: "" });
  assert.equal(
    plain.err,
    'task land: sending the resolution of T-1 to staging needs the person\'s word (git level pr (agent.git_staging)); nothing was sent. Show them how each conflict was resolved, then run again with --asked "<their words>"\n',
  );
  assert.equal(staging(dir), before);
  assert.equal(git(landTree(dir), "rev-parse", "MERGE_HEAD").trim(), shippedHead(dir), "the resolution waits in the tree");

  const r = await landCall(dir, resolved(note), { stub });
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, `landed ${PR} on staging by a direct merge`);
  assert.notEqual(staging(dir), before);
  assert.deepEqual(askedLines(dir).map((l) => l.slice(1)), [[shippedHead(dir), "land", "land it"], [shippedHead(dir), "resolved", "yes, send it"]]);
  has(stub.commentBody ?? "", "Landed at the person's word.");
  lacks(stub.commentBody ?? "", "yes, send it");
});

test("a plain land with the conflict open only shows it, and sends nothing though the tree goes between the look and the landing", async (t) => {
  const { dir, stub } = await at(t, "pr");
  const before = staging(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const again = await landCall(dir, ["T-1"], { stub });
  assert.equal(again.answer?.rc, 5, again.out + again.err);
  has(again.out, `resolve in ${landTree(dir)}:\n  ship.txt\n`);

  // From here the pull request merges cleanly: anything that went on to land would merge it.
  stub.mergeable = "MERGEABLE";
  const gone = await landCall(dir, ["T-1"], {
    stub,
    wrapExec: (inner) => async (cmd, args, o) => {
      const r = await inner(cmd, args, o);
      if (cmd === "git" && args.includes("--porcelain") && args.includes("list")) fs.rmSync(landTree(dir), { recursive: true, force: true });
      return r;
    },
  });
  assert.ok(!fs.existsSync(landTree(dir)), "the tree went, and no new one was made");
  assert.notEqual(gone.answer?.rc, 0);
  assert.equal((await landCall(dir, ["T-1"], { stub })).answer?.rc, 3, "with no conflict open a plain land is refused");
  assert.equal(stub.mergeArgv, undefined);
  assert.equal(staging(dir), before);
  assert.equal(askedLines(dir).length, 1);
  has((await refusal(resolvedRun(dir, stub, `${dir}.note`, {}, "yes"))).message, 'run jig task land T-1 --asked "<their words>"');
});

test("a conflict opened at merge needs the word once the level is pr, and below pr no word is enough", async (t) => {
  const { dir, stub } = await at(t, "merge");
  const before = staging(dir);
  await sendRun(dir, "task land", { stub });
  const note = resolve(dir);
  localSet(dir, "agent.git_staging", "pr");
  assert.equal((await landCall(dir, ["T-1", "--resolved", "--note-file", note], { stub })).answer?.rc, 3);
  localSet(dir, "agent.git_staging", "commit");
  assert.equal((await landCall(dir, resolved(note), { stub })).answer?.rc, 3);
  assert.equal(staging(dir), before);
  assert.deepEqual(askedLines(dir), []);
  assert.equal(git(landTree(dir), "rev-parse", "MERGE_HEAD").trim(), shippedHead(dir), "the resolution waits in the tree");
});

test("staging moves while the resolution is sent and conflicts anew: the word given does not cover it, and it stops for another", async (t) => {
  const { dir, stub } = await at(t, "pr");
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  new Hist("fixture").commit("staging", "staging: ship.txt again", { "ship.txt": "staging changed again\n" }).apply(dir);
  const moved = staging(dir);
  const r = await resolvedRun(dir, stub, note, {}, "yes, send it");
  assert.equal(r.rc, 5, r.r.out());
  has(r.r.out(), "these conflicts are new:");
  has(r.r.out(), 'once they agree: jig task land T-1 --resolved --note-file <file> --asked "<their words>"');
  writeFile(landTree(dir), "ship.txt", "ship change\nstaging changed again\n");
  git(landTree(dir), "add", "ship.txt");
  assert.equal((await landCall(dir, ["T-1", "--resolved", "--note-file", note], { stub })).answer?.rc, 3);
  assert.equal(staging(dir), moved);
});
