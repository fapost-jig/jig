// The queue's items and what each waits for, as `jig_queue_items` prints them: every item in the order of its lines,
// each followed by its own dependencies in theirs; lines of any other kind are left out. The format version is the
// caller's to check.

export interface Wait {
  readonly on: string;
  readonly reason: string;
}

export interface QueueItem {
  readonly ref: string;
  /** `-` for the top level, else `epic:<spec>`. */
  readonly level: string;
  /** As stored. */
  readonly position: string;
  /** `-` for none, else as stored. */
  readonly priority: string;
  readonly waits: readonly Wait[];
}

/** `jig_queue_items <file>`; with `ref`, that item alone. */
export function queueItems(text: string, ref = ""): QueueItem[] {
  const rows = text === "" ? [] : text.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  const heads: Array<Omit<QueueItem, "waits">> = [];
  const deps: Array<{ sub: string; on: string; reason: string }> = [];
  for (const row of rows) {
    const f = row.split("\t");
    if (f[0] === "item" && f.length >= 5 && (ref === "" || f[1] === ref)) {
      heads.push({ ref: f[1] as string, level: f[2] as string, position: f[3] as string, priority: f[4] as string });
    }
    if (f[0] === "dep" && f.length >= 4) deps.push({ sub: f[1] as string, on: f[2] as string, reason: f[3] as string });
  }
  return heads.map((h) => ({ ...h, waits: deps.filter((d) => d.sub === h.ref).map((d) => ({ on: d.on, reason: d.reason })) }));
}
