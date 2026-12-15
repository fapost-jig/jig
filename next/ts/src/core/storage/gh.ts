// The memo of the GitHub account of a clone (jig_gh_memo_file, _jig_gh_memo_write in scripts/lib/common.sh): one line,
// `<origin url><TAB><login><TAB><how>`, never a token, in the clone's main checkout so that a task worktree finds
// what its clone already knows.

import { paths } from "../os/paths.ts";
import { isFile, makeDirs, readText, writeViaTemp } from "./files.ts";
import { cloneRoot } from "./revision.ts";

/** `jig_gh_memo_file`: `<main checkout>/.ai/runtime/gh-account`. */
export function ghMemoFile(root: string): string {
  return paths.join(cloneRoot(root), ".ai", "runtime", "gh-account");
}

/** The first line of the memo, or undefined when there is no memo (`[ -f ]`) or it cannot be read. */
export function readGhMemo(root: string): string | undefined {
  const file = ghMemoFile(root);
  if (!isFile(file)) return undefined;
  const text = readText(file);
  return text === undefined ? undefined : (text.split("\n", 1)[0] as string);
}

/** `_jig_gh_memo_write`: a failed write is silent (the account is found again next time). */
export function writeGhMemo(root: string, line: string): void {
  const file = ghMemoFile(root);
  if (!makeDirs(paths.dirname(file))) return;
  writeViaTemp(file, `${line}\n`);
}
