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

/** One line of the cache, its columns read (`_forgecache_parse`): a `-` is read as empty. */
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

function parseEntry(line: string): CacheEntry {
  const f = line.split("\t");
  const d = (i: number): string => {
    const v = f[i] ?? "";
    return v === "-" ? "" : v;
  };
  return { head: f[0] ?? "", base: f[1] ?? "", state: f[2] ?? "", ci: d(3), at: f[4] ?? "", commit: d(5), url: d(6), mergeable: d(7), review: d(8), waiting: d(9) };
}

/** `forgecache_entry <cache> <head> <base>`: the newest line for a pull request from <head> into <base>, or undefined. */
export function cacheEntry(cache: readonly string[], head: string, base: string): CacheEntry | undefined {
  if (cache.length === 0 || head === "" || base === "") return undefined;
  for (const line of cache) if (line.startsWith(`${head}\t${base}\t`)) return parseEntry(line);
  return undefined;
}

/**
 * `forgecache_upgrades <cache> <base>`: the pull requests of Jig's upgrade branches (`jig/upgrade-*`) into <base>, the
 * newest of each branch only: its branch, state, fetched_at and url (`-` when the cache does not know it).
 */
export function cacheUpgrades(cache: readonly string[], base: string): Array<{ branch: string; state: string; at: string; url: string }> {
  const out: Array<{ branch: string; state: string; at: string; url: string }> = [];
  if (cache.length === 0 || base === "") return out;
  const seen = new Set<string>();
  for (const line of cache) {
    const f = line.split("\t");
    const b = f[0] ?? "";
    if ((f[1] ?? "") !== base || !b.startsWith("jig/upgrade-") || b.length <= 12 || seen.has(b)) continue;
    seen.add(b);
    const u = f[6] ?? "";
    out.push({ branch: b, state: f[2] ?? "", at: f[4] ?? "", url: u === "" ? "-" : u });
  }
  return out;
}
