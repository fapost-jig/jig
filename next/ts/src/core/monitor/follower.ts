// The transcripts that are followed: each with what its agent's meta file says of it, kept between looks.

import { discover, isObj, parse } from "../metrics/transcripts.ts";
import { paths } from "../os/paths.ts";
import { mtimeMs, readText } from "../storage/monitor-files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { Transcript } from "./follow.ts";
import type { Party } from "./owner.ts";
import type { Named } from "./words.ts";

/** One transcript with what its agent's meta file says of it. */
export class Follower implements Party {
  readonly t: Transcript;
  readonly session: string;
  /** The runtime's id of the agent, which the notices about it name; "" for a session itself. */
  readonly id: string;
  /** Who started it was told, after the last thing it did, that it ended with nothing left running: one that died says so nowhere itself. */
  over = false;
  readonly startedBy: string | undefined;
  readonly kind: string;
  readonly description: string;
  readonly briefed = new Set<string>();

  /** `tasks`: the tasks a brief names, asked when the agent's is read. */
  constructor(file: string, session: string, meta: string | undefined, tasks: (brief: string) => ReadonlySet<string>, named: Named) {
    this.t = new Transcript(file, meta === undefined, meta === undefined ? undefined : (brief) => tasks(brief).forEach((id) => this.briefed.add(id)), named);
    this.session = session;
    this.id = meta === undefined ? "" : paths.basename(file).replace(/^agent-|\.jsonl$/g, "");
    const m = meta === undefined ? undefined : parse(readText(meta) ?? "");
    const word = (key: string): string => (isObj(m) && typeof m[key] === "string" ? m[key] : "");
    this.startedBy = word("toolUseId") === "" ? undefined : word("toolUseId");
    this.kind = word("agentType");
    this.description = word("description");
  }

  get marks(): Party["marks"] {
    return this.t.marks;
  }

  get uses(): Party["uses"] {
    return this.t.uses;
  }
}

export class Followers {
  private readonly all = new Map<string, Follower>();
  private readonly config: string | undefined;
  private readonly tasks: (brief: string) => ReadonlySet<string>;
  private readonly named: Named;

  /** `config`: the runtime's configuration directory; undefined where there is none, and nobody is followed. */
  constructor(config: string | undefined, tasks: (brief: string) => ReadonlySet<string>, named: Named) {
    this.config = config;
    this.tasks = tasks;
    this.named = named;
  }

  /** Everybody who was followed at some look. */
  values(): Follower[] {
    return [...this.all.values()];
  }

  /** The transcripts of these sessions, read up to now; an agent's only when it was written to since `from`, in milliseconds, or read before. */
  of(sessions: readonly string[], from: number): Follower[] {
    const out: Follower[] = [];
    for (const session of sessions) {
      for (const { file, meta } of this.files(session)) {
        if (!this.all.has(file) && meta !== undefined && (mtimeMs(file) ?? 0) < from) continue;
        const f = this.follow(file, session, meta);
        if (f.t.read()) out.push(f);
      }
    }
    return out;
  }

  /** The transcripts of a session that nobody follows yet. */
  unread(session: string): Array<{ readonly file: string; readonly meta: string | undefined }> {
    return this.files(session).filter(({ file }) => !this.all.has(file));
  }

  /** One of `unread`, followed from now on and read. */
  add(session: string, { file, meta }: { readonly file: string; readonly meta: string | undefined }): Follower {
    const f = this.follow(file, session, meta);
    f.t.read();
    return f;
  }

  private follow(file: string, session: string, meta: string | undefined): Follower {
    let f = this.all.get(file);
    if (f === undefined) {
      f = new Follower(file, session, meta, this.tasks, this.named);
      this.all.set(file, f);
    }
    return f;
  }

  private files(session: string): Array<{ readonly file: string; readonly meta: string | undefined }> {
    if (this.config === undefined || !validTaskId(session)) return [];
    const { mains, subs } = discover(this.config, session);
    return [...mains.map((file) => ({ file, meta: undefined })), ...subs];
  }
}
