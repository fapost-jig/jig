// What the tests of `jig task ship` of a round share (ship-adopted*.test.ts): T-1 of a base project of land-kit.ts turned into a
// round on its branch, and the open pull request the fake forge answers for it. It imports only kit.ts, land-kit.ts,
// ship-kit.ts and src/core/.

import { git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { PR, localSet, rewriteState } from "./land-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";
import type { ShipResult } from "./ship-kit.ts";
import type { Stub } from "./forge-stub.ts";

/** The branch has a commit of the pull request, origin has it, and the task took it; `into` is the base the round recorded, "" for none. */
export function round(dir: string, into: string, branch = "task/T-1"): void {
  writeFile(dir, "pr.txt", "the pull request\n");
  git(dir, "add", "pr.txt");
  git(dir, "commit", "-q", "-m", "the pull request's work", "--", "pr.txt");
  git(dir, "push", "-q", "origin", branch);
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `branch_adopted: 2026-12-26T00:00:00Z\n${into === "" ? "" : `pr_into: ${into}\n`}$1`));
}

/** The forge has the branch's pull request open into `base`. */
export function openInto(stub: Stub, base: string): void {
  stub.existing = PR;
  stub.heads = `${base}\t${PR}\t`;
  stub.base = base;
}

/** The project's config.yaml, committed as the branch's own. */
export const commitConfig = (dir: string): void => {
  git(dir, "commit", "-q", "-m", "config", "--", ".ai/config.yaml");
};

/** A ship at `merge` of the round, its pull request open into <into>: what it said, what it merged, and whether it committed. */
export async function shipAtMerge(t: TestCtx, dir: string, into: string): Promise<{ r: ShipResult; merged: string | undefined; moved: boolean }> {
  localSet(dir, "agent.git", "merge");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  openInto(run.stub, into);
  const r = await run.ship();
  return { r, merged: run.stub.mergeArgv, moved: headOf(dir) !== before };
}
