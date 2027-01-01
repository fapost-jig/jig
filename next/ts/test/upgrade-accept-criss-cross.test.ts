// Tips of an upgrade's branch with two merge bases: each side merged the other (core/install/upgrade-accept.ts
// `alteredJigFiles`; convention-test-layers, layer 2). A file is a side's own change when it differs from every base.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { alteredJigFiles } from "../src/core/install/upgrade-accept.ts";
import type { Altered } from "../src/core/install/upgrade-accept.ts";
import type { Hist } from "./promote-kit.ts";
import { BRANCH, merging } from "./upgrade-kit.ts";
import { AGAIN, BUNDLE, OTHER, PLACED, cut, listing } from "./upgrade-accept-kit.ts";
import { coreCtx, git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** One side holds a later run, the other `person`'s commit; `here` and `there` each merged both; then `more` is committed. */
async function judged(t: TestCtx, person: Record<string, string>, more: (h: Hist) => Hist): Promise<{ dir: string; of: (tip: string) => Promise<Altered | undefined> }> {
  const { dir } = merging(t, "pr");
  const h = cut()
    .commit("run", AGAIN, PLACED, { from: BRANCH })
    .commit("own", "a person's commit", person, { from: BRANCH })
    .commit("here", "merge own", person, { from: "run", merge: ["own"] })
    .commit("there", "merge run", PLACED, { from: "own", merge: ["run"] });
  more(h).apply(dir);
  assert.equal(git(dir, "merge-base", "--all", "here", "there").trim().split("\n").length, 2);
  // The commits of Jig's as `branchCommits` gives them, newest first, without its reading of every other commit.
  const jigs = git(dir, "log", "--topo-order", "--no-merges", "--format=%H%x09%s", "here", "there", "^main")
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([, subject = ""]) => subject.startsWith("Upgrade Jig "))
    .map(([sha = "", subject = ""]) => ({ sha, subject, again: subject === AGAIN }));
  const ctx = coreCtx(dir);
  return { dir, of: (tip) => alteredJigFiles(ctx, jigs, tip) };
}

const run = (h: Hist, side: string, body: string): Hist => h.commit(side, AGAIN, { [BUNDLE]: body, ".ai/manifest": listing(BUNDLE, OTHER, `.ai/new-${side}`) });

test("a later run one side made is not read as the other side's change of Jig's files, which holds all it merged", async (t) => {
  const { of } = await judged(t, { "notes.txt": "mine\n" }, (h) => run(h, "here", "jig, a later run\n"));
  assert.equal(await of("there"), undefined);
});

test("a person's change of a Jig file that both sides merged is still named", async (t) => {
  const { of } = await judged(t, { [BUNDLE]: "jig, formatted\n" }, (h) => h);
  const altered = await of("there");
  assert.deepEqual([altered?.files, altered?.absent], [[BUNDLE], false]);
});

test("a file a side holds unlike both bases and unlike a run it lacks is still named, with the run as not in it", async (t) => {
  const { dir, of } = await judged(t, { "notes.txt": "mine\n" }, (h) => run(run(h, "here", "jig here\n"), "there", "jig there\n"));
  const altered = await of("there");
  assert.equal(altered?.commit.sha, git(dir, "rev-parse", "here").trim());
  assert.equal(altered?.absent, true);
  assert.ok(altered?.files.includes(BUNDLE));
});
