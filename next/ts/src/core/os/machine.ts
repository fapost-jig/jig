// The machine as `jig monitor` reads it: how busy its cores have been since they were last asked, and which files its processes
// write to, where the system lists them. node:os counts, per core and since the machine started, the milliseconds spent idle and in
// each kind of work, on every platform.

import os from "node:os";
import { readDir, readLink, readText } from "./files.ts";

/** The cores' counters added up, in milliseconds: only the difference of two readings says anything. */
export interface CpuTimes {
  readonly cores: number;
  readonly busy: number;
  readonly total: number;
}

/** The counters now; undefined where the system gives none (some containers list no core). */
export function cpuTimes(): CpuTimes | undefined {
  const list = os.cpus();
  if (list.length === 0) return undefined;
  let busy = 0;
  let idle = 0;
  for (const { times } of list) {
    busy += times.user + times.nice + times.sys + times.irq;
    idle += times.idle;
  }
  return { cores: list.length, busy, total: busy + idle };
}

/** What is asked of /proc; a seam for tests. Each answers undefined for what is not there or not this user's to read. */
export interface Proc {
  readonly list: (dir: string) => readonly string[] | undefined;
  readonly link: (file: string) => string | undefined;
  readonly text: (file: string) => string | undefined;
}

/**
 * The files that processes of this user hold open for writing, as Linux lists them under /proc; undefined where there is no such
 * list. A descriptor says how it was opened in the octal `flags` of its `fdinfo`: the last two bits are 1 for write, 2 for both.
 */
export function procWritten(proc: Proc = { list: readDir, link: readLink, text: readText }): string[] | undefined {
  // Another system's /proc, or none: that it names nobody would mean nothing.
  if (proc.list("/proc/self/fd") === undefined) return undefined;
  const found = new Set<string>();
  for (const pid of proc.list("/proc") ?? []) {
    if (!/^[0-9]+$/.test(pid)) continue;
    for (const fd of proc.list(`/proc/${pid}/fd`) ?? []) {
      const file = proc.link(`/proc/${pid}/fd/${fd}`);
      if (file === undefined || !file.startsWith("/") || found.has(file)) continue;
      const flags = /^flags:\s*([0-7]+)/m.exec(proc.text(`/proc/${pid}/fdinfo/${fd}`) ?? "")?.[1];
      if (flags !== undefined && (parseInt(flags, 8) & 3) !== 0) found.add(file);
    }
  }
  return [...found];
}
