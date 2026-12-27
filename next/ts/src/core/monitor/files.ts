// The files a task has changed since its branch left its base. Git is asked once in 30 s; between two questions only the times of the
// files it named are.

import type { JigCtx } from "../context.ts";
import { git } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { mtimeMs } from "../storage/monitor-files.ts";
import { taskBase } from "../task/current.ts";
import { isMarkdown } from "../verify/carry.ts";

/** How long git's word on the files of the clone is good for, in seconds. */
export const FILES_SECONDS = 30;

/** A file by its path in the checkout and when it was last written, in milliseconds. */
export interface FileAt {
  readonly name: string;
  readonly at: number;
}

export interface Changed {
  readonly count: number;
  /** The one written last; undefined when none is there: a file that was deleted has no time. */
  readonly last: FileAt | undefined;
  /** The same of the files a run of tests may depend on: a text for people is not one. */
  readonly tested: FileAt | undefined;
}

export class ChangedFiles {
  private readonly ctx: JigCtx;
  private readonly kept = new Map<string, { readonly at: number; readonly names: readonly string[] | undefined }>();

  constructor(ctx: JigCtx) {
    this.ctx = ctx;
  }

  /** What a task has changed in the checkout of its branch; undefined when git cannot tell. */
  async of(id: string, tree: string | undefined, now: number): Promise<Changed | undefined> {
    let kept = this.kept.get(id);
    if (kept === undefined || now - kept.at >= FILES_SECONDS) {
      kept = { at: now, names: tree === undefined ? undefined : await this.ask(id, tree).catch(() => undefined) };
      this.kept.set(id, kept);
    }
    if (kept.names === undefined || tree === undefined) return undefined;
    const written = kept.names.flatMap((name) => {
      const at = mtimeMs(paths.join(tree, name));
      return at === undefined ? [] : [{ name, at }];
    });
    const newest = (of: readonly FileAt[]): FileAt | undefined => of.reduce<FileAt | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
    return { count: kept.names.length, last: newest(written), tested: newest(written.filter((f) => !isMarkdown(f.name))) };
  }

  private async ask(id: string, tree: string): Promise<string[] | undefined> {
    const { ctx } = this;
    // What its commits changed, by the trees alone, and what is not committed yet. `git diff` against the working tree would write the
    // index anew, under a lock the agent's own git may want; `git status` keeps from it when told.
    const [committed, open] = await Promise.all([
      git(ctx, tree, ["diff", "--name-only", "--no-renames", "-z", `${taskBase(ctx, id)}...HEAD`, "--"]),
      git(ctx, tree, ["status", "--porcelain", "--no-renames", "--untracked-files=all", "-z"], { env: { GIT_OPTIONAL_LOCKS: "0" } }),
    ]);
    if (committed.code !== 0 || open.code !== 0) return undefined;
    const names = (out: Buffer): string[] => out.toString("utf8").split("\0").filter((n) => n !== "");
    return [...new Set([...names(committed.stdout), ...names(open.stdout).map((l) => l.slice(3))])];
  }
}
