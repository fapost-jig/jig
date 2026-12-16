// The forge cache, `<project>/.ai/runtime/forge-cache`: what the last `jig housekeeping` read from the forge about pull
// requests, one tab-separated line each, newest first (`<head> <base> <state> <ci> <fetched_at> <commit> <url> ...`).
// Read here exactly as 0.51.2 reads it (`forgecache_read`): comment and empty lines left out, nothing when there is no file.
// Never fetched from here: no forge is asked. `forgeCacheNote` is the one writer beside the reader: a line a Jig command
// puts in after its own forge action, from what it already knows (housekeeping and `jig refresh --forge` write it whole).

import { nowUtc } from "../clock.ts";
import type { Ctx } from "../context.ts";
import { ownPid } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { isSymlink, physicalDir, readDataLines } from "../storage/files.ts";
import { mkdirsOk, move, writeOk } from "../storage/housekeeping.ts";
import { recordChanged } from "../task/written.ts";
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
  /** When the review was asked of the forge (GitLab's staging merge requests only), "" where the line holds none. */
  readonly reviewedAt: string;
}

/** No line: what `_forgecache_clear` leaves. */
export const NO_ENTRY: CacheEntry = { head: "", base: "", state: "", ci: "", at: "", commit: "", url: "", mergeable: "", review: "", waiting: "", reviewedAt: "" };

/** `_forgecache_parse <line>`: `read -r` with IFS a tab, so leading and trailing tabs go and a run of tabs is one. */
function parseEntry(line: string): CacheEntry {
  const f = line.split(/\t+/);
  if (f[0] === "") f.shift();
  if (f.length > 0 && f[f.length - 1] === "") f.pop();
  const v = (i: number): string => f[i] ?? "";
  const d = (i: number): string => (v(i) === "-" ? "" : v(i));
  return { head: v(0), base: v(1), state: v(2), ci: d(3), at: v(4), commit: d(5), url: d(6), mergeable: d(7), review: d(8), waiting: d(9), reviewedAt: d(10) };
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

/** What a Jig command knows of one pull request after its own forge action; every field but `state` may be left out. */
export interface ForgeNote {
  readonly url?: string;
  readonly head?: string;
  readonly base?: string;
  readonly state: "open" | "merged" | "closed";
  readonly commit?: string;
  readonly ci?: string;
  readonly mergeable?: string;
  readonly review?: string;
  readonly waiting?: string;
}

/** The header every writer of the cache puts on top. */
export const FORGE_CACHE_HEADER = "# jig forge cache: <head> <base> <state> <ci> <fetched_at> <head-commit> <url> <mergeable> <review> <waiting_for> [<reviewed_at>], written by jig housekeeping, jig refresh --forge and Jig's own forge actions\n";

const dash = (v: string | undefined, ok: (w: string) => boolean = (w) => !/[ \t\n\v\f\r]/.test(w)): string => (v === undefined || v === "" || v === "null" || !ok(v) ? "-" : v);

/**
 * `forgecache_record`, widened: one pull request this command has just acted on at the top of the forge cache, in place of
 * every line for the same head and base (found by `url` when the note has one, else by head and base). Its facts come from
 * the note, else from the line it replaces — the checks, mergeability and review only when that line was open at the same
 * commit, since a new commit means new checks. Written into whatever file `forgeCacheFile` resolves to, the owner's cache
 * from a worktree that borrows its tasks directory too (autopilot ships from such worktrees). Never asks the forge and
 * never fails the command: whatever goes wrong, nothing is written.
 */
export async function forgeCacheNote(ctx: Pick<Ctx, "root" | "exec" | "clock">, note: ForgeNote): Promise<void> {
  try {
    const file = await forgeCacheFile(ctx);
    const cache = readDataLines(file);
    const old = (note.url ?? "") !== "" ? cacheEntryUrl(cache, note.url as string) : cacheEntry(cache, note.head ?? "", note.base ?? "");
    const head = note.head ?? old.head;
    const base = note.base ?? old.base;
    if (head === "" || base === "" || /[\t\n]/.test(head + base)) return;
    const commit = dash(note.commit !== undefined && note.commit !== "" ? note.commit : old.commit, (w) => /^[0-9a-f]+$/.test(w));
    const url = dash(note.url !== undefined && note.url !== "" ? note.url : old.url);
    let ci = "-";
    let mergeable = "-";
    let review = "-";
    let waiting = "-";
    let reviewedAt = "";
    if (note.state === "open") {
      const carry = old.head !== "" && old.state === "open" && (old.commit === "" ? "-" : old.commit) === commit;
      ci = dash(note.ci ?? (carry ? old.ci : undefined), (w) => ["green", "red", "pending", "none"].includes(w));
      mergeable = dash(note.mergeable ?? (carry ? old.mergeable : undefined), (w) => w === "mergeable" || w === "conflicting");
      const word = (w: string): boolean => ["approved", "changes", "waiting", "none"].includes(w);
      if (note.review !== undefined) {
        review = dash(note.review, word);
        waiting = review === "waiting" ? dash(note.waiting) : "-";
      } else if (carry) {
        review = dash(old.review, word);
        waiting = review === "waiting" ? dash(old.waiting) : "-";
        reviewedAt = review === "-" ? "" : old.reviewedAt;
      }
    }
    const row = `${head}\t${base}\t${note.state}\t${ci}\t${nowUtc(ctx.clock)}\t${commit}\t${url}\t${mergeable}\t${review}\t${waiting}${reviewedAt !== "" ? `\t${reviewedAt}` : ""}`;
    const rest = cache.filter((l) => {
      const f = l.split("\t");
      if (f[0] === head && f[1] === base) return false;
      return old.head === "" || !(f[0] === old.head && f[1] === old.base);
    });
    const tmp = `${file}.tmp.${ownPid()}`;
    if (!mkdirsOk(paths.dirname(file))) return;
    if (!writeOk(tmp, `${FORGE_CACHE_HEADER}${[row, ...rest].map((r) => `${r}\n`).join("")}`)) return;
    move(tmp, file);
    recordChanged(ctx, () => undefined);
  } catch {
    // A note is a courtesy to the board: the command it follows has already succeeded.
  }
}
