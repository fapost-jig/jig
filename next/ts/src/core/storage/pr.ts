// The files of `jig pr` (scripts/lib/pr.sh): a fetched pull request's record, draft and review state under its state
// directory, and what the worktree beside the repository is. The one place the pr port reaches the file system.

import { exists, isDir, isFile, lstatKind, makeDirs, physicalDir, readDirEntries, readText, removeDir, removeForce, removeTree, writeViaTemp } from "../os/files.ts";
import { ownPid } from "../exec.ts";

export { exists, isDir, isFile, physicalDir, readText, readDirEntries };

/** `_pr_record_get <file> <key>`: the value of the first `<key>: ` line; empty when there is none or no file. */
export function recordGet(file: string, key: string): string {
  const t = readText(file);
  if (t === undefined) return "";
  const lines = t.split("\n");
  // `while read || [ -n "$line" ]`: a last line without its newline still counts; the empty piece after a final newline does not.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith(`${key}: `)) return line.slice(key.length + 2);
  }
  return "";
}

/** `_pr_write <file> <content>`: atomically, through `<file>.tmp.<pid>` beside it; throws when it cannot. */
export function writeAtomic(file: string, content: string | Uint8Array): void {
  if (!writeViaTemp(file, content, `${file}.tmp.${ownPid()}`)) throw new Error(`cannot write ${file}`);
}

/** `mkdir -p`; throws when it cannot. */
export function mkdirs(p: string): void {
  makeDirs(p);
}

/** `rm -f <file>`. */
export function removeFile(p: string): void {
  removeForce(p);
}

/** `rm -rf <dir>`. */
export function removeAll(p: string): void {
  removeTree(p);
}

// --- fetch, list and cleanup (slice "fetch") -------------------------------------------

/** `rmdir <dir> 2>/dev/null`: true when it removed the directory, false when it holds anything or is not there. */
export function removeDirIfEmpty(p: string): boolean {
  try {
    removeDir(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * `jig_worktree_leftover <path>`: what `git worktree remove` leaves behind on Windows — links (never what they point
 * at), then empty directories, deepest first; true when nothing remains at <path>.
 */
export function worktreeLeftover(path: string): boolean {
  const links: string[] = [];
  const dirs: string[] = [];
  const walk = (p: string): void => {
    const kind = lstatKind(p);
    if (kind === "symlink") {
      links.push(p);
      return;
    }
    if (kind !== "dir") return;
    dirs.push(p);
    for (const e of readDirEntries(p) ?? []) walk(`${p}/${e.name}`);
  };
  walk(path);
  for (const l of links) {
    // `rm -f "$entry" 2>/dev/null || rmdir "$entry" 2>/dev/null || true`
    try {
      removeForce(l);
    } catch {
      removeDirIfEmpty(l);
    }
  }
  // `find -depth -type d -exec rmdir {} \;`: children before their parent.
  for (const d of dirs.reverse()) removeDirIfEmpty(d);
  return !exists(path);
}
