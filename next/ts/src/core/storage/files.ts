// Small file-system questions and writes shared by the readers above: `[ -f ]`, `[ -d ]`, `[ -L ]`,
// `cd -P && pwd -P`, and a write that goes through a temporary and a rename.
//
// The storage facade over core/os/files.ts: the names callers outside storage use stay here, the
// system calls live there (and take and give paths in the internal form, os/paths.ts).

import * as os from "../os/files.ts";
import { slashed as osSlashed } from "../os/paths.ts";

export { isFile, isDir, isSymlink, isReadableFile, physicalDir, readText } from "../os/files.ts";

/**
 * A path with `/` between its parts, as bash prints it and as the port compares and prints paths. On
 * Windows Node gives `C:\x\y`, and a path built there by joining with `/` would never equal it;
 * elsewhere a backslash is a character of a name, and the path is returned as it is.
 */
export const slashed: (p: string) => string = osSlashed;

/** Write through `<file>.tmp.<pid>` (or `tmp`) and a rename; false (the temporary removed) when it fails. */
export function writeViaTemp(file: string, text: string, tmp?: string): boolean {
  return os.writeViaTemp(file, text, tmp);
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

/** `sed '/^#/d;/^$/d' file`: the lines of a file without comments and empty lines; nothing when it cannot be read. */
export function readDataLines(p: string): string[] {
  const text = os.readText(p);
  if (text === undefined) return [];
  return text.split("\n").filter((l) => l !== "" && !l.startsWith("#"));
}
