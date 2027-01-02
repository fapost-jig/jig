// `jig task promote` of a task whose branch origin no longer has, with work its merged promotion does not hold
// (convention-test-layers, layer 2): here, on staging, and on a runner with no branch here. promote-gone.test.ts has the rest.

import { test } from "node:test";
import { git } from "./kit.ts";
import { commit, goneForge, goneInBase, goneRefused, promoteBase, promotedAndDeleted, rev } from "./promote-kit.ts";

const base = promoteBase("git");

/** A commit on top of `tip` that main does not have. */
function newer(dir: string, tip: string): string {
  git(dir, "checkout", "-q", "-b", "later", tip);
  commit(dir, "later.txt", "later", "A fix");
  const sha = rev(dir, "HEAD");
  git(dir, "checkout", "-q", "main");
  return sha;
}

test("work the merged promotion does not hold is not called merged, here or on staging", async (t) => {
  const dir = await base(t);
  const tip = promotedAndDeleted(dir);
  const later = newer(dir, tip);
  // The branch here is behind a colleague's newer work on staging.
  await goneRefused(dir, goneForge(tip, later));
  // The branch here is ahead of what was merged.
  git(dir, "branch", "-f", "task/T-1", later);
  await goneRefused(dir, goneForge(tip));
});

test("on a runner with no branch here the newest pull request into staging is judged", async (t) => {
  const dir = await base(t);
  const tip = promotedAndDeleted(dir);
  git(dir, "branch", "-D", "task/T-1");
  await goneInBase(dir, goneForge(tip), { CI: "true" });
  const later = newer(dir, tip);
  await goneRefused(dir, goneForge(tip, later), { CI: "true" });
  // Of two pull requests into staging only the newest holds the work main lacks.
  const two = goneForge(tip, later);
  two.stagingHeads.push(...goneForge(tip).stagingHeads);
  await goneRefused(dir, two, { CI: "true" });
  const empty = goneForge(tip);
  empty.stagingHeads = [];
  await goneRefused(dir, empty, { CI: "true" });
});
