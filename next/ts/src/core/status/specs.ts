// The specifications as `jig status` reports them (`spec_count`, `spec_epic_status`, `spec_merged_unchecked_rows`,
// `spec_draft_count`, `spec_phase_rows` of scripts/lib/spec.sh). The spec module reads files as byte strings (one char
// per byte); what is printed here is turned back into text.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isFile, readDir } from "../storage/status.ts";
import { baseRef, branchNameOk, countCommits, showPath } from "../spec/git.ts";
import { draftRoot } from "../spec/draft.ts";
import { checkedThere } from "../spec/list.ts";
import { baseBranch, epicBranch, epicOf, epicState, mergedMemo, roadmapRef, specIds, specsDir, validId } from "../spec/project.ts";
import { notOnBaseLine, specsOnlyOnEpics } from "../spec/onepic.ts";
import { phaseCounts } from "../spec/roadmap.ts";
import type { CountRow } from "../spec/roadmap.ts";
import { readByteString } from "../storage/spec.ts";

/** A byte string (one char per byte) as text. */
export function u(s: string): string {
  return Buffer.from(s, "latin1").toString("utf8");
}

/** `spec_epic_status`: a line per open epic, with how far it is behind the base. */
export async function epicStatus(ctx: JigCtx): Promise<string[]> {
  const out: string[] = [];
  const root = specsDir(ctx.root);
  const def = baseBranch(ctx);
  for (const id of specIds(ctx.root)) {
    const roadmap = paths.join(root, id, "roadmap.md");
    if (!isFile(roadmap)) continue;
    const line = epicOf(roadmap);
    if (line === "" || epicState(line) !== "open") continue;
    const branch = u(epicBranch(line));
    const epicRef = (await branchNameOk(ctx, branch)) ? await baseRef(ctx, branch) : "";
    if (epicRef === "") {
      out.push(`epic: ${id} on ${branch}, branch missing`);
      continue;
    }
    const base = await baseRef(ctx, def);
    if (base === "") {
      out.push(`epic: ${id} on ${branch}`);
      continue;
    }
    const behind = await countCommits(ctx, `${epicRef}..${base}`);
    out.push(behind !== undefined ? `epic: ${id} on ${branch}, ${behind} commits behind ${def}` : `epic: ${id} on ${branch}`);
  }
  return out;
}

/** `spec_merged_unchecked_rows`: per spec, the items its roadmap still shows unchecked although their task merged. */
async function mergedUnchecked(ctx: JigCtx): Promise<Array<[string, number]>> {
  const memo = await mergedMemo(ctx);
  if (memo.merged.size === 0) return [];
  const root = specsDir(ctx.root);
  const out: Array<[string, number]> = [];
  for (const id of specIds(ctx.root)) {
    const roadmap = paths.join(root, id, "roadmap.md");
    if (!isFile(roadmap)) continue;
    const rr = await roadmapRef(ctx, id);
    if (rr.rc !== 0) continue;
    let rows: CountRow[];
    let there = new Set<string>();
    if (rr.ref !== "") {
      rows = phaseCounts((await showPath(ctx, rr.ref, `.ai/specs/${id}/roadmap.md`)) ?? "", memo.merged, true);
    } else {
      rows = phaseCounts(readByteString(roadmap) ?? "", memo.merged, true);
      there = await checkedThere(ctx, memo, id, roadmap, rows);
    }
    let n = 0;
    for (const r of rows) if (r.kind === "item" && !r.checked && r.done && !there.has(r.task)) n++;
    if (n > 0) out.push([id, n]);
  }
  return out;
}

/** `spec_draft_count`: the idea drafts kept on disk. */
export function draftCount(ctx: JigCtx): number {
  const root = draftRoot(ctx.root);
  return (readDir(root) ?? []).filter((d) => validId(d) && isFile(paths.join(root, d, "draft.md"))).length;
}

/** The report's spec lines: the count, the open epics, the roadmaps behind, the drafts. */
export async function specLines(ctx: JigCtx): Promise<string[]> {
  const out: string[] = [];
  const n = specIds(ctx.root).length;
  if (n > 0) {
    out.push(`specs: ${n} (jig spec list)`);
    out.push(...(await epicStatus(ctx)));
    for (const [sid, sn] of await mergedUnchecked(ctx)) {
      out.push(`roadmap behind: ${sid} — ${sn} merged but unchecked (jig spec item check ${sid} --merged)`);
    }
  } else {
    out.push("specs: none");
  }
  const base = baseBranch(ctx);
  for (const s of await specsOnlyOnEpics(ctx)) out.push(notOnBaseLine(s, base));
  const drafts = draftCount(ctx);
  if (drafts > 0) out.push(`drafts: ${drafts} (jig spec draft list)`);
  return out;
}

/** One phase of `spec_phase_rows`: the spec, the phase's counts, and the ref its roadmap was read from ("" for here). */
export interface PhaseLine {
  readonly id: string;
  readonly phase: string;
  readonly title: string;
  readonly done: number;
  readonly total: number;
  readonly filed: number;
  readonly fog: number;
  readonly source: string;
}

/** `spec_phase_rows`: every spec's phases, its roadmap read where its current copy is. */
export async function phaseRows(ctx: JigCtx): Promise<PhaseLine[]> {
  const memo = await mergedMemo(ctx);
  const root = specsDir(ctx.root);
  const out: PhaseLine[] = [];
  for (const id of specIds(ctx.root)) {
    const roadmap = paths.join(root, id, "roadmap.md");
    if (!isFile(roadmap)) continue;
    const rr = await roadmapRef(ctx, id);
    if (rr.rc !== 0) continue;
    const text = rr.ref !== "" ? ((await showPath(ctx, rr.ref, `.ai/specs/${id}/roadmap.md`)) ?? "") : (readByteString(roadmap) ?? "");
    for (const r of phaseCounts(text, memo.merged, false)) {
      if (r.kind !== "phase") continue;
      out.push({ id, phase: u(r.phase), title: u(r.title), done: r.done, total: r.total, filed: r.filed, fog: r.fog, source: rr.ref !== "" ? rr.source : "" });
    }
  }
  return out;
}
