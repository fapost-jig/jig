// What `jig spec` reads of the project beside the spec's own files (scripts/lib/spec.sh, common.sh, hklog.sh,
// owntree.sh): which specs there are, which tasks are known to have merged, where the current roadmap of a spec with
// an open epic is, and the edit of a spec still waiting in Jig's own tree.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot, oddCommon } from "../storage/revision.ts";
import { isDir, isFile, readByteString, subdirNames } from "../storage/spec.ts";
import { validTaskId } from "../storage/state-read.ts";
import { baseRef, branchNameOk, countCommits, headBranch, isAncestor, sha, touchedEqual } from "./git.ts";
import type { GitCtx } from "./git.ts";
import { awkLines, epicLine } from "./roadmap.ts";

export const AI_DIR = ".ai";

/** `jig_valid_id`: the grammar of a task id and a spec id. */
export function validId(id: string): boolean {
  return validTaskId(id);
}

/** `spec_dir`: `<project>/.ai/specs`. */
export function specsDir(root: string): string {
  return paths.join(root, AI_DIR, "specs");
}

/** `spec_ids`: the valid ids of the directories under `.ai/specs/`, in glob order. */
export function specIds(root: string): string[] {
  return subdirNames(specsDir(root)).filter(validId);
}

/** The base branch, `git.base_branch` (`main` when unset). */
export function baseBranch(ctx: JigCtx): string {
  return cfg(ctx, ctx.keys, "git.base_branch", "main");
}

/** A roadmap's epic line, "" when it declares none, cannot be read or disagrees with itself (the callers' `|| line=""`). */
export function epicOf(file: string): string {
  if (!isFile(file)) return "";
  const text = readByteString(file);
  if (text === undefined) return "";
  return epicLine(text) ?? "";
}

/** The branch of an epic line ("<branch> open|finished"). */
export function epicBranch(line: string): string {
  return line.slice(0, line.lastIndexOf(" "));
}

/** The state of an epic line. */
export function epicState(line: string): string {
  return line.slice(line.lastIndexOf(" ") + 1);
}

export type RoadmapRef = { readonly rc: 0; readonly ref: string; readonly source: string } | { readonly rc: 1 | 2 };

/**
 * `jig_spec_roadmap_ref_v`: where the current roadmap of spec <id> is read. `ref` "" when this checkout's copy is current;
 * rc 1 when its open epic has no ref here, 2 when git rejects the epic's name.
 */
export async function roadmapRef(ctx: GitCtx, id: string, here?: string): Promise<RoadmapRef> {
  const line = epicOf(paths.join(specsDir(ctx.root), id, "roadmap.md"));
  if (line === "" || epicState(line) === "finished") return { rc: 0, ref: "", source: "" };
  // The line is bytes read from the file; git is asked with the name as text.
  const branch = Buffer.from(epicBranch(line), "latin1").toString("utf8");
  const head = here ?? (await headBranch(ctx));
  if (branch === head) return { rc: 0, ref: "", source: "" };
  if (!(await branchNameOk(ctx, branch))) return { rc: 2 };
  const ref = await baseRef(ctx, branch);
  if (ref === "") return { rc: 1 };
  return { rc: 0, ref, source: ref.startsWith("refs/remotes/") ? `${branch} as of the last fetch` : branch };
}

// --- the tasks known to have merged ------------------------------------------------------------------------

/** The ids whose first `status:` line in `<tasks>/<id>/state` says `consolidated`, in glob order. */
function closedTaskIds(ws: string): string[] {
  const out: string[] = [];
  for (const d of subdirNames(ws)) {
    const f = paths.join(ws, d, "state");
    if (!isFile(f)) continue;
    const text = readByteString(f);
    if (text === undefined) continue;
    for (const line of awkLines(text)) {
      if (!line.startsWith("status:")) continue;
      const v = line.replace(/^status:[ \t\n\v\f\r]*/, "").replace(/[ \t\n\v\f\r]+$/, "");
      if (v === "consolidated") out.push(d);
      break;
    }
  }
  return out;
}

/** The fields of a log line as awk splits it by default: runs of blanks and tabs, none empty. */
function fields(line: string): string[] {
  return line.split(/[ \t\n]+/).filter((f) => f !== "");
}

/** `hklog_ids ' remote=merged( |$)'`: the tasks the newest housekeeping run of this checkout found merged. */
function housekeepingMerged(root: string): string[] {
  const text = readByteString(paths.join(root, AI_DIR, "runtime", "housekeeping.log"));
  if (text === undefined) return [];
  const lines = awkLines(text);
  let start = 0;
  for (let i = 0; i < lines.length; i++) if ((lines[i] as string).startsWith("--- run ")) start = i;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines.slice(start)) {
    if (line.startsWith("--- run ")) {
      seen.clear();
      out.length = 0;
      continue;
    }
    if (!/ remote=merged( |$)/.test(line)) continue;
    for (const f of fields(line)) {
      if (!f.startsWith("task=")) continue;
      const id = f.slice(5);
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/** `hklog_purged_merged_ids`: the tasks of every purge line of the clone's log that says `remote=merged`. */
function purgedMerged(root: string): string[] {
  const text = readByteString(paths.join(cloneRoot(root), AI_DIR, "runtime", "housekeeping.log"));
  if (text === undefined) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of awkLines(text)) {
    if (!/ action=purge( |$)/.test(line) || !/ remote=merged( |$)/.test(line)) continue;
    for (const f of fields(line)) {
      if (!f.startsWith("task=")) continue;
      const id = f.slice(5);
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
      break;
    }
  }
  return out;
}

/**
 * `spec_merged_task_ids`: the tasks known to have merged, each with the source that told: `closed` for a closed
 * workspace, then `housekeeping` for an id the newest run found merged and one a purge line records, in that order.
 */
export function mergedTaskWhy(root: string): Map<string, "closed" | "housekeeping"> {
  const ws = paths.join(root, AI_DIR, "workspace", "tasks");
  const why = new Map<string, "closed" | "housekeeping">();
  for (const id of closedTaskIds(ws)) why.set(id, "closed");
  for (const id of housekeepingMerged(root)) if (!why.has(id)) why.set(id, "housekeeping");
  for (const id of purgedMerged(root)) {
    if (validId(id) && !isDir(paths.join(ws, id)) && !why.has(id)) why.set(id, "housekeeping");
  }
  return why;
}

/** `spec_merged_task_ids`, as a set. */
export function mergedTaskIds(root: string): Set<string> {
  return new Set(mergedTaskWhy(root).keys());
}

// --- a write waiting in Jig's own tree ------------------------------------------------------------------------

/** `ot_records_dir`: the records of writes in Jig's own tree. */
export function recordsDir(root: string): string {
  const common = oddCommon(root);
  if (common !== undefined) return paths.join(common, "jig", "writes");
  return paths.join(cloneRoot(root), AI_DIR, "runtime", "writes");
}

export interface Waiting {
  readonly branch: string;
  readonly base: string;
  readonly tip: string;
  readonly commits: number;
  readonly pushed: boolean;
  readonly pr: string;
}

/** `ot_waiting spec:<id>`: the edit of the spec that has not reached its base, or undefined. */
export async function specWaiting(ctx: GitCtx, id: string): Promise<Waiting | undefined> {
  if (!validId(id)) return undefined;
  const file = paths.join(recordsDir(ctx.root), `spec-${id}`);
  if (!isFile(file)) return undefined;
  const text = readByteString(file);
  if (text === undefined) return undefined;
  let branch = "";
  let base = "";
  let pr = "";
  let merged = "0";
  let ended = "";
  for (const key of awkLines(text)) {
    const at = key.indexOf(": ");
    const value = at < 0 ? key : key.slice(at + 2);
    const has = value !== key;
    if (key.startsWith("branch:")) branch = value;
    else if (key.startsWith("base:")) base = value;
    else if (key.startsWith("pr:")) {
      if (has) pr = value;
    } else if (key.startsWith("merged:")) merged = value;
    else if (key.startsWith("ended:")) {
      if (has) ended = value;
    }
  }
  if (branch === "") return undefined;
  if (merged === "1" || ended !== "") return undefined;
  let tip = await sha(ctx, `refs/heads/${branch}`);
  if (tip === "") tip = await sha(ctx, `refs/remotes/origin/${branch}`);
  if (tip === "") return undefined;
  const sent = await sha(ctx, `refs/remotes/origin/${branch}`);
  const pushed = sent !== "" && (await isAncestor(ctx, tip, sent));
  const bref = await baseRef(ctx, base);
  let commits = 0;
  if (bref !== "") {
    if ((await isAncestor(ctx, tip, bref)) || (await touchedEqual(ctx, tip, bref))) return undefined;
    commits = (await countCommits(ctx, `${bref}..${tip}`)) ?? 0;
  }
  return { branch, base, tip, commits, pushed, pr };
}

/** What a walk over every spec reads once (_spec_merged_memo): the merged tasks, the base ref and the records' directory. */
export interface Memo {
  readonly merged: Set<string>;
  readonly baseRef: string;
  readonly recDir: string;
}

export async function mergedMemo(ctx: JigCtx): Promise<Memo> {
  const merged = mergedTaskIds(ctx.root);
  if (merged.size === 0) return { merged, baseRef: "", recDir: "" };
  return { merged, baseRef: await baseRef(ctx, baseBranch(ctx)), recDir: recordsDir(ctx.root) };
}
