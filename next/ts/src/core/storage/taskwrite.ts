// The file-system steps the writes of a task's lifecycle take (`jig task new`, `set`, `abandon`, `archive`,
// `unarchive`): a directory made without `-p` as the refusal of an id filed twice, the claim on a state file, a whole
// file put in place through a temporary beside it. The storage facade over core/os/files.ts for core/task/.

import * as os from "../os/files.ts";
import { hostPlatform } from "../os/paths.ts";

export { exists, isDir, isFile, isReadableFile, isSymlink, physicalDir, readBytes, readText } from "../os/files.ts";

/** `mkdir` without `-p`: true when this call made the directory. */
export function makeDirOnce(p: string): boolean {
  try {
    os.makeDir(p);
    return true;
  } catch {
    return false;
  }
}

/** `mkdir -p`; false when it cannot. */
export function makeDirsOk(p: string): boolean {
  try {
    os.makeDirs(p);
    return true;
  } catch {
    return false;
  }
}

/** `jig_claim_file`: create `file`, empty, only if nothing is there; true when this call created it. */
export function claimFile(file: string): boolean {
  return os.createExclusive(file);
}

/** Write `data` to `tmp`, then rename it over `file`; throws (the temporary removed) when it cannot. */
export function putFile(file: string, data: string | Uint8Array, tmp: string): void {
  os.replaceFile(file, data, tmp);
}

/** `rm -f`, never failing. */
export function removeQuietly(p: string): void {
  try {
    os.removeForce(p);
  } catch {
    // nothing to do
  }
}

/** Write a whole file in place (a temporary a later rename moves); throws what the write throws. */
export function writeWhole(file: string, data: string | Uint8Array): void {
  os.writeFile(file, data);
}

/** `mv <tmp> <file>`, retried on Windows while another process holds the file; throws when it cannot. */
export function moveInto(tmp: string, file: string): void {
  os.renameWithRetry(tmp, file, { rename: os.rename, platform: hostPlatform(), sleep: os.sleepMs });
}

// --- `task merge` and `task start --worktree` ------------------------------------------------------------------------

export type { DirEntry } from "../os/files.ts";

/** The entries of a directory with their own kinds (a link is "symlink"); undefined when it cannot be read. */
export function dirEntries(p: string): os.DirEntry[] | undefined {
  return os.readDirEntries(p);
}

/** `cp src dest`: the mode the source's less the umask; false when it cannot. */
export function copyPlain(src: string, dest: string): boolean {
  try {
    os.copyFile(src, dest, false);
    return true;
  } catch {
    return false;
  }
}

/** `rmdir`, never failing: an empty directory goes, anything else stays. */
export function removeEmptyDirQuietly(p: string): void {
  try {
    os.removeDir(p);
  } catch {
    // not empty, or not there
  }
}

/** `jig_link_detect`: the kind of directory link this machine makes, probed once per process under `tmpdir`. */
let linkKindSeen: "symlink" | "junction" | "none" | undefined;
export function dirLinkKind(tmpdir: string): "symlink" | "junction" | "none" {
  if (linkKindSeen === undefined) linkKindSeen = os.linkKind(tmpdir);
  return linkKindSeen;
}

/** `jig_link_dir <target> <link>`: a link of the detected kind; false when none could be made or it reads as no link. */
export function linkDir(tmpdir: string, target: string, link: string): boolean {
  const kind = dirLinkKind(tmpdir);
  if (kind === "none") return false;
  try {
    if (kind === "symlink") os.makeSymlink(target, link, "dir");
    else os.makeJunction(target, link);
  } catch {
    return false;
  }
  return os.isSymlink(link);
}

// --- the carry into a task worktree (core/task/bootstrap.ts) ----------------------------------------------------------

export { copyKind, inodeOf, lstatKind } from "../os/files.ts";

/** `[ -e p ] || [ -L p ]`: something is at `p`, a dangling link included. */
export function lexists(p: string): boolean {
  return os.lstatKind(p) !== undefined;
}

/** `cp -a src dest` (os/files.ts copyTree); false when the copy failed. */
export function copyTreeOk(src: string, dest: string): boolean {
  try {
    os.copyTree(src, dest);
    return true;
  } catch {
    return false;
  }
}

/** `mv from to` within one file system; false when it failed. */
export function renameOk(from: string, to: string): boolean {
  try {
    os.rename(from, to);
    return true;
  } catch {
    return false;
  }
}

/** `rm -rf p`, quiet. */
export function removeTreeQuietly(p: string): void {
  os.removeTree(p);
}

/** `mktemp -d <prefix>XXXXXX`: a new directory, or undefined when none could be made. */
export function makeTempDirQuietly(prefix: string): string | undefined {
  return os.makeTempDir(prefix);
}

/** The entries of a directory in the order the file system hands them out (`find -mindepth 1 -maxdepth 1`); undefined when unreadable. */
export function dirEntriesRaw(p: string): os.DirEntry[] | undefined {
  return os.readDirRaw(p);
}

/** `ln -s target link`, the target's text as it is; false when no link could be made or what was made reads as none. */
export function symlinkOk(target: string, link: string, kind: "file" | "dir"): boolean {
  try {
    os.makeSymlink(target, link, kind);
  } catch {
    return false;
  }
  return os.isSymlink(link);
}

/** `cmp -s a b`: both are readable and hold the same bytes. */
export function sameBytes(a: string, b: string): boolean {
  const x = os.readBytes(a);
  const y = os.readBytes(b);
  return x !== undefined && y !== undefined && x.equals(y);
}
