// What `jig verify` reads and writes in the file system: profile directories and their files, the install manifest,
// the temporary files of a run, and the walk `find -path` makes for a `detect` glob. The storage facade over
// core/os/files.ts for the verify port; paths are in the internal form.

import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";

export const isFile = os.isFile;
export const isDir = os.isDir;
export const isSymlink = os.isSymlink;
export const readText = os.readText;
export const readBytes = os.readBytes;
/** `touch` a file that is there; false when it cannot. */
export const touchExisting = os.touchExisting;
/** Append to a file that is there, never making one; false when it cannot. */
export const appendExisting = os.appendExisting;
export const isExecutableFile = os.isExecutableFile;

/** `cd -P <p> && pwd -P`: the physical path of a directory, or undefined when it cannot be entered. */
export const physicalDir = os.physicalDir;

/** The names in a directory with their kinds; empty when it cannot be read. */
export function dirEntries(p: string): os.DirEntry[] {
  return os.readDirEntries(p) ?? [];
}

/**
 * The entries of a directory in the order `find` walks them: as the file system hands them out, not sorted (Node's
 * `readdir` sorts by name, which matches `find` on APFS and not on ext4); empty when it cannot be read.
 */
export function dirEntriesInFindOrder(p: string): os.DirEntry[] {
  return os.readDirRaw(p) ?? [];
}

/**
 * `find <dir> -type f`: the regular files below `dir` (a link is not followed, and a link to a file is not one), as paths
 * relative to it, sorted by name at each level.
 */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const here = rel === "" ? dir : `${dir}/${rel}`;
    const entries = [...dirEntries(here)].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.kind === "dir") walk(r);
      else if (e.kind === "file") out.push(r);
    }
  };
  walk("");
  return out;
}

/** `cmp -s a b`: both files can be read and hold the same bytes. */
export function sameBytes(a: string, b: string): boolean {
  const x = os.readBytes(a);
  const y = os.readBytes(b);
  return x !== undefined && y !== undefined && x.equals(y);
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `mktemp <dir>/<prefix>.XXXXXX`: an empty file made for this run; undefined when none can be made. */
export function makeTempFile(dir: string, prefix: string): string | undefined {
  for (let attempt = 0; attempt < 100; attempt++) {
    let suffix = "";
    for (let i = 0; i < 6; i++) suffix += LETTERS[Math.floor(Math.random() * LETTERS.length)] as string;
    const file = `${dir}/${prefix}.${suffix}`;
    if (os.createExclusive(file)) return file;
  }
  return undefined;
}

/** A temporary file in `dir` (`<prefix>.XXXXXX`) holding `text`, or undefined when it cannot be made or written (nothing is left). */
export function makeTempText(dir: string, prefix: string, text: string): string | undefined {
  const file = makeTempFile(dir, prefix);
  if (file === undefined) return undefined;
  if (writeText(file, text)) return file;
  removeFile(file);
  return undefined;
}

/** Write `text` to a file, creating or emptying it; false when it cannot. */
export function writeText(p: string, text: string): boolean {
  try {
    os.writeFile(p, text);
    return true;
  } catch {
    return false;
  }
}

/** `rm -f`, quietly. */
export function removeFile(p: string): void {
  try {
    os.removeForce(p);
  } catch {
    // a temporary that cannot be removed is clutter, not a failure of the run
  }
}

/** `cp -p <src> <dest>`; false when it cannot. */
export function copyFile(src: string, dest: string): boolean {
  try {
    os.copyFile(src, dest, true);
    return true;
  } catch {
    return false;
  }
}

/** `mkdir -p`; false when it cannot. */
export function makeDirs(p: string): boolean {
  try {
    os.makeDirs(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `find <root> ( -path <root>/.git -o -name <prune>... ) -prune -o -path <pattern> -print -quit` prints a path:
 * a walk of the tree that does not enter the top `.git` or a directory named in `prune` (at any depth), does not follow
 * links, and asks `match` of every other path, a link and a directory included. `root` itself is not asked.
 */
export function findPath(root: string, prune: readonly string[], match: (path: string) => boolean): boolean {
  const walk = (dir: string): boolean => {
    for (const e of dirEntries(dir)) {
      const p = `${dir}/${e.name}`;
      if (p === `${root}/.git` || prune.includes(e.name)) continue;
      if (match(p)) return true;
      if (e.kind === "dir" && walk(p)) return true;
    }
    return false;
  };
  return walk(root);
}

/** The directory part and the last name of a path, as `dirname` and `basename` give them. */
export function splitPath(p: string): { dir: string; base: string } {
  return { dir: paths.dirname(p), base: paths.basename(p) };
}
export { subdirs } from "./install.ts";

/** The file's mtime in milliseconds; undefined when it cannot be read. */
export const mtimeMs = os.mtimeMs;

/** Create an empty file only if nothing is there (O_EXCL): true when this call created it — a claim. */
export const createExclusive = os.createExclusive;

/** `rmdir`, quietly: it refuses a directory that is not empty, which is the point. */
export function removeEmptyDir(p: string): void {
  try {
    os.removeDir(p);
  } catch {
    // not empty, or gone: either way nothing more is removed
  }
}
