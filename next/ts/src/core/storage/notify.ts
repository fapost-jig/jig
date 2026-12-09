// The files of a Telegram send (scripts/lib/notify.sh): the message text and curl's answer while it is read, the
// `notify` record of the latest send beside a task's or a phase run's workspace, and the local settings file
// `notify setup` writes the token into.

import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";

export { readText, isDir, isFile, isExecutableFile, realPath } from "../os/files.ts";

/** `mktemp <dir>/<name>.XXXXXX`. */
export function tempFileIn(dir: string, name: string): string | undefined {
  return os.makeTempFile(paths.join(dir, `${name}.`));
}

/** `mktemp -d <parent>/<name>.XXXXXX`. */
export function tempDirIn(parent: string, name: string): string | undefined {
  return os.makeTempDir(paths.join(parent, `${name}.`));
}

export function writeText(file: string, text: string | Uint8Array): boolean {
  try {
    os.writeFile(file, text);
    return true;
  } catch {
    return false;
  }
}

/** `rm -f`, quiet. */
export function removeQuiet(file: string): void {
  try {
    os.removeForce(file);
  } catch {
    // as `rm -f ... 2>/dev/null`
  }
}

export function removeTree(dir: string): void {
  os.removeTree(dir);
}

/** `mkdir -p`; false when it cannot. */
export function ensureDir(dir: string): boolean {
  try {
    os.makeDirs(dir);
    return true;
  } catch {
    return false;
  }
}

/** `<dir>/notify`, one line, replaced by `mv` from `<dir>/notify.tmp.XXXXXX` (_notify_record_in). */
export function writeRecord(dir: string, line: string): void {
  if (!os.isDir(dir)) return;
  const tmp = tempFileIn(dir, "notify.tmp");
  if (tmp === undefined) return;
  try {
    os.writeFile(tmp, line);
    os.rename(tmp, paths.join(dir, "notify"));
  } catch {
    os.removeForce(tmp);
  }
}

/** The names of the directories in `dir`, unsorted; none when it cannot be read. */
export function subdirs(dir: string): string[] {
  return (os.readDirEntries(dir) ?? []).filter((e) => e.kind === "dir").map((e) => e.name);
}

/**
 * `_notify_write_local`: `file` replaced in one rename by `text`, written mode 600 (the file holds a secret). False when it
 * could not be written.
 */
export function writeSecretFile(file: string, text: string): boolean {
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    os.removeForce(tmp);
    const made = os.makeTempFile(`${tmp}.`);
    if (made === undefined) return false;
    os.writeFile(made, text);
    os.changeMode(made, 0o600);
    os.rename(made, file);
    return true;
  } catch {
    return false;
  }
}
