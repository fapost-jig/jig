// The files of a write in Jig's own tree (scripts/lib/owntree.sh; adr-20261104-a-write-goes-in-jigs-own-tree): the
// records under `ot_records_dir`, the clone's lock beside them, the account remembered for gh, what git leaves of a
// removed tree, and the temporary files a ship hands to the forge. Only file-system work: what the records mean is
// core/owntree's.

import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot, oddCommon } from "./revision.ts";

/** `ot_records_dir`: the records and the lock, in the clone's main checkout, or under an odd git common directory. */
export function recordsDir(root: string): string {
  const common = oddCommon(root);
  if (common !== undefined) return paths.join(common, "jig", "writes");
  return paths.join(cloneRoot(root), ".ai", "runtime", "writes");
}

/** The names of the regular files in the records' directory, in glob (byte) order; none when it is missing. */
export function recordNames(dir: string): string[] {
  const entries = os.readDirEntries(dir);
  if (entries === undefined) return [];
  const names: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    if (os.isFile(paths.join(dir, e.name))) names.push(e.name);
  }
  return names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** A record's text as bytes read one to one, or undefined when it is not a readable file. */
export function readRecordText(file: string): string | undefined {
  if (!os.isFile(file)) return undefined;
  const b = os.readBytes(file);
  return b === undefined ? undefined : b.toString("latin1");
}

/**
 * Write a record whole: through `.tmp.<name>.<pid>` beside it (a dotfile, which the glob of the records never reads)
 * and a rename. Throws what the system throws; the temporary is removed first.
 */
export function writeRecordText(file: string, text: string, pid: number): void {
  const dir = paths.dirname(file);
  os.makeDirs(dir);
  const tmp = paths.join(dir, `.tmp.${paths.basename(file)}.${pid}`);
  os.replaceFile(file, Buffer.from(text, "latin1"), tmp);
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

/** `[ -d p ]`. */
export function isDir(p: string): boolean {
  return os.isDir(p);
}

/** `[ -f p ]`. */
export function isFile(p: string): boolean {
  return os.isFile(p);
}

/** `[ -e p ]`, a dangling link included. */
export function exists(p: string): boolean {
  return os.exists(p) || os.isSymlink(p);
}

/** jig_claim_file: create `file`, empty, only if nothing is there. */
export function claimFile(file: string): boolean {
  return os.createExclusive(file);
}

/** `printf ... > file`, best effort. */
export function writeTextOk(file: string, text: string): boolean {
  try {
    os.writeFile(file, text);
    return true;
  } catch {
    return false;
  }
}

/** The lines of a small text file, or undefined when it cannot be read. */
export function readLines(file: string): string[] | undefined {
  const t = os.readText(file);
  if (t === undefined) return undefined;
  const lines = t.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** jig_file_mtime: seconds since the epoch, or undefined. */
export function mtimeSeconds(file: string): number | undefined {
  const ms = os.mtimeMs(file);
  return ms === undefined ? undefined : Math.floor(ms / 1000);
}

/** The size of a file, or undefined. */
export function sizeOf(file: string): number | undefined {
  return os.fileSize(file);
}

/** `rm -f`, never throwing. */
export function removeFile(file: string): void {
  try {
    os.removeForce(file);
  } catch {
    // best effort, as `rm -f ... 2>/dev/null || true`
  }
}

/** `rmdir`, never throwing; true when it removed the directory. */
export function removeEmptyDir(dir: string): boolean {
  try {
    os.removeDir(dir);
    return true;
  } catch {
    return false;
  }
}

/** The names `<dir>/<prefix>*` that exist, as a glob gives them. */
export function globNames(dir: string, prefix: string): string[] {
  const names = os.readDir(dir);
  if (names === undefined) return [];
  return names.filter((n) => n.startsWith(prefix)).sort();
}

/**
 * jig_worktree_leftover: what `git worktree remove` left on Windows once git no longer has the tree — links, never
 * what they point at, then empty directories, deepest first. False when anything else remains.
 */
export function clearLeftover(path: string): boolean {
  const walk = (dir: string): void => {
    const entries = os.readDirEntries(dir);
    if (entries === undefined) return;
    for (const e of entries) {
      const p = paths.join(dir, e.name);
      if (e.kind === "symlink") {
        try {
          os.unlink(p);
        } catch {
          removeEmptyDir(p);
        }
      } else if (e.kind === "dir") {
        walk(p);
      }
    }
  };
  if (os.isSymlink(path)) {
    removeFile(path);
  } else {
    walk(path);
    const rmdirs = (dir: string): void => {
      const entries = os.readDirEntries(dir);
      if (entries === undefined) return;
      for (const e of entries) if (e.kind === "dir") rmdirs(paths.join(dir, e.name));
      removeEmptyDir(dir);
    };
    rmdirs(path);
  }
  return !exists(path);
}

/** `cd -P <p> && pwd -P`. */
export function physicalDir(p: string): string | undefined {
  return os.physicalDir(p);
}

/** Every `FETCH_HEAD` of the clone whose common git directory is `common`: its own and each worktree's. */
export function fetchHeads(common: string): string[] {
  const out = [paths.join(common, "FETCH_HEAD")];
  const wt = paths.join(common, "worktrees");
  for (const n of (os.readDir(wt) ?? []).sort()) out.push(paths.join(wt, n, "FETCH_HEAD"));
  return out;
}

/** The account gh is remembered to use for this clone: `<clone root>/.ai/runtime/gh-account`. */
export function ghMemoFile(root: string): string {
  return paths.join(cloneRoot(root), ".ai", "runtime", "gh-account");
}

/** `_jig_gh_memo_write`: one line, written through `<file>.<pid>`; best effort. */
export function writeGhMemo(file: string, line: string, pid: number): void {
  if (!makeDirsOk(paths.dirname(file))) return;
  const tmp = `${file}.${pid}`;
  try {
    os.writeFile(tmp, line);
    os.rename(tmp, file);
  } catch {
    removeFile(tmp);
  }
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `mktemp <dir>/<prefix>.XXXXXX`: a new empty file of that shape; throws when none can be made. */
export function makeTemp(dir: string, prefix: string): string {
  for (let i = 0; i < 100; i++) {
    let s = "";
    for (let k = 0; k < 6; k++) s += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    const p = paths.join(dir, `${prefix}.${s}`);
    if (os.createExclusive(p)) return p;
  }
  throw new Error(`mktemp: cannot create a temporary file in ${dir}`);
}

/** Write text to a file, throwing what the system throws. */
export function writeText(file: string, text: string): void {
  os.writeFile(file, text);
}
