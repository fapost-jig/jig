// What a checkout records about itself under the clone's gitignored `.ai/runtime/`
// (adr-20260924-a-checkout-records-what-is-happening-in-it): the files, as bash's checkout.sh reads
// and writes them. Every function here gives up quietly, as the recorder does: a record that
// cannot be written must never fail the command.

import type { Ctx } from "../context.ts";
import * as os from "../os/files.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot } from "./revision.ts";
import { sortBytes } from "./bytes.ts";

export function runtimeDir(ctx: Pick<Ctx, "root">): string {
  return paths.join(ctx.root, ".ai", "runtime");
}

/** Where the clone's records of taken tasks live: `<clone root>/.ai/runtime/taken`. */
export function takenDir(ctx: Pick<Ctx, "root">): string {
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "taken");
}

export function isDirectory(p: string): boolean {
  return os.isDir(p);
}

export function isRegularFile(p: string): boolean {
  return os.isFile(p);
}

/** `mkdir -p`; false when it cannot. */
export function ensureDir(p: string): boolean {
  try {
    os.makeDirs(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * `_jig_checkout_read`: the first `<key>: <value>` line of a flat record, a carriage return stripped;
 * undefined when the file or the line is missing.
 */
export function recordValue(file: string, key: string): string | undefined {
  const text = os.readText(file);
  if (text === undefined) return undefined;
  const prefix = `${key}: `;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

/** The lines of a record, each without its carriage return (a last line with no newline included). */
export function recordLines(file: string): string[] {
  const text = os.readText(file);
  if (text === undefined) return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** `_jig_checkout_write`: a temporary beside the file with a leading dot, then a rename. */
export function writeRecord(file: string, body: string): boolean {
  return os.writeViaTemp(file, body, paths.join(paths.dirname(file), `.tmp.${paths.basename(file)}.${process.pid}`));
}

/** The mtime of a file in whole seconds, or undefined. */
export function mtimeSeconds(file: string): number | undefined {
  const ms = os.mtimeMs(file);
  return ms === undefined ? undefined : Math.floor(ms / 1000);
}

/** The taken records of one session: `<taken>/<task>/<session>` for every task directory that holds one, in glob order. */
export function takenRecordsOf(ctx: Pick<Ctx, "root">, session: string): string[] {
  const base = takenDir(ctx);
  const names = os.readDir(base);
  if (names === undefined) return [];
  const out: string[] = [];
  for (const name of sortBytes(names.filter((n) => !n.startsWith(".")))) {
    const f = paths.join(base, name, session);
    if (isRegularFile(f)) out.push(f);
  }
  return out;
}

/**
 * The records of one task's taken directory as `jig_checkout_taken` looks at them: `<taken>/<task>/<name>` for every
 * regular file the glob `*` lists (hidden names are not matched), by byte order, each with its mtime in whole seconds.
 * Undefined when the task has no such directory.
 */
export function takenRecordsOfTask(ctx: Pick<Ctx, "root">, id: string): Array<{ name: string; file: string; mtime: number }> | undefined {
  const dir = paths.join(takenDir(ctx), id);
  if (!isDirectory(dir)) return undefined;
  const out: Array<{ name: string; file: string; mtime: number }> = [];
  for (const name of sortBytes((os.readDir(dir) ?? []).filter((n) => !n.startsWith(".")))) {
    const file = paths.join(dir, name);
    const mtime = mtimeSeconds(file);
    if (mtime === undefined || !isRegularFile(file)) continue;
    out.push({ name, file, mtime });
  }
  return out;
}

/** The working records of this checkout as the glob `<runtime>/working/*` lists them: regular files, by byte order. */
export function workingRecords(ctx: Pick<Ctx, "root">): string[] {
  const dir = paths.join(runtimeDir(ctx), "working");
  const names = os.readDir(dir);
  if (names === undefined) return [];
  return sortBytes(names.filter((n) => !n.startsWith(".")))
    .map((n) => paths.join(dir, n))
    .filter((f) => isRegularFile(f));
}
