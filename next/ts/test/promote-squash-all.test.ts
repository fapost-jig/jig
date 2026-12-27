// `branchIds`, the ids of `jig task promote --all`, after a promotion the forge merged by a squash (convention-test-layers,
// layer 2; adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent): a task is left out by its merged pull
// request, never by content, and only when the head merged there has all the branch has. Work that came after it, however it
// reached staging, takes the task again: work left out by mistake never reaches the base. A squash into staging is
// promote-squash-staging.test.ts, what the forge answers promote-squash-forge.test.ts, an epic's tasks promote-squash-epic.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allIds, has, Hist, lacks, PromoForge, promoteBase, rev, squashed } from "./promote-kit.ts";

const base = promoteBase("git");
const TWO = "first\nsecond\n";

/** The forge knows T-2's pull request into main, merged while the branch stood at <ref>. */
function mergedAt(dir: string, ref: string): { forge: PromoForge; url: string } {
  const forge = new PromoForge();
  return { forge, url: forge.mergedPr("T-2", rev(dir, ref)) };
}

test("a task its merged pull request brought to main is left out, and the forge is asked once", async (t) => {
  const dir = await base(t);
  squashed().apply(dir);
  const { forge, url } = mergedAt(dir, "origin/task/T-2");
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, []);
  has(p.out(), `task promote: skipped T-2: ${url} brought it to main`);
  assert.equal(forge.calls.filter((c) => c.includes("--state merged")).length, 1);
});

// A needless pull request, by the rule: the merged head does not have the merge, and what it holds is not guessed.
test("a task main was merged into since is taken", async (t) => {
  const dir = await base(t);
  squashed().mergeIn("task/T-2", "main", "Merge main into task/T-2").apply(dir);
  const { ids } = await allIds(dir, "", mergedAt(dir, "origin/task/T-2~1"));
  assert.deepEqual(ids, ["T-2"]);
});

test("a task that resolved a conflict with main after its promotion and landed again is taken", async (t) => {
  const dir = await base(t);
  squashed()
    .colleague("main", "two.txt", "other")
    .mergeIn("task/T-2", "main", "Merge main, resolved", { "two.txt": "first and other\n" })
    .land("T-2", "task/T-2", "Land T-2 again", { "two.txt": "first and other\n" })
    .apply(dir);
  const { ids } = await allIds(dir, "", mergedAt(dir, "origin/task/T-2~1"));
  assert.deepEqual(ids, ["T-2"]);
});

// The branch's tip is no ancestor of the tested commit: its later work is on staging by content alone.
const AFTER: { what: string; history: () => Hist }[] = [
  {
    what: "whose later fix was squashed into staging",
    history: () =>
      squashed()
        .commit("task/T-2", "Fix after the test", { "two.txt": `${TWO}fix\n` })
        .commit("staging", "Fix of T-2 (#8)", { "two.txt": `${TWO}fix\n` }),
  },
  {
    what: "whose merge of main brought a file of its own and was squashed into staging",
    history: () =>
      squashed()
        .colleague("main", "api.txt", "other")
        .mergeIn("task/T-2", "main", "Merge main, with work", { "adapter.txt": "fits the other\n" })
        .commit("staging", "T-2 again (#9)", { "api.txt": "other\n", "adapter.txt": "fits the other\n" }),
  },
];
for (const { what, history } of AFTER) {
  test(`a task ${what} is taken`, async (t) => {
    const dir = await base(t);
    history().apply(dir);
    const { ids, p } = await allIds(dir, "", mergedAt(dir, "origin/task/T-2~1"));
    assert.deepEqual(ids, ["T-2"]);
    lacks(p.out(), "skipped T-2");
  });
}
