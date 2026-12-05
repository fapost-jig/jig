// The forge cache, `<project>/.ai/runtime/forge-cache`: what the last `jig housekeeping` read from the forge about pull
// requests, one tab-separated line each, newest first (`<head> <base> <state> <ci> <fetched_at> <commit> <url> ...`).
// Read here exactly as 0.51.2 reads it (`forgecache_read`): comment and empty lines left out, nothing when there is no file.
// Never fetched from here: no forge is asked.

import type { Ctx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isSymlink, physicalDir, readDataLines } from "../storage/files.ts";
import { worktreeHolds } from "../task/workspace.ts";

/**
 * `forgecache_file`: where the cache is. A checkout that borrows the whole tasks directory of another worktree of this
 * repository (`_task_borrowed_tasks_root`) reads that worktree's cache.
 */
export async function forgeCacheFile(ctx: Pick<Ctx, "root" | "exec">): Promise<string> {
  const link = paths.join(ctx.root, ".ai", "workspace", "tasks");
  if (isSymlink(link)) {
    const real = physicalDir(link);
    if (real !== undefined && (await worktreeHolds(ctx, real, ".ai/workspace/tasks"))) {
      return `${real.slice(0, -"/workspace/tasks".length)}/runtime/forge-cache`;
    }
  }
  return paths.join(ctx.root, ".ai", "runtime", "forge-cache");
}

/** `forgecache_read`. */
export async function readForgeCache(ctx: Pick<Ctx, "root" | "exec">): Promise<string[]> {
  return readDataLines(await forgeCacheFile(ctx));
}

/** One line of the cache, as `_forgecache_parse` reads it: every column "" where the line holds none or `-`. */
export interface CacheEntry {
  readonly head: string;
  readonly base: string;
  readonly state: string;
  readonly ci: string;
  readonly at: string;
  readonly commit: string;
  readonly url: string;
  readonly mergeable: string;
  readonly review: string;
  readonly waiting: string;
}

/** No line: what `_forgecache_clear` leaves. */
export const NO_ENTRY: CacheEntry = { head: "", base: "", state: "", ci: "", at: "", commit: "", url: "", mergeable: "", review: "", waiting: "" };

/** `_forgecache_parse <line>`: `read -r` with IFS a tab, so leading and trailing tabs go and a run of tabs is one. */
function parseEntry(line: string): CacheEntry {
  const f = line.split(/\t+/);
  if (f[0] === "") f.shift();
  if (f.length > 0 && f[f.length - 1] === "") f.pop();
  const v = (i: number): string => f[i] ?? "";
  const d = (i: number): string => (v(i) === "-" ? "" : v(i));
  return { head: v(0), base: v(1), state: v(2), ci: d(3), at: v(4), commit: d(5), url: d(6), mergeable: d(7), review: d(8), waiting: d(9) };
}

/** `forgecache_entry <cache> <head> <base>`: the first line from <head> into <base>, or NO_ENTRY. */
export function cacheEntry(cache: readonly string[], head: string, base: string): CacheEntry {
  if (cache.length === 0 || head === "" || base === "") return NO_ENTRY;
  const front = `${head}\t${base}\t`;
  for (const line of cache) if (line.startsWith(front)) return parseEntry(line);
  return NO_ENTRY;
}

/**
 * `forgecache_entry_url <cache> <url>`: the first line with <url> as a column after the first, whole (a tab before it and a
 * tab or the line's end after), or NO_ENTRY; `-` is no address.
 */
export function cacheEntryUrl(cache: readonly string[], url: string): CacheEntry {
  if (cache.length === 0 || url === "" || url === "-") return NO_ENTRY;
  const needle = `\t${url}`;
  for (const line of cache) {
    let at = line.indexOf(needle);
    while (at >= 0) {
      const next = line.charAt(at + needle.length);
      if (next === "\t" || next === "") return parseEntry(line);
      at = line.indexOf(needle, at + needle.length);
    }
  }
  return NO_ENTRY;
}
