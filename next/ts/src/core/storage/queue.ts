// The queue file, `<clone root>/.ai/runtime/queue`, as its readers outside `jig queue` see it.
//
// `jig queue` is the queue's writer; this module reads it (a file of another format version holds nothing this
// reader can read, `_jig_queue_readable`, and so does a missing one) and replaces it when a caller that took a
// pause request out of it has rendered the new text (queue/write.ts).

import type { Ctx } from "../context.ts";
import { readText, removeForce, rename, renameWithRetry, sleepMs, writeFile } from "../os/files.ts";
import { hostPlatform, paths } from "../os/paths.ts";
import { makeDirs, writeViaTemp } from "./files.ts";
import { lines } from "./flat.ts";
import { cloneRoot } from "./revision.ts";

const FORMAT = "1";

export function queueFile(ctx: Pick<Ctx, "root">): string {
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "queue");
}

/** `_jig_queue_line_readable`: a `# jig queue <n>` header whose fourth word is not this reader's version is unreadable. */
function headerReadable(first: string): boolean {
  if (!first.startsWith("# jig queue ")) return true;
  const words = first.split(/[ \t]+/).filter((w) => w !== "");
  return words[3] === FORMAT;
}

/** The lines of the queue, or an empty list when there is no queue or it is of another format version. */
export function readQueueLines(ctx: Pick<Ctx, "root">): string[] {
  const text = readText(queueFile(ctx));
  if (text === undefined) return [];
  const all = lines(text);
  if (all.length > 0 && !headerReadable(all[0] as string)) return [];
  return all;
}

/** What `jig queue next` and `jig queue list` find at the queue's place: no file, a file of another format version, or its text. */
export type QueueFile = { readonly kind: "missing" } | { readonly kind: "unreadable" } | { readonly kind: "text"; readonly text: string };

/** `[ -f file ]` and `_jig_queue_readable`. */
export function readQueueFile(ctx: Pick<Ctx, "root">): QueueFile {
  const text = readText(queueFile(ctx));
  if (text === undefined) return { kind: "missing" };
  const first = lines(text)[0];
  if (first !== undefined && !headerReadable(first)) return { kind: "unreadable" };
  return { kind: "text", text };
}

/** The queue file's text, or undefined when there is none. */
export function readQueueText(ctx: Pick<Ctx, "root">): string | undefined {
  return readText(queueFile(ctx));
}

/**
 * The new queue written beside the file as `<queue>.tmp.<pid>` (the directory made first), as `_queue_write` renders
 * into `$file.tmp.$$` before it claims the revision: the temporary's path, or undefined (nothing left behind) when it
 * cannot be written. `landQueueText` puts it in place; `dropQueueText` removes it.
 */
export function stageQueueText(ctx: Pick<Ctx, "root">, text: string): string | undefined {
  const file = queueFile(ctx);
  const tmp = `${file}.tmp.${process.pid}`;
  if (!makeDirs(paths.dirname(file))) return undefined;
  try {
    writeFile(tmp, text);
    return tmp;
  } catch {
    dropQueueText(tmp);
    return undefined;
  }
}

/** The staged queue renamed over the queue file (retried while Windows holds it open); false (the temporary removed) when it cannot be. */
export function landQueueText(ctx: Pick<Ctx, "root">, tmp: string): boolean {
  try {
    renameWithRetry(tmp, queueFile(ctx), { rename, platform: hostPlatform(), sleep: sleepMs });
    return true;
  } catch {
    dropQueueText(tmp);
    return false;
  }
}

/** A staged queue that will not be landed, removed. */
export function dropQueueText(tmp: string): void {
  try {
    removeForce(tmp);
  } catch {
    // nothing to do
  }
}

/** Replace the queue file through a temporary and a rename (the directory made first); false when it cannot be done. */
export function writeQueueText(ctx: Pick<Ctx, "root">, text: string): boolean {
  const file = queueFile(ctx);
  return makeDirs(paths.dirname(file)) && writeViaTemp(file, text);
}
