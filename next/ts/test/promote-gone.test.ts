// `jig task promote` of a task whose branch origin no longer has (convention-test-layers, layer 2), as GitLab deletes it with
// the merge of its promotion: already in the base where the forge says a merged promotion holds the branch, else the refusal
// of a branch that was never pushed. Newer work is promote-gone-newer.test.ts.

import { test } from "node:test";
import { configSet, goneForge, goneInBase, goneRefused, GONE_URL, promoteBase, promotedAndDeleted } from "./promote-kit.ts";

const base = promoteBase("git");

test("a branch its merged promotion deleted is already in main, and only as far as the forge says so", async (t) => {
  const dir = await base(t);
  const tip = promotedAndDeleted(dir);
  await goneInBase(dir, goneForge(tip));
  // No answer, no merged promotion, a fork's, or no staging heads to judge: the refusal stays.
  const silent = goneForge(tip);
  silent.mergedFail = true;
  await goneRefused(dir, silent);
  const none = goneForge(tip);
  none.merged = [];
  await goneRefused(dir, none);
  const fork = goneForge(tip);
  fork.merged = [{ head: "task/T-1", commit: tip, url: GONE_URL, fork: true }];
  await goneRefused(dir, fork);
  const unread = goneForge(tip);
  unread.stagingHeadsFail = true;
  await goneRefused(dir, unread);
});

test("on GitLab too", async (t) => {
  const dir = await base(t);
  const tip = promotedAndDeleted(dir);
  configSet(dir, "forge", "gitlab");
  await goneInBase(dir, goneForge(tip));
  const fork = goneForge(tip);
  fork.merged = [{ head: "task/T-1", commit: tip, url: GONE_URL, fork: true }];
  await goneRefused(dir, fork);
});
