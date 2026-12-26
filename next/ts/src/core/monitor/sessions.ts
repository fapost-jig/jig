// Which Claude Code sessions work in a clone, told by what they write and not by what Jig was asked in them: a session that ran no
// Jig command, or whose task is not in progress, works all the same. The runtime keeps a session's transcript in a folder named
// after the directory the session was started in, with every sign but a letter or a digit as a dash. That name may stand for
// several directories, and a session may be started below the root of a checkout, so the directory the transcript itself names
// decides; the folder's name only says which ones to ask.

import { paths } from "../os/paths.ts";
import { isObj, parse } from "../metrics/transcripts.ts";
import { mtimeMs, readDirEntries, readFrom } from "../storage/monitor-files.ts";
import { validTaskId } from "../storage/state-read.ts";

/** A session whose own transcript is older than this is not asked about its agents, in milliseconds. */
const DAY_MS = 86_400_000;
/** Where the first line that names the directory is looked for. */
const HEAD = 1 << 16;

export const folderOf = (dir: string): string => dir.replace(/[^A-Za-z0-9]/g, "-");

/** The sessions of a clone, asked again at each look; where a session was started is asked once. */
export class Sessions {
  private readonly started = new Map<string, string | undefined>();

  /** The ids of the sessions started in one of `roots` that wrote something, or an agent of theirs did, since `from` (milliseconds). */
  since(config: string, roots: readonly string[], from: number, now: number): string[] {
    const projects = paths.join(config, "projects");
    const names = roots.map(folderOf);
    const out = new Set<string>();
    for (const e of readDirEntries(projects) ?? []) {
      if (e.kind !== "dir" || !names.some((n) => e.name === n || e.name.startsWith(`${n}-`))) continue;
      const dir = paths.join(projects, e.name);
      for (const f of readDirEntries(dir) ?? []) {
        const id = f.kind === "file" && f.name.endsWith(".jsonl") ? f.name.slice(0, -6) : "";
        if (id === "" || !validTaskId(id)) continue;
        const file = paths.join(dir, f.name);
        const wrote = mtimeMs(file) ?? 0;
        if (wrote < from && (wrote < now - DAY_MS || !this.agentsSince(paths.join(dir, id, "subagents"), from))) continue;
        const at = this.startedIn(file);
        if (at === undefined ? names.includes(e.name) : roots.some((r) => paths.same(r, at) || paths.inside(r, at))) out.add(id);
      }
    }
    return [...out];
  }

  private agentsSince(dir: string, from: number): boolean {
    return (readDirEntries(dir) ?? []).some((a) => a.kind === "file" && a.name.endsWith(".jsonl") && (mtimeMs(paths.join(dir, a.name)) ?? 0) >= from);
  }

  /** The directory a session was started in, by the first line of its transcript that names one. */
  private startedIn(file: string): string | undefined {
    if (this.started.has(file)) return this.started.get(file);
    let found: string | undefined;
    for (const raw of (readFrom(file, 0, HEAD)?.toString("utf8") ?? "").split("\n")) {
      const line = raw.includes('"cwd"') ? parse(raw) : undefined;
      if (!isObj(line) || typeof line["cwd"] !== "string") continue;
      found = paths.fromOs(line["cwd"]);
      break;
    }
    // A transcript that has just begun may not say it yet.
    if (found !== undefined) this.started.set(file, found);
    return found;
  }
}
