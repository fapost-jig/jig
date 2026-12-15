// The files `jig housekeeping` reads and writes (scripts/lib/housekeeping.sh): its log and lock under `.ai/runtime/`, the
// trash, and the walks of a task worktree before it is removed. The one place the housekeeping port reaches the file
// system.

import {
  appendText,
  createExclusive,
  exists,
  isDir,
  isFile,
  isSymlink,
  lstatKind,
  makeDirs,
  mtimeMs,
  physicalDir,
  readBytes,
  readDirEntries,
  readText,
  removeDir,
  removeForce,
  removeTree,
  rename,
  writeFile,
} from "../os/files.ts";

export { appendText, createExclusive, exists, isDir, isFile, isSymlink, lstatKind, mtimeMs, physicalDir, readBytes, readDirEntries, readText };

/**
 * `jig_file_age_days`: whole days since `file` was changed, by the real clock (`nowMs`, against a file's mtime); 0 when
 * it cannot be read.
 */
export function fileAgeDays(file: string, nowMs: number = Date.now()): number {
  const m = mtimeMs(file);
  if (m === undefined) return 0;
  return Math.trunc((Math.floor(nowMs / 1000) - Math.floor(m / 1000)) / 86400);
}

/** `mkdir -p <p> 2>/dev/null`: false when it cannot. */
export function mkdirsOk(p: string): boolean {
  try {
    makeDirs(p);
    return true;
  } catch {
    return false;
  }
}

/** `printf '%s\n' <line> >> <file>`, the bytes of `line` as they are (latin1 in, latin1 out). */
export function appendLine(file: string, line: string): void {
  appendText(file, `${line}\n`);
}

/** `jig_claim_file`: create `<file>` only if nothing is there; true when this call created it. */
export function claim(file: string): boolean {
  return createExclusive(file);
}

/** Write `<file>` whole, quietly; false when it cannot. */
export function writeOk(file: string, text: string | Uint8Array): boolean {
  try {
    writeFile(file, text);
    return true;
  } catch {
    return false;
  }
}

/** `rm -f <file> 2>/dev/null`. */
export function removeQuiet(file: string): void {
  try {
    removeForce(file);
  } catch {
    // as `2>/dev/null || true`
  }
}

/** `rmdir <dir> 2>/dev/null`: true when it went. */
export function rmdirQuiet(dir: string): boolean {
  try {
    removeDir(dir);
    return true;
  } catch {
    return false;
  }
}

/** `rm -rf <p>`. */
export function removeAll(p: string): void {
  removeTree(p);
}

/** `mv <from> <to>`; throws when it cannot. */
export function move(from: string, to: string): void {
  rename(from, to);
}

/** The names of the entries of `dir` (none when it cannot be read). */
export function entryNames(dir: string): string[] {
  return (readDirEntries(dir) ?? []).map((e) => e.name);
}

/** A file's bytes as a latin1 string, so every byte round-trips; undefined when it cannot be read. */
export function readByteText(file: string): string | undefined {
  const b = readBytes(file);
  return b === undefined ? undefined : b.toString("latin1");
}

/** Write a latin1 string back as the bytes it holds; false when it cannot. */
export function writeByteText(file: string, text: string): boolean {
  return writeOk(file, Buffer.from(text, "latin1"));
}

/**
 * `find <dir> -name .git -prune -print`: every `.git` under `dir` (itself included), not descending into one it found,
 * and following no link, `dir` included when it is one. Paths are `dir` joined with the names.
 */
export function findDotGits(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string, name: string): void => {
    if (name === ".git") {
      out.push(p);
      return;
    }
    if (lstatKind(p) !== "dir") return;
    for (const e of readDirEntries(p) ?? []) walk(`${p}/${e.name}`, e.name);
  };
  const base = dir.slice(dir.lastIndexOf("/") + 1);
  walk(dir, base);
  return out;
}

/** `find <dir> -mindepth 1 -maxdepth 1 ! -type l -print -quit`: whether `dir` holds an entry that is not a link. */
export function holdsNonLink(dir: string): boolean {
  if (lstatKind(dir) !== "dir") return false;
  return (readDirEntries(dir) ?? []).some((e) => e.kind !== "symlink");
}

/**
 * `_task_state_set_into`'s awk, one key: the key's lines rewritten in place, or the key put before the first
 * `created_at:` line (last when there is none), and `updated_at` refreshed to `day`. No schema is loaded: the values
 * housekeeping writes (`_task_archive_build`) are its own words.
 */
export function stateWithKey(text: string, key: string, value: string, day: string): string {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const out: string[] = [];
  let done = false;
  for (const line of lines) {
    if (line.startsWith(`${key}:`)) {
      out.push(`${key}: ${value}`);
      done = true;
    } else if (!done && line.startsWith("created_at:")) {
      out.push(`${key}: ${value}`, line);
      done = true;
    } else if (line.startsWith("updated_at:")) out.push(`updated_at: ${day}`);
    else out.push(line);
  }
  if (!done) out.push(`${key}: ${value}`);
  return out.map((l) => `${l}\n`).join("");
}

/** Replace a state file through `<file>.tmp.<pid>` beside it, as `_task_archive` moves its build into place. */
export function replaceState(file: string, text: string, pid: number): void {
  const tmp = `${file}.tmp.${pid}`;
  writeFile(tmp, text);
  rename(tmp, file);
}
