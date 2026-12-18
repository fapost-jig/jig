// Shared by task-receipt.test.ts and task-receipt-since-review.test.ts (moved from tests/task.t.sh, task bash-tests-to-ts-3):
// a project whose knowledge is committed, a T2 task reviewed once, and the moves of the base a review is read against.

import fs from "node:fs";
import path from "node:path";
import { ackContext, git, ok, readFile, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

export const RECEIPT = ".ai/workspace/tasks/T-1/receipt";

/** The convention the review resolves for `work.txt` (`_task_receipt_commit_work_convention`). */
export const WORK_CONVENTION = `---
id: rule-work
type: convention
status: accepted
paths:
  - work.txt
summary: Work files follow this.
---
# Work files
v1
`;

/** The three global documents, which resolve for any file, committed on the base. */
export function commitGlobals(dir: string): void {
  for (const name of ["GLOSSARY", "ARCHITECTURE", "RULES"]) writeFile(dir, `.ai/knowledge/${name}.md`, `# ${name}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "global knowledge");
}

/** `_task_receipt_commit_work_convention`. */
export function commitConvention(dir: string): void {
  writeFile(dir, ".ai/knowledge/rule-work.md", WORK_CONVENTION);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a convention for work.txt");
}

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

/** Run `change` on the base, commit what it changed and merge the base into task/T-1: another task's work arriving. */
export function baseMoves(dir: string, change: () => void, message = "the base moves"): void {
  git(dir, "checkout", "-q", "main");
  change();
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-edit", "main");
}

export const append = (dir: string, rel: string, text: string): void => fs.appendFileSync(path.join(dir, rel), text);

export const receiptText = (dir: string): string => readFile(dir, RECEIPT);

/** The value of `key` in the receipt. */
export function receiptKey(dir: string, key: string): string | undefined {
  const line = receiptText(dir)
    .split("\n")
    .find((l) => l.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim();
}
