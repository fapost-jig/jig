// The commands that agents left behind: sent to the background by one that has finished since, and still alive. That a command is alive
// left.ts asks the machine; who started it, and what for, is in the transcript that names its id.

import type { ExecFn } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { fileSize, readDirEntries, readFrom } from "../storage/monitor-files.ts";
import type { Step } from "./follow.ts";
import type { Follower, Followers } from "./follower.ts";
import { LeftCommands } from "./left.ts";

/** How often the folders of the outputs are looked for, in seconds. */
const FOLDERS_SECONDS = 60;
/** How much of a transcript is read at once. */
const PIECE = 1 << 22;

/** A command somebody left behind. */
export interface Behind {
  readonly by: Follower;
  readonly step: Step;
  /** It runs; false where the machine could not be asked. */
  readonly sure: boolean;
}

export class LeftBehind {
  private readonly left: LeftCommands;
  private readonly followers: Followers;
  private folders: { readonly at: number; readonly of: string; readonly dirs: readonly string[] } | undefined;
  /** The commands no followed transcript names, looked for once in the others of their session. */
  private readonly sought = new Set<string>();

  constructor(exec: ExecFn, followers: Followers, written?: () => readonly string[] | undefined) {
    this.left = new LeftCommands(exec, written);
    this.followers = followers;
  }

  /** `mine`: whether a command is of somebody still at work, who will see to it. `now` in seconds. */
  async look(now: number, mine: (process: string) => boolean): Promise<Behind[]> {
    const known = this.known();
    const out: Behind[] = [];
    for (const c of await this.left.look(this.dirs(now, known), now * 1000, mine)) {
      const found = known.get(c.id) ?? this.seek(c.id, paths.basename(paths.dirname(paths.dirname(c.file))));
      if (found !== undefined && found.step.end === undefined) out.push({ ...found, sure: c.sure });
    }
    return out;
  }

  /** Who sent what to the background, by the runtime's id of the command. */
  private known(): Map<string, { readonly by: Follower; readonly step: Step }> {
    return new Map(this.followers.values().flatMap((by) => by.t.sent.flatMap((step) => (step.process === undefined ? [] : [[step.process, { by, step }] as const]))));
  }

  /**
   * The folders of outputs of every session that was started where the followed ones were: `<somewhere>/<directory>/<session>/tasks`. One
   * that left a command hours ago is not followed any more.
   */
  private dirs(now: number, known: ReturnType<LeftBehind["known"]>): readonly string[] {
    const all = new Set([...known.values()].flatMap(({ step }) => (step.output === undefined ? [] : [paths.dirname(paths.dirname(paths.dirname(step.output)))])));
    const of = [...all].join("\n");
    if (this.folders?.of !== of || now - this.folders.at >= FOLDERS_SECONDS) {
      this.folders = { at: now, of, dirs: [...all].flatMap((dir) => (readDirEntries(dir) ?? []).filter((e) => e.kind === "dir").map((e) => paths.join(dir, e.name, "tasks"))) };
    }
    return this.folders.dirs;
  }

  private seek(id: string, session: string): { readonly by: Follower; readonly step: Step } | undefined {
    if (this.sought.has(id)) return undefined;
    // A command an agent waits for has such a file too, and no transcript will name it.
    const waited = this.followers.values().some((f) => f.session === session && f.t.working && f.t.running().some((s) => !s.background));
    if (waited) return undefined;
    this.sought.add(id);
    // By the words every transcript has; another one may quote them, so the first that did send it is taken.
    for (const at of this.followers.unread(session)) {
      if (!holds(at.file, `ID: ${id}`)) continue;
      const by = this.followers.add(session, at);
      const step = by.t.sent.find((s) => s.process === id);
      if (step !== undefined) return { by, step };
    }
    return undefined;
  }
}

function holds(file: string, text: string): boolean {
  const size = fileSize(file) ?? 0;
  for (let from = 0; from < size; from += PIECE) if (readFrom(file, from, PIECE + text.length)?.includes(text) === true) return true;
  return false;
}
