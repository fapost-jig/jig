// The one place the port touches the file system: the only importer of node:fs
// (test/architecture.test.ts holds that), and only core/storage/** and core/os/** import this module.
//
// Every function takes and returns paths in the internal form (see paths.ts) and converts at the
// edge. The primitives map one to one onto the fs calls the port makes, with the same semantics:
// the ones that "ask" (isFile, readText, ...) answer false/undefined when the call fails, the ones
// that "do" (makeDirs, unlink, rename, ...) throw what fs throws, so a caller keeps its own
// try/catch and its own order of steps (the revision's claims and locks depend on both).

import fs from "node:fs";
import { hostPlatform, paths } from "./paths.ts";
import { moved } from "./generation.ts";
import type { Platform } from "./paths.ts";

const toOs = (p: string): string => paths.toOs(p);

// --- questions -----------------------------------------------------------------

/** `[ -f p ]`: a regular file, a link to one included. */
export function isFile(p: string): boolean {
  try {
    return fs.statSync(toOs(p)).isFile();
  } catch {
    return false;
  }
}

/** `[ -d p ]`. */
export function isDir(p: string): boolean {
  try {
    return fs.statSync(toOs(p)).isDirectory();
  } catch {
    return false;
  }
}

/** `[ -L p ]`. */
export function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(toOs(p)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** What `p` itself is, a link not followed (`lstat`); undefined when nothing is there. */
export function lstatKind(p: string): EntryKind | undefined {
  try {
    const st = fs.lstatSync(toOs(p));
    return st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return undefined;
  }
}

/** `[ -f p ] && [ -r p ]`. */
export function isReadableFile(p: string): boolean {
  try {
    const o = toOs(p);
    if (!fs.statSync(o).isFile()) return false;
    fs.accessSync(o, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** True when `p` is there and this user may not write it. A missing file, or a failure that says nothing about rights, is false. */
export function writeDenied(p: string): boolean {
  try {
    fs.accessSync(toOs(p), fs.constants.W_OK);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM" || code === "EROFS";
  }
}

/** `[ -f p ] && [ -x p ]`. */
export function isExecutableFile(p: string): boolean {
  try {
    const o = toOs(p);
    if (!fs.statSync(o).isFile()) return false;
    fs.accessSync(o, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether git would start the hook file `p` (what `git rev-parse --git-path hooks/<name>` names). POSIX: an executable file.
 * Windows has no executable bit (`access` answers X_OK as F_OK): Git for Windows takes `p` when it exists, else `<p>.exe`,
 * and can start `p` only by its `#!` line or as a program (`MZ`).
 */
export function gitRunsHook(p: string, platform: Platform = hostPlatform()): boolean {
  if (platform !== "win32") return isExecutableFile(p);
  if (!exists(p)) return isFile(`${p}.exe`);
  const head = readHead(p, 2)?.toString("latin1");
  return head === "#!" || head === "MZ";
}

/** `[ -e p ]` (a link is followed). */
export function exists(p: string): boolean {
  return fs.existsSync(toOs(p));
}

/** `stat -c %h`: how many names the file (a link followed) has, or undefined when it cannot be asked. */
export function linkCount(p: string): number | undefined {
  try {
    return fs.statSync(toOs(p)).nlink;
  } catch {
    return undefined;
  }
}

/** The mtime of a file in milliseconds, or undefined. */
export function mtimeMs(p: string): number | undefined {
  try {
    return fs.statSync(toOs(p)).mtimeMs;
  } catch {
    return undefined;
  }
}

// --- reading -------------------------------------------------------------------

/** The text of a file; throws what `readFileSync` throws (a caller may tell ENOENT from EACCES). */
export function readFile(p: string): string {
  return fs.readFileSync(toOs(p), "utf8");
}

/** The text of a file, or undefined when it cannot be read. */
export function readText(p: string): string | undefined {
  try {
    return fs.readFileSync(toOs(p), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * `readText` for a caller to whom "not there" and "not read" are two answers: undefined when there is no such file, a throw
 * when there is one, or may be one, that cannot be read.
 */
export function readTextIfThere(p: string): string | undefined {
  try {
    return fs.readFileSync(toOs(p), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw e;
  }
}

/** The size of what `stat` finds at `p`, undefined when there is nothing there; any other failure of the `stat` is a throw. */
export function statIfThere(p: string): number | undefined {
  try {
    return fs.statSync(toOs(p)).size;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw e;
  }
}

/** The bytes of a file, or undefined when it cannot be read. */
export function readBytes(p: string): Buffer | undefined {
  try {
    return fs.readFileSync(toOs(p));
  } catch {
    return undefined;
  }
}

/** `wc -c < p` for a file `stat` can see (a link followed); undefined when it cannot. */
export function fileSize(p: string): number | undefined {
  try {
    return fs.statSync(toOs(p)).size;
  } catch {
    return undefined;
  }
}

/**
 * A file named by raw bytes under `root` (`<root>/<rel>`): the bytes of a regular file that is no link and can be read,
 * or undefined. For a name that is not UTF-8, which a path given as text cannot spell.
 */
export function readRegularRawName(root: string, rel: Buffer): Buffer | undefined {
  const p = Buffer.concat([Buffer.from(`${toOs(root)}/`), rel]);
  try {
    if (!fs.lstatSync(p).isFile()) return undefined;
    return fs.readFileSync(p);
  } catch {
    return undefined;
  }
}

/** Up to `n` bytes from the start of a file (fewer when the file is shorter); undefined when it cannot be opened or read. */
export function readHead(p: string, n: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(toOs(p), "r");
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // nothing to do
      }
    }
  }
}

/** Up to `max` bytes of a file from byte `offset` on (none when it ends there or before); undefined when it cannot be opened or read. */
export function readFrom(p: string, offset: number, max: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(toOs(p), "r");
    const buf = Buffer.allocUnsafe(max);
    let got = 0;
    while (got < max) {
      const n = fs.readSync(fd, buf, got, max - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // nothing to do
      }
    }
  }
}

/** The names in a directory, in the order the system gives them; undefined when it cannot be read. */
export function readDir(p: string): string[] | undefined {
  try {
    return fs.readdirSync(toOs(p));
  } catch {
    return undefined;
  }
}

export type EntryKind = "file" | "dir" | "symlink" | "other";

export interface DirEntry {
  readonly name: string;
  /** What the entry itself is: a link is "symlink", never what it leads to. */
  readonly kind: EntryKind;
}

/** The entries of a directory with their kinds (`readdir withFileTypes`); undefined when it cannot be read. */
export function readDirEntries(p: string): DirEntry[] | undefined {
  try {
    return fs.readdirSync(toOs(p), { withFileTypes: true }).map((e) => ({
      name: e.name,
      kind: e.isDirectory() ? "dir" : e.isFile() ? "file" : e.isSymbolicLink() ? "symlink" : "other",
    }));
  } catch {
    return undefined;
  }
}

/** The raw target of a link in the internal form (a relative one stays relative); undefined when `p` is no link. */
export function readLink(p: string): string | undefined {
  try {
    return paths.fromOs(fs.readlinkSync(toOs(p)));
  } catch {
    return undefined;
  }
}

/** `realpathSync.native` in the internal form; throws when the path cannot be resolved. */
export function realPath(p: string): string {
  return paths.fromOs(fs.realpathSync.native(toOs(p)));
}

/** `cd -P <p> && pwd -P`: the physical path of a directory, or undefined when it cannot be entered. */
export function physicalDir(p: string): string | undefined {
  try {
    if (!fs.statSync(toOs(p)).isDirectory()) return undefined;
    return realPath(p);
  } catch {
    return undefined;
  }
}

// --- writing -------------------------------------------------------------------

/** `mkdir -p`; throws when it cannot. */
export function makeDirs(p: string): void {
  fs.mkdirSync(toOs(p), { recursive: true });
}

/** `mkdir` without `-p`: throws EEXIST when something is there (what a lock is made of). */
export function makeDir(p: string): void {
  fs.mkdirSync(toOs(p));
}

/** Create an empty file only if nothing is there; true when this call created it (decided by the exclusive open alone). */
export function createExclusive(p: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(toOs(p), "wx");
  } catch {
    return false;
  }
  // The file is ours once the open succeeded: an error from close must not turn it into "not mine" (a claimer would try again and count twice).
  try {
    fs.closeSync(fd);
  } catch {
    // nothing to undo
  }
  return true;
}

/** `touch <p>` on a file that is there: its mtime set to now; false when it cannot (it is gone, or not ours to change). */
export function touchExisting(p: string): boolean {
  try {
    const now = new Date();
    fs.utimesSync(toOs(p), now, now);
    return true;
  } catch {
    return false;
  }
}

export function writeFile(p: string, text: string | Uint8Array): void {
  fs.writeFileSync(toOs(p), text);
}

/** Write bytes as they are; throws what `writeFileSync` throws. */
export function writeBytes(p: string, data: Uint8Array): void {
  fs.writeFileSync(toOs(p), data);
}

export function unlink(p: string): void {
  fs.unlinkSync(toOs(p));
}

export function removeDir(p: string): void {
  moved();
  fs.rmdirSync(toOs(p));
}

/** `rm -f`; throws only for what `rmSync` throws even with `force`. */
export function removeForce(p: string): void {
  if (isDir(p)) moved();
  fs.rmSync(toOs(p), { force: true });
}

export function rename(from: string, to: string): void {
  if (isDir(from)) moved();
  fs.renameSync(toOs(from), toOs(to));
}

/** `rename` of a file or a directory another process may hold open for a moment, with the Windows retry of `renameRetrying`. */
export function renameHeld(from: string, to: string): void {
  if (isDir(from)) moved();
  renameRetrying(from, to);
}

// --- rename that survives a held-open file (Windows) ---------------------------

/** Errors a Windows rename gives while another process (an indexer, a scanner) holds the file for a moment. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
/** Waits between the attempts, milliseconds: seven attempts, 630 ms in all. */
const WAITS: readonly number[] = [10, 20, 40, 80, 160, 320];

export interface RenameRetry {
  readonly rename: (from: string, to: string) => void;
  readonly platform: Platform;
  readonly sleep: (ms: number) => void;
}

/** A synchronous sleep. */
export function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `rename`, repeated on Windows while it fails with EPERM, EBUSY or EACCES, with a short growing wait
 * between attempts and a bounded total; any other error, and every error elsewhere, is thrown at once.
 * The last error is thrown when the attempts are used up.
 */
export function renameWithRetry(from: string, to: string, opts: RenameRetry): void {
  for (let attempt = 0; ; attempt++) {
    try {
      opts.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const wait = WAITS[attempt];
      if (opts.platform !== "win32" || code === undefined || !TRANSIENT.has(code) || wait === undefined) throw e;
      opts.sleep(wait);
    }
  }
}

/** `rename` with the Windows retry of `renameWithRetry`, for a caller that made its temporary itself (to keep a mode). */
export function renameRetrying(from: string, to: string): void {
  renameWithRetry(toOs(from), toOs(to), { rename: fs.renameSync, platform: hostPlatform(), sleep: sleepMs });
}

/**
 * Replace `file` with `text` through the temporary `tmp` (beside it) and a rename; on failure the temporary is
 * removed and the error thrown. `tmp` is chosen by the caller: records and files keep their own temporary names.
 */
export function replaceFile(file: string, text: string | Uint8Array, tmp: string, beforeRename?: () => void): void {
  try {
    fs.writeFileSync(toOs(tmp), text);
    beforeRename?.();
    renameWithRetry(toOs(tmp), toOs(file), { rename: fs.renameSync, platform: hostPlatform(), sleep: sleepMs });
  } catch (e) {
    try {
      fs.rmSync(toOs(tmp), { force: true });
    } catch {
      // nothing to do
    }
    throw e;
  }
}

/** `replaceFile` that answers whether it worked (the temporary removed when it did not). `tmp` defaults to `<file>.tmp.<pid>`. */
export function writeViaTemp(file: string, text: string | Uint8Array, tmp: string = `${file}.tmp.${process.pid}`): boolean {
  try {
    replaceFile(file, text, tmp);
    return true;
  } catch {
    return false;
  }
}

// --- symlinks and names --------------------------------------------------------

let probes = 0;

/** Whether a symbolic link can be made in `dir` (on Windows that takes a privilege): tried, then removed. */
export function symlinkSupported(dir: string): boolean {
  const link = toOs(`${dir}/.jig-link-probe-${process.pid}-${probes++}`);
  try {
    fs.symlinkSync(toOs(dir), link);
  } catch {
    return false;
  }
  try {
    fs.rmSync(link, { force: true });
  } catch {
    // a leftover probe is clutter, the answer stands
  }
  return true;
}

/** Whether two names (one path part each) are one name for the file system: case-folded on Windows only. */
export function sameName(a: string, b: string, platform: Platform = hostPlatform()): boolean {
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// --- mktemp ----------------------------------------------------------------------

const TEMP_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function tempSuffix(): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += TEMP_CHARS[Math.floor(Math.random() * TEMP_CHARS.length)];
  return s;
}

/** `mktemp <prefix>XXXXXX`: a new empty file, mode 600; undefined when none could be made. */
export function makeTempFile(prefix: string): string | undefined {
  for (let i = 0; i < 100; i++) {
    const p = `${prefix}${tempSuffix()}`;
    try {
      fs.closeSync(fs.openSync(toOs(p), "wx", 0o600));
      return p;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
    }
  }
  return undefined;
}

/** `mktemp -d <prefix>XXXXXX`: a new directory, mode 700; undefined when none could be made. */
export function makeTempDir(prefix: string): string | undefined {
  for (let i = 0; i < 100; i++) {
    const p = `${prefix}${tempSuffix()}`;
    try {
      fs.mkdirSync(toOs(p), { mode: 0o700 });
      return p;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
    }
  }
  return undefined;
}

/** `rm -rf p`, quiet. */
export function removeTree(p: string): void {
  moved();
  try {
    fs.rmSync(toOs(p), { recursive: true, force: true });
  } catch {
    // as `rm -rf ... 2>/dev/null`
  }
}

/** `chmod <mode> p`; false when it cannot (Windows keeps no mode, and says nothing). */
export function changeMode(p: string, mode: number): boolean {
  try {
    fs.chmodSync(toOs(p), mode);
    return true;
  } catch {
    return false;
  }
}

// --- what `jig init` places: copies, links, appends --------------------------------

/** The permission bits of `p` (links followed); undefined when it cannot be read. */
export function fileMode(p: string): number | undefined {
  try {
    return fs.statSync(toOs(p)).mode & 0o7777;
  } catch {
    return undefined;
  }
}

/** `[ a -ef b ]`: both exist and are one file (device and inode, links followed). */
export function sameFile(a: string, b: string): boolean {
  try {
    const x = fs.statSync(toOs(a));
    const y = fs.statSync(toOs(b));
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/**
 * `cp src dest` (`preserve` false: the new file's mode is the source's less the umask) or `cp -p src dest` (`preserve`
 * true: the source's mode and times). Throws what the copy throws.
 */
export function copyFile(src: string, dest: string, preserve: boolean): void {
  fs.copyFileSync(toOs(src), toOs(dest));
  const st = fs.statSync(toOs(src));
  const mode = preserve ? st.mode & 0o7777 : st.mode & 0o777 & ~process.umask();
  try {
    fs.chmodSync(toOs(dest), mode);
    if (preserve) fs.utimesSync(toOs(dest), st.atime, st.mtime);
  } catch {
    // Windows keeps no mode; a copy that could not keep its times is still the copy
  }
}

/**
 * A copy of `src` whose mtime is not newer than `src`'s: the source's own mtime, cut down to a whole second. Git trusts an
 * index entry whose recorded mtime is older than the index file's own, so a copy of an index that looked newer than its
 * original would make a file edited in the same second as the original's last write look unchanged. The source is
 * stat-ed before it is read, so what the copy holds is never older than the time it carries. Throws what the copy or the
 * time change throws: a copy that cannot be dated is not a copy to use.
 */
export function copyFileOlder(src: string, dest: string): void {
  const sec = Math.floor(fs.statSync(toOs(src)).mtimeMs / 1000);
  fs.copyFileSync(toOs(src), toOs(dest));
  fs.utimesSync(toOs(dest), sec, sec);
}

/** `ln -s target link`: `target` is written as it is (a relative one stays relative). Throws what symlink throws. */
export function makeSymlink(target: string, link: string, kind: "file" | "dir" = "dir"): void {
  fs.symlinkSync(paths.toOs(target), toOs(link), kind === "dir" ? "dir" : "file");
}

/** `mklink /J link target`: an NTFS junction to the directory `target` (Windows only). Throws what symlink throws. */
export function makeJunction(target: string, link: string): void {
  fs.symlinkSync(toOs(target), toOs(link), "junction");
}

/**
 * `jig_link_detect`: which kind of link to a directory this machine can make, tried in a directory of its own made under
 * `tmpdir` and removed with it — a symbolic link first, then (Windows only) an NTFS junction, else none. A link is
 * never trusted to have been made: what was made must read back as a link.
 */
export function linkKind(tmpdir: string, platform: Platform = hostPlatform()): "symlink" | "junction" | "none" {
  const dir = makeTempDir(`${tmpdir}/jig-link-probe.`);
  if (dir === undefined) return "none";
  try {
    fs.mkdirSync(toOs(`${dir}/target`));
    try {
      fs.symlinkSync(toOs(`${dir}/target`), toOs(`${dir}/symlink`), "dir");
      if (isSymlink(`${dir}/symlink`)) return "symlink";
    } catch {
      // no symbolic links here: a junction, where there are junctions
    }
    if (platform !== "win32") return "none";
    try {
      fs.symlinkSync(toOs(`${dir}/target`), toOs(`${dir}/junction`), "junction");
      return isSymlink(`${dir}/junction`) ? "junction" : "none";
    } catch {
      return "none";
    }
  } catch {
    return "none";
  } finally {
    removeTree(dir);
  }
}

/** `ln existing new`: a hard link; false when one cannot be made (something is at `new`, or no hard links here). */
export function hardLink(existing: string, newPath: string): boolean {
  try {
    fs.linkSync(toOs(existing), toOs(newPath));
    return true;
  } catch {
    return false;
  }
}

/** `printf ... >> p`: append, creating the file when it is not there. */
export function appendText(p: string, text: string): void {
  fs.appendFileSync(toOs(p), text);
}

/** Append to a file that is there, never creating one; false when it cannot (it is gone, or not ours to write). */
export function appendExisting(p: string, text: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(toOs(p), fs.constants.O_WRONLY | fs.constants.O_APPEND);
    fs.writeSync(fd, text);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // the text is written, or the failure is already the answer
      }
    }
  }
}

/**
 * The entries of a directory in the order the file system hands them out (`find` and `readdir` order, not sorted), with
 * their kinds as `lstat` sees them; undefined when it cannot be read.
 */
export function readDirRaw(p: string): DirEntry[] | undefined {
  let dir: fs.Dir;
  try {
    dir = fs.opendirSync(toOs(p));
  } catch {
    return undefined;
  }
  const out: DirEntry[] = [];
  try {
    for (let e = dir.readSync(); e !== null; e = dir.readSync()) {
      let kind: EntryKind = e.isSymbolicLink() ? "symlink" : e.isDirectory() ? "dir" : e.isFile() ? "file" : "other";
      // A file system that does not say the type in its directory entries: ask the entry itself.
      if (kind === "other") kind = lstatKind(`${p}/${e.name}`) ?? "other";
      out.push({ name: e.name, kind });
    }
  } finally {
    dir.closeSync();
  }
  return out;
}

// --- what a task worktree is given: a copy of a tree, a link's identity ----------------------------------------------

/**
 * `cp -a src dest` (`jig_copy_dir`): a file or a whole tree, links kept as links with their text as it is, modes and times
 * kept, each file a copy-on-write clone where the file system makes one and a plain copy where it does not (`cp -c`,
 * `--reflink=auto`). Throws what the copy throws; what a failed copy left at `dest` is the caller's to take away.
 */
export function copyTree(src: string, dest: string): void {
  fs.cpSync(toOs(src), toOs(dest), {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    errorOnExist: true,
    force: false,
    mode: fs.constants.COPYFILE_FICLONE,
  });
}

/**
 * The word `jig_copy_detect` names a copy by for a report: `clone` where the copy asks the file system for a copy-on-write
 * clone (copyTree passes FICLONE wherever libuv knows the call: macOS and Linux), `copy` where it copies the bytes (Windows),
 * as bash's probe of `cp` answers on the same machines.
 */
export function copyKind(platform: Platform = hostPlatform()): "clone" | "copy" {
  return platform === "win32" ? "copy" : "clone";
}

/** `ls -di p`: the inode number of `p` itself (a link's own, not its target's), or undefined when it cannot be read. */
export function inodeOf(p: string): string | undefined {
  try {
    return String(fs.lstatSync(toOs(p), { bigint: true }).ino);
  } catch {
    return undefined;
  }
}
