// Which commits of an epic no task's reviewed route covers (convention-test-layers, layer 2; `epicReviewGaps`,
// adr-20261216-an-epic-is-finished-only-over-reviewed-work): an item covers the commits it made, once its route's record is
// full, and never a commit made by hand on the epic, however it came into the item's branch. What a finish does with the gaps
// is epic-gaps-finishing.test.ts. Moved from epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { epicReviewGaps } from "../src/core/task/epic-audit.ts";
import { cutEpics, receipt, workspace } from "./epic-kit.ts";
import { coreCtx, git } from "./kit.ts";
import { promoteScene, rev } from "./promote-kit.ts";
import type { Hist } from "./promote-kit.ts";

const HAND = "Hand-made change";
const byHand = (h: Hist, epic: string): Hist => h.commit(`epic/${epic}`, HAND, { "hand.txt": "by hand\n" });
const cut = (h: Hist, epic: string, id: string): Hist => h.task(id, `${id}.txt`, id, `epic/${epic}`);
const lands = (h: Hist, epic: string, id: string): Hist => h.mergeIn(`epic/${epic}`, `task/${id}`, `Merge ${id} into the epic`);

/** Five epics, each cut from main's tip: what is in each is said where it is asked about. */
const scene = promoteScene("epic-items", () => {
  const h = cutEpics(["a", "b", "c", "d", "e"]);
  // a: an item, then a commit by hand.
  byHand(lands(cut(h, "a", "it-1"), "a", "it-1"), "a");
  // b: it-3 is cut first, it-2 lands, it-3 merges the epic in, goes on and lands.
  cut(cut(h, "b", "it-3"), "b", "it-2");
  lands(h, "b", "it-2").mergeIn("task/it-3", "epic/b", "Merge the epic").commit("task/it-3", "More work of it-3", { "more.txt": "more\n" });
  lands(h, "b", "it-3");
  // c: an item merges the epic in with a commit made by hand there.
  byHand(cut(h, "c", "it-4"), "c").mergeIn("task/it-4", "epic/c", "Merge the epic");
  lands(h, "c", "it-4");
  // d: an item takes the epic in by a fast-forward, with a commit made by hand there.
  byHand(h, "d").branch("task/it-5", "epic/d").commit("task/it-5", "Work of it-5", { "it-5.txt": "it-5\n" });
  lands(h, "d", "it-5");
  // e: nothing but the roadmap's marks and knowledge.
  return h.commit("epic/e", "Mark the roadmap", { ".ai/specs/e/note.md": "a mark\n", ".ai/knowledge/NOTE.md": "a note\n" });
});

/** The subjects of the commits nobody covers in epic/<epic>, and the items named with them. */
async function gaps(dir: string, epic: string): Promise<{ commits: string[]; items: string[] }> {
  const g = await epicReviewGaps(coreCtx(dir), `epic/${epic}`, `epic/${epic}`, "origin/main");
  return { commits: g.commits.map((c) => c.subject), items: [...g.items] };
}
const NONE = { commits: [], items: [] };

/** The item <id> of epic/<epic>, cut from main's tip, consolidated; `shipped`: the ship recorded what it sent. */
function item(dir: string, epic: string, id: string, cls: string, shipped = true): void {
  workspace(dir, id, { class: cls, status: "consolidated", knowledge_consolidated: "true", base_branch: `epic/${epic}`, base_commit: rev(dir, "origin/main"), ...(shipped ? { shipped_head: rev(dir, `task/${id}`) } : {}) }, epic);
}

test("an item covers its own commits and no commit made by hand on the epic", async (t) => {
  const dir = await scene(t);
  item(dir, "a", "it-1", "T1");
  assert.deepEqual(await gaps(dir, "a"), { commits: [HAND], items: [] });
});

test("an item without its review receipt covers nothing, and is named", async (t) => {
  const dir = await scene(t);
  item(dir, "a", "it-1", "T2");
  const g = await gaps(dir, "a");
  assert.deepEqual(g.commits, [HAND, "Work of it-1"]);
  assert.equal(g.items.length, 1);
  assert.match(g.items[0] as string, /^it-1: its route is incomplete: .*no review receipt/);
});

test("an item that merged the epic into itself covers its own commits, before the merge and after, and the others theirs", async (t) => {
  const dir = await scene(t);
  item(dir, "b", "it-2", "T1");
  item(dir, "b", "it-3", "T2");
  receipt(dir, "it-3");
  assert.deepEqual(await gaps(dir, "b"), NONE);
  // Another item's work that came with the merge stays that one's.
  item(dir, "b", "it-2", "T2");
  assert.deepEqual((await gaps(dir, "b")).commits, ["Work of it-2"]);
});

test("a commit made by hand on the epic is a gap after an item took it in, by a merge or by a fast-forward", async (t) => {
  const dir = await scene(t);
  item(dir, "c", "it-4", "T1");
  item(dir, "d", "it-5", "T1");
  assert.deepEqual(await gaps(dir, "c"), { commits: [HAND], items: [] });
  assert.deepEqual(await gaps(dir, "d"), { commits: [HAND], items: [] });
});

test("commits that touch only specs and knowledge are no work to review", async (t) => {
  assert.deepEqual(await gaps(await scene(t), "e"), NONE);
});

// At `agent.git: none` no ship recorded a head.
test("an item no ship recorded is read from its branch while it is there, as its review read it", async (t) => {
  const dir = await scene(t);
  item(dir, "a", "it-1", "T1", false);
  assert.deepEqual(await gaps(dir, "a"), { commits: [HAND], items: [] });

  item(dir, "a", "it-1", "T2", false);
  receipt(dir, "it-1", "review", rev(dir, "task/it-1^{tree}"));
  assert.deepEqual(await gaps(dir, "a"), { commits: [HAND], items: [] });
  // The branch changed after the review.
  receipt(dir, "it-1", "review", rev(dir, "origin/main^{tree}"));
  assert.deepEqual((await gaps(dir, "a")).commits, [HAND, "Work of it-1"]);

  item(dir, "a", "it-1", "T1", false);
  git(dir, "update-ref", "-d", "refs/heads/task/it-1");
  git(dir, "update-ref", "-d", "refs/remotes/origin/task/it-1");
  const gone = await gaps(dir, "a");
  assert.deepEqual(gone.commits, [HAND, "Work of it-1"]);
  assert.match(gone.items.join("\n"), /^it-1: no shipped_head on record and no branch left to read/);
});
