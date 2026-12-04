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
