// Shared by the receipt files of the old kind — task-receipt-since-review, task-receipt-author and task-review-tree (.test.ts;
// moved from tests/task.t.sh, task bash-tests-to-ts-3): a project whose knowledge is committed and a T2 task reviewed once, made
// through the CLI. The pure helpers (the receipt file, the base's moves) live in receipt-kit.ts, which the new kind uses, and are
// re-exported here.

import { ackContext, git, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { commitConvention, commitGlobals } from "./receipt-kit.ts";

export { RECEIPT, WORK_CONVENTION, append, baseMoves, commitConvention, commitGlobals, receiptKey, receiptText } from "./receipt-kit.ts";

export interface ReviewedOpts {
  /** Commit the convention for work.txt before the task starts. */
  readonly convention?: boolean;
  /** Write the first review receipt (default true). */
  readonly receipt?: boolean;
  /** The task's class (default T2). */
  readonly cls?: string;
}

/**
 * `_since_review_setup`: a clean project with its global knowledge, T-1 filed and started on its branch, work.txt and
 * steady.txt committed on it and, unless `receipt` is false, a review receipt over that.
 */
export async function reviewed(t: TestCtx, o: ReviewedOpts = {}): Promise<string> {
  const dir = taskProject(t);
  commitGlobals(dir);
  if (o.convention === true) commitConvention(dir);
  await ok(dir, ["task", "new", "T-1", "--class", o.cls ?? "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "work.txt", "one\n");
  writeFile(dir, "steady.txt", "keep\n");
  git(dir, "add", "work.txt", "steady.txt");
  git(dir, "commit", "-q", "-m", "task work");
  await ackContext(dir, "T-1");
  if (o.receipt !== false) await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  return dir;
}
