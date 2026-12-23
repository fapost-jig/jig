// What `jig init` reads and writes in the file system: the framework source it installs from, and the files, links and
// manifest it places in the project. The storage facade over core/os/files.ts for the install port; paths are in the
// internal form.

import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "./bytes.ts";

export const isFile = os.isFile;
export const isDir = os.isDir;
export const isSymlink = os.isSymlink;
export const exists = os.exists;
export const readText = os.readText;
export const readBytes = os.readBytes;
export const readLink = os.readLink;
export const sameFile = os.sameFile;
export const physicalDir = os.physicalDir;
export const realPath = os.realPath;
export const makeDirs = os.makeDirs;
export const copyFile = os.copyFile;
export const makeSymlink = os.makeSymlink;
export const appendText = os.appendText;
export const writeFile = os.writeFile;
export const replaceFile = os.replaceFile;
export const writeViaTemp = os.writeViaTemp;
export const renameRetrying = os.renameRetrying;
export const removeForce = os.removeForce;
export const removeTree = os.removeTree;
export const hardLink = os.hardLink;
export const fileMode = os.fileMode;
export const createExclusive = os.createExclusive;
export const isExecutableFile = os.isExecutableFile;
export const makeTempFile = os.makeTempFile;
export const copyTree = os.copyTree;

/** `cmp -s a b`: both files can be read and hold the same bytes. */
export function sameBytes(a: string, b: string): boolean {
  const x = os.readBytes(a);
  const y = os.readBytes(b);
  return x !== undefined && y !== undefined && x.equals(y);
}

/**
 * `cd <dir> && find . -type f | sed 's|^\./||'`: the regular files below `dir`, relative to it, in the order `find` walks
 * them — each directory's entries as the file system hands them out, a subdirectory entered where it is met. A link is
 * neither followed nor listed.
 */
export function filesInFindOrder(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const here = rel === "" ? dir : `${dir}/${rel}`;
    for (const e of os.readDirRaw(here) ?? []) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.kind === "file") out.push(r);
      else if (e.kind === "dir") walk(r);
    }
  };
  walk("");
  return out;
}

/** `"<dir>"/*\/`: the directories in `dir` (a link to one included), not hidden, sorted by bytes as the C locale globs. */
export function subdirs(dir: string): string[] {
  const names = (os.readDir(dir) ?? []).filter((n) => !n.startsWith(".") && os.isDir(`${dir}/${n}`));
  return names.sort(byteCompare);
}

/** `[ -z "$(find <dir> -mindepth 1 -print -quit)" ]`: the directory holds nothing at all. */
export function isEmptyDir(dir: string): boolean {
  return (os.readDir(dir) ?? []).length === 0;
}

/**
 * `jig_link_detect` asking for `symlink`: whether a symbolic link to a directory can be made here, tried in a directory of
 * its own under the machine's temporary directory and removed with it.
 */
export function symlinksWork(tmpdir: string): boolean {
  const dir = os.makeTempDir(`${tmpdir}/jig-link-probe.`);
  if (dir === undefined) return false;
  try {
    os.makeDir(`${dir}/target`);
    os.makeSymlink(`${dir}/target`, `${dir}/symlink`);
    return os.isSymlink(`${dir}/symlink`);
  } catch {
    return false;
  } finally {
    os.removeTree(dir);
  }
}

/** `cd <p> && pwd`: the directory named logically, `..` and `.` folded by their text; undefined when it is no directory. */
export function logicalDir(base: string, p: string): string | undefined {
  const abs = paths.resolve(base, p);
  return os.isDir(abs) ? abs : undefined;
}

/** `mktemp -d <prefix>XXXXXX`; undefined when it cannot. */
export const makeTempDir = os.makeTempDir;
/** `mv -f`: a rename over the destination. */
export const rename = os.rename;
/** The names in a directory, unsorted; undefined when it cannot be read. */
export const readDir = os.readDir;
