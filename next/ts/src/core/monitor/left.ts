// Background commands that are still alive, told by the files their output goes to: what an agent that has finished may have left
// running. This module knows neither the agent nor whether it is over: it gives the runtime's id of the command, which the
// transcripts tie to who started it and to what it was for (`backgroundTaskId`), and the caller decides whether that one has finished.
//
// Interface (stable): keep one `LeftCommands` for as long as the screen is open and call `look` at every picture, as often as you
// like. A command an agent runs in the foreground has such a file too, for as long as it runs: an id that no transcript names as a
// background command is one of those, and not left behind by anybody.
//
// What is known of these files (seen on macOS, 261 of them): the command writes to its file itself, the runtime only reads it, and
// adds a last line when the command ended, `[exited with code N]` or `[killed]`. A file without that line that no process writes to
// is of a command that died with its runtime. The record of a runtime alone would not do: it called one running that was gone.

import type { ExecFn } from "../exec.ts";
import { procWritten } from "../os/machine.ts";
import { paths } from "../os/paths.ts";
import { fileSize, mtimeMs, readDirEntries, readFrom } from "../storage/monitor-files.ts";

/** How often the machine is asked at most, in milliseconds: `lsof` takes 0.2 s of processor time. */
const EVERY = 60_000;
/** How long an answer is waited for, in milliseconds. */
const LIMIT = 5000;
/** How long a command may still run after its last output, in milliseconds, where the machine does not say. */
const MAY_RUN = 3_600_000;
/** How much of the end of a file is read, in bytes: more than the runtime's last line. */
const TAIL = 64;

/** A background command that runs, or may. */
export interface LeftCommand {
  /** The runtime's id of the command (`backgroundTaskId`): the name of its output's file without `.output`. */
  readonly id: string;
  /** The file its output goes to (`backgroundOutputPath`), in the internal form. */
  readonly file: string;
  /** When the file was last written to, in milliseconds. */
  readonly wrote: number;
  /** A process writes to the file: it runs. False where the machine could not be asked: say `may still run`. */
  readonly sure: boolean;
}

type Candidate = Omit<LeftCommand, "sure">;

export class LeftCommands {
  private readonly exec: ExecFn;
  private readonly written: () => readonly string[] | undefined;
  /** The files that are read no more: the command ended, or nobody writes to them. */
  private readonly over = new Set<string>();
  /** The size and time a file had when its end was read. */
  private readonly read = new Map<string, string>();
  private asked = -Infinity;
  /** The ids whose files were written to when the machine was asked last; undefined when it gave no answer. */
  private alive: ReadonlySet<string> | undefined = new Set();

  constructor(exec: ExecFn, written: () => readonly string[] | undefined = procWritten) {
    this.exec = exec;
    this.written = written;
  }

  /**
   * The commands still alive whose output is in one of `dirs`: the `tasks` folders of the runtime's sessions, the folder of any
   * `backgroundOutputPath`. `now` in milliseconds; `skip` leaves out the ones the caller knows to be of an agent at work, so that
   * nothing is asked while there is no other. Never throws; kills nothing. Asks the machine at most once in 60 s: a command that
   * comes in between is told at the next question.
   */
  async look(dirs: Iterable<string>, now: number, skip: (id: string) => boolean = () => false): Promise<readonly LeftCommand[]> {
    const all = this.candidates(dirs, skip);
    if (all.length === 0) return [];
    if (now - this.asked >= EVERY) {
      this.asked = now;
      this.alive = await this.ask(all.map((c) => c.file));
      // The file may be there a moment before its command.
      if (this.alive !== undefined) for (const c of all) if (!this.alive.has(c.id) && now - c.wrote >= EVERY) this.over.add(c.file);
    }
    const { alive } = this;
    return all.filter((c) => (alive === undefined ? now - c.wrote < MAY_RUN : alive.has(c.id))).map((c) => ({ ...c, sure: alive !== undefined }));
  }

  /** The outputs that do not say their command ended. An agent's own output is a link to its transcript, and no command's. */
  private candidates(dirs: Iterable<string>, skip: (id: string) => boolean): Candidate[] {
    const out: Candidate[] = [];
    for (const dir of new Set(dirs)) {
      for (const e of readDirEntries(dir) ?? []) {
        const id = e.kind === "file" ? idOf(e.name) : undefined;
        const file = paths.join(dir, e.name);
        if (id === undefined || this.over.has(file) || skip(id)) continue;
        const wrote = mtimeMs(file);
        const size = fileSize(file);
        if (wrote === undefined || size === undefined) continue;
        const stamp = `${size} ${wrote}`;
        if (this.read.get(file) !== stamp) {
          const end = readFrom(file, Math.max(0, size - TAIL), TAIL)?.toString("latin1") ?? "";
          if (/(?:^|\n)\[(?:exited with code -?[0-9]+|killed)\]\s*$/.test(end)) {
            this.over.add(file);
            this.read.delete(file);
            continue;
          }
          this.read.set(file, stamp);
        }
        out.push({ id, file, wrote });
      }
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** The ids of the commands whose files a process writes to; undefined when the machine does not say. */
  private async ask(files: readonly string[]): Promise<ReadonlySet<string> | undefined> {
    const listed = this.written();
    if (listed !== undefined) return idsOf(listed);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const r = await Promise.race([
        this.exec("lsof", ["-w", "-Fpan", "--", ...files.map((f) => paths.toOs(f))], { timeoutMs: LIMIT }),
        // An `lsof` that hangs on a file system that is gone ends by no signal.
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), LIMIT);
        }),
      ]);
      // It exits with 1 when one of the files is open in no process, which is an answer; a complaint and nothing else is none.
      if (r === undefined || r.timedOut === true || r.code > 1 || (r.stdout.length === 0 && r.stderr.length > 0)) return undefined;
      return idsOf(writtenIn(r.stdout.toString("utf8")));
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}

const idOf = (name: string): string | undefined => /^([A-Za-z0-9_-]+)\.output$/.exec(name)?.[1];

/** By name, not by path: the machine names a file by its real path, whatever links lead to it, and the ids are random. */
const idsOf = (files: readonly string[]): ReadonlySet<string> => new Set(files.flatMap((f) => idOf(f.slice(f.lastIndexOf("/") + 1)) ?? []));

/** The files open for writing in what `lsof -Fpan` printed: per descriptor a line `f…`, its access `a…` and its name `n…`. */
function writtenIn(text: string): string[] {
  const out: string[] = [];
  let access = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("f")) access = "";
    else if (line.startsWith("a")) access = line.slice(1);
    else if (line.startsWith("n") && (access === "w" || access === "u")) out.push(line.slice(1));
  }
  return out;
}
