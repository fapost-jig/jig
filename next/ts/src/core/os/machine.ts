// The machine as `jig monitor` reads it: how busy its cores have been since they were last asked. node:os counts, per core and
// since the machine started, the milliseconds spent idle and in each kind of work, on every platform.

import os from "node:os";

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
