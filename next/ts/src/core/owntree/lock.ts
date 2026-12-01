// The clone's lock of Jig's own tree (scripts/lib/owntree.sh: _ot_lock_*; common.sh: jig_verify_busy_holder). One per
// clone, never waited for: a click retries, and a command that sits behind a stuck one helps nobody. A holder that is
// gone is taken back under a claim of its own, so that two writers who both found it gone cannot both act on it.

import { die } from "../errors.ts";
import { ownPid, pidAlive } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { claimFile, isDir, isFile, makeDirsOk, mtimeSeconds, readLines, removeEmptyDir, removeFile, writeTextOk } from "../storage/owntree.ts";
import { realNow } from "../forge/net.ts";
import type { NetDeadline } from "../forge/net.ts";

/** Longer than any write: a clone, a commit, a push and a forge call. */
export const LOCK_TTL = 900;
/** What every network call under the lock shares (_OT_NET_BUDGET). */
export const NET_BUDGET = 600;

/** `_jig_verify_busy_value <file> <key>`. */
function busyValue(file: string, key: string): string | undefined {
  const lines = readLines(file);
  if (lines === undefined) return undefined;
  for (let line of lines) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.startsWith(`${key}: `)) return line.slice(key.length + 2);
  }
  return undefined;
}

/** `jig_verify_busy_holder <dir> <ttl>`: `<age> <checkout>` of a live holder, or undefined. */
export function busyHolder(dir: string, ttl: number): string | undefined {
  const file = paths.join(dir, "busy", "run");
  if (!isFile(file)) return undefined;
  const mtime = mtimeSeconds(file);
  if (mtime === undefined) return undefined;
  const now = realNow();
  const age = now < mtime ? 0 : now - mtime;
  const own = busyValue(file, "ttl") ?? "";
  if (/^[0-9]+$/.test(own)) ttl = Number(own);
  if (age > ttl) return undefined;
  const pid = busyValue(file, "pid") ?? "";
  if (/^[0-9]+$/.test(pid)) {
    if (Number(pid) === ownPid()) return undefined;
    if (!pidAlive(Number(pid))) return undefined;
  }
  let checkout = busyValue(file, "checkout") ?? "";
  if (checkout === "") checkout = "another checkout";
  return `${age} ${checkout}`;
}

/** The lock of one command, at `<records dir>/lock`. */
export class Lock {
  /** `_OT_LOCK_DIR`: the lock this run holds, "" when none. */
  dir = "";
  /** `_OT_LOCK_BUSY`: why the last take failed. */
  busy = "";
  readonly project: string;
  readonly deadline: NetDeadline;

  constructor(project: string, deadline: NetDeadline) {
    this.project = project;
    this.deadline = deadline;
  }

  /** `_ot_lock_try <dir>`. */
  private try(dir: string): boolean {
    if (!makeDirsOk(paths.join(dir, "busy"))) return false;
    const run = paths.join(dir, "busy", "run");
    if (!claimFile(run)) return false;
    writeTextOk(run, `checkout: ${this.project}\npid: ${ownPid()}\n`);
    this.dir = dir;
    this.deadline.at = realNow() + NET_BUDGET;
    return true;
  }

  /** `_ot_lock_shaped <dir>`: a path of the lock's shape, the one place its deletions run. */
  static shaped(dir: string): boolean {
    return dir.endsWith("/.ai/runtime/writes/lock") || dir.endsWith("/jig/writes/lock");
  }

  /** `_ot_lock_clear <dir>`. */
  private static clear(dir: string): void {
    if (!Lock.shaped(dir)) return;
    removeFile(paths.join(dir, "busy", "run"));
    removeEmptyDir(paths.join(dir, "busy"));
  }

  /** `_ot_lock_id <file>`: `<pid>.<mtime>`, or undefined with no record. */
  private static id(file: string): string | undefined {
    const mtime = mtimeSeconds(file);
    if (mtime === undefined) return undefined;
    let pid = "none";
    for (const line of readLines(file) ?? []) if (line.startsWith("pid: ")) pid = line.slice(5);
    if (!/^[0-9]+$/.test(pid)) pid = "none";
    return `${pid}.${mtime}`;
  }

  /** `_ot_lock_take_back <dir>`: true when the way is clear for a claim. */
  private takeBack(dir: string): boolean {
    if (!Lock.shaped(dir)) return true;
    const run = paths.join(dir, "busy", "run");
    const id = Lock.id(run);
    if (id === undefined) return true;
    const claim = paths.join(dir, "busy", `clear.${id}`);
    if (!claimFile(claim)) {
      this.busy = `another write is taking back a lock whose holder is gone; try again in a moment, and if this goes on, delete ${claim}, which one stopped part-way left`;
      return false;
    }
    if (Lock.id(run) === id && busyHolder(dir, LOCK_TTL) === undefined) removeFile(run);
    removeFile(claim);
    return true;
  }

  /** `_ot_lock_take <who>`: true taken, false another holds it (`busy` says why). */
  take(who: string, dir: string): boolean {
    this.busy = "";
    if (this.try(dir)) return true;
    const busyDir = paths.join(dir, "busy");
    if (!isDir(busyDir) && this.try(dir)) return true;
    if (!isDir(busyDir)) throw die(`${who}: cannot create ${dir}`);
    const holder = busyHolder(dir, LOCK_TTL);
    if (holder !== undefined) {
      this.busy = `another write is running in this clone (${holder.slice(holder.indexOf(" ") + 1)}); try again in a moment`;
      return false;
    }
    if (!this.takeBack(dir)) return false;
    if (this.try(dir)) return true;
    this.busy = "another write just started in this clone; try again in a moment";
    return false;
  }

  /** `_ot_lock_mine`: this run still holds the lock. */
  mine(): boolean {
    if (this.dir === "") return false;
    const run = paths.join(this.dir, "busy", "run");
    if (!isFile(run)) return false;
    return (readLines(run) ?? []).includes(`pid: ${ownPid()}`);
  }

  /** `_ot_lock_release`: give the record back, if it is still this run's. */
  release(): void {
    const dir = this.dir;
    if (dir === "") return;
    this.deadline.at = undefined;
    if (!this.mine()) {
      this.dir = "";
      return;
    }
    this.dir = "";
    Lock.clear(dir);
  }
}
