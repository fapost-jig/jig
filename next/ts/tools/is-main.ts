// Whether a tool is the script node was started with, for the guard at its end.

import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Whether the module at `url` (`import.meta.url`) is the one node was started with: compared by real path, since node
 * resolves a link in the module's address and argv keeps it.
 */
export function isMain(url: string): boolean {
  const started = process.argv[1];
  if (started === undefined) return false;
  try {
    return fs.realpathSync(started) === fs.realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
