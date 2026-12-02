// The three counts that cost seconds (`_status_counts`, `_status_counts_read`, `_status_counts_save` of
// scripts/lib/status.sh): knowledge awaiting a decision, linked sources changed since acceptance, and what `jig upgrade`
// would install. A full report computes them; the page's redraw after a write reuses the last full run's answers from
// `.ai/runtime/status-counts` and says how old they are.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { upgradePending } from "../install/upgrade.ts";
import { landedPaths } from "../knowledge/decidable.ts";
import { allDocs, fmGet } from "../knowledge/doc.ts";
import { sourceStates } from "../knowledge/stale.ts";
import { paths } from "../os/paths.ts";
import { makeDirs, readText, writeViaTemp } from "../storage/status.ts";
import { revisionBump } from "../storage/revision.ts";

export interface Counts {
  /** Knowledge documents awaiting a decision; undefined: unknown. */
  readonly proposals: number | undefined;
  /** Linked sources changed since acceptance; undefined: unknown. */
  readonly sources: number | undefined;
  /** Items `jig upgrade` would install; undefined: cannot tell. */
  readonly pending: number | undefined;
  /** The UTC time the counts were taken. */
  readonly at: string;
}

function countsFile(root: string): string {
  return paths.join(root, ".ai", "runtime", "status-counts");
}

/** `km_proposed_count`: the proposed documents, but those origin's base already decided. */
export async function proposedCount(ctx: JigCtx): Promise<number> {
  const landed = new Set(await landedPaths(ctx));
  let n = 0;
  for (const d of allDocs(ctx)) {
    if (!d.has || fmGet(d, "status") !== "proposed") continue;
    if (landed.has(d.rel)) continue;
    n++;
  }
  return n;
}

/** `km_changed_sources_count`: the stubs whose source changed or was never recorded, but those already landed. */
export async function changedSourcesCount(ctx: JigCtx): Promise<number> {
  const landed = new Set(await landedPaths(ctx));
  let n = 0;
  for (const s of await sourceStates(ctx)) {
    if (s.state !== "changed" && s.state !== "unrecorded") continue;
    if (landed.has(s.doc.rel)) continue;
    n++;
  }
  return n;
}

/** `_status_counts`: the three counts, now. */
export async function computeCounts(ctx: JigCtx): Promise<Counts> {
  const proposals = await proposedCount(ctx);
  const sources = await changedSourcesCount(ctx);
  const p = await upgradePending(ctx);
  return { proposals, sources, pending: p.code === 0 ? p.lines.length : undefined, at: nowUtc(ctx.clock) };
}

function number(v: string): number | undefined {
  return /^[0-9]+$/.test(v) ? Number(v) : undefined;
}

/** `_status_counts_read`: the counts the last full run saved, or undefined when there are none. */
export function readCounts(ctx: JigCtx): Counts | undefined {
  const text = readText(countsFile(ctx.root));
  if (text === undefined) return undefined;
  let at = "";
  let proposals = "";
  let sources = "";
  let pending = "";
  for (const line of text.split("\n")) {
    const value = line.includes(": ") ? line.slice(line.indexOf(": ") + 2) : line;
    if (line.startsWith("at: ")) at = value;
    else if (line.startsWith("proposals: ")) proposals = value;
    else if (line.startsWith("sources_changed: ")) sources = value;
    else if (line.startsWith("pending: ")) pending = value;
  }
  return { proposals: number(proposals), sources: number(sources), pending: number(pending), at };
}

function shown(n: number | undefined): string {
  return n === undefined ? "unknown" : String(n);
}

/**
 * `_status_counts_save`: write the counts for the next redraw, through a temporary file. New counts raise the clone's
 * revision (`jig status --json` reports them); `at:` alone moving raises nothing. Returns the warning of a revision
 * that could not be raised, if any.
 */
export function saveCounts(ctx: JigCtx, c: Counts): string | undefined {
  const file = countsFile(ctx.root);
  try {
    makeDirs(paths.dirname(file));
  } catch {
    return undefined;
  }
  const old = readText(file);
  const before = old === undefined ? undefined : old.split("\n").filter((l) => !l.startsWith("at: ")).join("\n").replace(/\n+$/, "");
  const after = `proposals: ${shown(c.proposals)}\nsources_changed: ${shown(c.sources)}\npending: ${shown(c.pending)}`;
  if (!writeViaTemp(file, `at: ${c.at}\n${after}\n`)) return undefined;
  if (before === after) return undefined;
  return revisionBump(ctx.root, ctx.clock).warning;
}
