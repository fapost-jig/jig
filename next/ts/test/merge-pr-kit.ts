// What the tests of `jig task merge-pr` of a release share (merge-pr-release*.test.ts): T-1 of a base project of land-kit.ts with
// its work committed, its pull request open into the base branch, and one run of the command over it. It imports only kit.ts,
// land-kit.ts, ship-kit.ts and src/core/.

import { JigError } from "../src/core/errors.ts";
import { taskMergePr } from "../src/core/task/prdo.ts";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { PR, rewriteState } from "./land-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";
import type { Stub } from "./forge-stub.ts";

export const MR = "https://gitlab.example/example/example/-/merge_requests/99";

/** The pull request <url> of T-1 is recorded, open into <into>. */
export function recordPr(dir: string, url = PR, into = "main"): void {
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `pr_url: ${url}\npr_into: ${into}\n$1`));
}

/**
 * What is staged (`landBase("release")` stages a raise of scripts/VERSION) committed with the commit of the base its notes
 * describe (the one <notes> names; none when it is false), pushed, and its pull request recorded.
 */
export function shipped(dir: string, o: { url?: string; notes?: string | false; branch?: string } = {}): void {
  const notes = o.notes === false ? "" : `\n\nRelease-Notes-Through: ${o.notes ?? git(dir, "rev-parse", "origin/main").trim()}`;
  git(dir, "commit", "-q", "--allow-empty", "-m", `the task's work${notes}`);
  git(dir, "push", "-q", "origin", o.branch ?? "task/T-1");
  recordPr(dir, o.url);
}

export interface Merged {
  /** "<code>: <message>" of the refusal, or "". */
  readonly refused: string;
  /** The arguments the forge merged with, or undefined. */
  readonly merged: string | undefined;
}

/** `jig task merge-pr T-1 <args>`, the pull request open into <base> at <head> (the checkout's by default). */
export async function mergePr(
  t: TestCtx,
  dir: string,
  o: { args?: readonly string[]; base?: string; head?: string; prepare?: (run: ReturnType<typeof shipRun>) => void } = {},
): Promise<Merged> {
  const run = shipRun(t, dir);
  const stub: Stub = run.stub;
  stub.base = o.base ?? "main";
  stub.head = o.head ?? headOf(dir);
  o.prepare?.(run);
  let refused = "";
  try {
    await taskMergePr(run.ctx, ["T-1", ...(o.args ?? [])], false, () => undefined, () => undefined);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    refused = `${e.code}: ${e.message}`;
  }
  return { refused, merged: stub.mergeArgv ?? stub.glabMergeArgv };
}
