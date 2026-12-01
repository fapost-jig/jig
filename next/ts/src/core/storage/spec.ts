// The files of `jig spec` (scripts/lib/spec.sh): the specs under `.ai/specs/`, the idea drafts, the
// templates and the trash. The storage facade over core/os/files.ts for core/spec/.
//
// A file's content is handed out as a byte string (latin1: one character per byte), because bash reads
// these files in the C locale, byte by byte, and a file a person wrote may hold bytes that are not UTF-8.
// Paths stay in the internal form (os/paths.ts).

import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { sortBytes } from "./bytes.ts";

export { isDir, isFile, isSymlink, exists, isReadableFile, createExclusive, physicalDir } from "../os/files.ts";

/** The bytes of a file as a byte string, or undefined when it cannot be read. */
export function readByteString(p: string): string | undefined {
  const b = os.readBytes(p);
  return b === undefined ? undefined : b.toString("latin1");
}

/** Write a byte string as its bytes; false when it cannot. */
export function writeByteString(p: string, text: string): boolean {
  try {
    os.writeBytes(p, Buffer.from(text, "latin1"));
    return true;
  } catch {
    return false;
  }
}

/**
 * `awk ... > <tmp>` then `mv <tmp> <file>`: the byte string written to the temporary and renamed over `file`; the
 * temporary is removed when either step fails.
 */
export function replaceByteString(file: string, text: string, tmp: string): boolean {
  if (writeByteString(tmp, text) && move(tmp, file)) return true;
  removeQuiet(tmp);
  return false;
}

/** `cp <from> <to>`: the bytes copied; false when either side fails. */
export function copyFile(from: string, to: string): boolean {
  const b = os.readBytes(from);
  if (b === undefined) return false;
  try {
    os.writeBytes(to, b);
    return true;
  } catch {
    return false;
  }
}

/**
 * The names a `"$dir"/*\/` glob gives in the C locale: the entries that are directories (a link to one
 * included), without a leading dot, in byte order.
 */
export function subdirNames(dir: string): string[] {
  const names = os.readDir(dir);
  if (names === undefined) return [];
  return sortBytes(names.filter((n) => !n.startsWith(".") && os.isDir(paths.join(dir, n))));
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

/** `mkdir` without `-p`; false when something is there or it cannot. */
export function makeDir(p: string): boolean {
  try {
    os.makeDir(p);
    return true;
  } catch {
    return false;
  }
}

/** `mv`; false when it fails. */
export function move(from: string, to: string): boolean {
  try {
    os.rename(from, to);
    return true;
  } catch {
    return false;
  }
}

/** `rm -f`, quiet. */
export function removeQuiet(p: string): void {
  try {
    os.removeForce(p);
  } catch {
    // nothing to do
  }
}

/** `rmdir`, quiet: refuses a directory that holds anything. */
export function removeEmptyDir(p: string): void {
  try {
    os.removeDir(p);
  } catch {
    // nothing to do
  }
}

/** A file's mtime in whole seconds, or undefined. */
export function mtimeSeconds(p: string): number | undefined {
  const ms = os.mtimeMs(p);
  return ms === undefined ? undefined : Math.floor(ms / 1000);
}

/** `[ -s p ]`: a file that exists and is not empty. */
export function nonEmptyFile(p: string): boolean {
  const b = os.readHead(p, 1);
  return b !== undefined && b.length > 0;
}
