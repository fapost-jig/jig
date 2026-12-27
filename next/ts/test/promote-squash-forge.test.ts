// What the forge says of the merged pull requests decides whether `jig task promote --all` leaves a task out
// (convention-test-layers, layer 2; `branchIds` and `mergedIntoBase`): one squashed history for the file, and each test another
// answer. An answer that is missing or is about something else keeps the task in, and what could not be asked is said. The
// history itself is promote-squash-all.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allIds, configSet, has, judged, PromoForge, promoteScene, rev, squashed } from "./promote-kit.ts";

const scene = promoteScene("squashed", squashed);

/** T-2 squashed into main, and a forge that knows its merged pull request. */
async function merged(t: Parameters<typeof scene>[0]): Promise<{ dir: string; forge: PromoForge; url: string }> {
  const dir = await scene(t);
  const forge = new PromoForge();
  return { dir, forge, url: forge.mergedPr("T-2", rev(dir, "origin/task/T-2")) };
}

test("a forge that does not answer keeps the task in, said once, and its promotion is not held up", async (t) => {
  const { dir, forge } = await merged(t);
  forge.mergedFail = true;
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, ["T-2"]);
  assert.equal(p.out(), "task promote: could not ask the forge which pull requests into main are merged (HTTP 502: Bad gateway); a task merged there by a squash or a rebase may be promoted again\n");
  assert.equal((await judged(dir, { id: "T-2", forge })).j.kind, "ok");
});

test("a merged head that is not here keeps the task in and is named", async (t) => {
  const { dir, forge } = await merged(t);
  forge.merged = [];
  const url = forge.mergedPr("T-2", "1".repeat(40));
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, ["T-2"]);
  has(p.out(), `task promote: could not read ${"1".repeat(40)}, the head ${url} was merged at`);
});

test("a fork's branch of the same name keeps the task in, and a forge that listed all is not asked again", async (t) => {
  const { dir, forge } = await merged(t);
  forge.merged = forge.merged.map((m) => ({ ...m, fork: true }));
  assert.deepEqual((await allIds(dir, "", { forge })).ids, ["T-2"]);
  assert.equal(forge.calls.filter((c) => c.includes("--state merged")).length, 1);
});

test("an earlier merged branch of the same name keeps the task in", async (t) => {
  const { dir, forge } = await merged(t);
  forge.merged = [];
  forge.mergedPr("T-2", rev(dir, "origin/task/T-1"));
  assert.deepEqual((await allIds(dir, "", { forge })).ids, ["T-2"]);
});

test("where the forge lists only the newest, a branch is asked for by its name", async (t) => {
  const { dir, forge, url } = await merged(t);
  forge.mergedPage = 200;
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, []);
  has(p.out(), `task promote: skipped T-2: ${url} brought it to main`);
});

test("a branch the forge did not answer for is named and kept in", async (t) => {
  const { dir, forge } = await merged(t);
  forge.mergedPage = 200;
  forge.mergedOneFails = true;
  const { ids, p } = await allIds(dir, "", { forge });
  assert.deepEqual(ids, ["T-2"]);
  has(p.out(), "task promote: could not ask the forge whether a pull request from task/T-2 into main is merged (HTTP 502: Bad gateway); it, and any other branch not among the newest merged, may be promoted again");
});

test("on GitLab a merged merge request leaves the task out, a fork's does not", async (t) => {
  const { dir, forge } = await merged(t);
  configSet(dir, "forge", "gitlab");
  const url = "https://gitlab.example/example/example/-/merge_requests/12";
  forge.merged = forge.merged.map((m) => ({ ...m, url }));
  const ours = await allIds(dir, "", { forge });
  assert.deepEqual(ours.ids, []);
  has(ours.p.out(), `task promote: skipped T-2: ${url} brought it to main`);
  forge.merged = forge.merged.map((m) => ({ ...m, fork: true }));
  assert.deepEqual((await allIds(dir, "", { forge })).ids, ["T-2"]);
});
