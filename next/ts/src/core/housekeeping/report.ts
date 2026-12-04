// The grouped report of a housekeeping run (`_hk_print_report` of scripts/lib/housekeeping.sh): what needs a person
// first, then what happened, then what is simply being kept. Within a group the tasks sharing a note are listed
// together after it, wrapped at 88 columns. Nothing here may look like a log line: the session hook appends this output
// to the log the readers parse by `task=` fields and `--- run` markers.

export interface ReportRow {
  readonly group: string;
  readonly tid: string;
  readonly note: string;
}

const GROUPS = ["needs", "removed", "archived", "waiting", "progress", "filed", "unknown", "expiring", "shelved", "skipped"] as const;

/** awk's length in the C locale: bytes. */
function width(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function emit(prefix: string, names: readonly string[]): string {
  let res = "";
  let line = prefix;
  for (let i = 0; i < names.length; i++) {
    const w = `${names[i]}${i < names.length - 1 ? "," : ""}`;
    if (line === prefix) line = prefix + w;
    else if (width(line) + 1 + width(w) > 88) {
      res += `${line}\n`;
      line = `    ${w}`;
    } else line = `${line} ${w}`;
  }
  return `${res}${line}\n`;
}

/** The report's text; empty when no task was filed under a group. */
export function printReport(rows: readonly ReportRow[], dry: boolean, day: string, ttl: number): string {
  if (rows.length === 0) return "";
  const count = new Map<string, number>();
  const notes = new Map<string, string[]>();
  const names = new Map<string, string[]>();
  for (const r of rows) {
    count.set(r.group, (count.get(r.group) ?? 0) + 1);
    const key = `${r.group}\u0000${r.note}`;
    const list = names.get(key);
    if (list === undefined) {
      const order = notes.get(r.group) ?? [];
      order.push(r.note);
      notes.set(r.group, order);
      names.set(key, [r.tid]);
    } else list.push(r.tid);
  }
  const head: Record<string, string> = {
    needs: "needs you (%d):",
    removed: dry ? `would remove (%d): would move to .ai/runtime/trash/${day}/` : `removed (%d): moved to .ai/runtime/trash/${day}/, recoverable for ${ttl} days`,
    waiting: "waiting for merge (%d): consolidated, pull request still open",
    progress: "in progress (%d):",
    filed: "filed, not started (%d):",
    unknown: "kept, cannot tell whether it landed (%d):",
    archived: "archived (%d): workspace kept, nothing was removed",
    expiring: "abandoned, waiting to go to the archive (%d):",
    shelved: "already in the archive (%d):",
    skipped: "skipped (%d): not a valid task id, left alone",
  };
  let out = "";
  for (const g of GROUPS) {
    const n = count.get(g);
    if (n === undefined) continue;
    out += `${(head[g] as string).replace("%d", String(n))}\n`;
    if (g === "archived" || g === "shelved") {
      out += "  list them: jig task list --status archived\n";
      out += "  bring one back: jig task unarchive <id>\n";
    }
    const plain = names.get(`${g}\u0000`);
    if (plain !== undefined) out += emit("  ", plain);
    for (const note of notes.get(g) ?? []) {
      if (note === "") continue;
      out += emit(`  ${note}: `, names.get(`${g}\u0000${note}`) ?? []);
    }
  }
  return out;
}
