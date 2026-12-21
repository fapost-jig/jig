// An epic whose spec is only on its own branch: `.ai/specs/<id>/` on `epic/<id>`, none in this working copy, and the base
// never had it. Jig reads specs from the working copy, so such an epic — cut by hand, or by a Jig older than the declaration
// on the base (ADR-0040) — is invisible to `jig spec list` and `jig status` until its spec is declared on the base. Status,
// doctor and the refusals of the spec commands say so here, with the way out. Read from local refs only: no fetch, no forge.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { epicOpen, hasSpec } from "../staging/epics.ts";
import { isDir } from "../storage/spec.ts";
import { baseRef, isAncestor } from "./git.ts";
import { AI_DIR, baseBranch, specsDir, validId } from "./project.ts";

/** A spec only its epic's branch has. */
export interface EpicOnlySpec {
  readonly id: string;
  /** `epic/<id>`. */
  readonly branch: string;
  /** Where it was read: `refs/remotes/origin/epic/<id>`, else `refs/heads/epic/<id>`. */
  readonly ref: string;
}

const ORIGIN = "refs/remotes/origin/epic/";
const LOCAL = "refs/heads/epic/";

/** The ref as a person reads it: `origin/epic/<id>`, or `epic/<id> (local)`. */
function shown(s: EpicOnlySpec): string {
  return s.ref.startsWith(ORIGIN) ? `origin/${s.branch}` : `${s.branch} (local)`;
}

/** What is wrong, after the spec's id: `its spec is only on <ref>`. */
function where(s: EpicOnlySpec): string {
  return `its spec is only on ${shown(s)}`;
}

/** The way out: the pull request that declares the spec on the base. */
export function declareFix(s: EpicOnlySpec, base: string): string {
  return `declare it on ${base}: a pull request that adds ${AI_DIR}/specs/${s.id}/ (its roadmap.md with the line \`Epic: ${s.branch}\`) to ${base}`;
}

/** The line `jig status` prints, and the warning `jig doctor` gives. */
export function notOnBaseLine(s: EpicOnlySpec, base: string): string {
  return `epic not on base: ${s.id} — ${where(s)}, so Jig cannot see this epic; ${declareFix(s, base)}`;
}

/** The detail of the status page's item: the spec and where it is. */
export function notOnBaseDetail(s: EpicOnlySpec): string {
  return `${s.id}: ${where(s)}`;
}

/** Whether the spec at <ref> is an epic only its branch has, over the base at <base>. */
async function onlyThere(ctx: JigCtx, ref: string, id: string, base: string): Promise<boolean> {
  if (!validId(id) || isDir(paths.join(specsDir(ctx.root), id))) return false;
  if (!(await hasSpec(ctx, ref, id)) || (await hasSpec(ctx, base, id))) return false;
  if (await isAncestor(ctx, ref, base)) return false;
  return epicOpen(ctx, ref, base, id);
}

/**
 * The epics whose spec only their branch has, by id: every `epic/<id>` of origin, then a local one origin does not have, whose
 * tree holds `.ai/specs/<id>/roadmap.md` while this working copy has no `.ai/specs/<id>/` and the base never had it, and whose
 * work the base does not have (`epicOpen`). Nothing without a base ref. One git call when there is no epic branch.
 */
export async function specsOnlyOnEpics(ctx: JigCtx): Promise<EpicOnlySpec[]> {
  const r = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname)", ORIGIN, LOCAL]);
  if (r.code !== 0) return [];
  const refs = text(r.stdout)
    .split("\n")
    .filter((l) => l !== "");
  if (refs.length === 0) return [];
  const base = await baseRef(ctx, baseBranch(ctx));
  if (base === "") return [];
  const byId = new Map<string, string>();
  for (const ref of refs) {
    const id = ref.startsWith(ORIGIN) ? ref.slice(ORIGIN.length) : ref.slice(LOCAL.length);
    if (!byId.has(id) || ref.startsWith(ORIGIN)) byId.set(id, ref);
  }
  const out: EpicOnlySpec[] = [];
  for (const id of [...byId.keys()].sort()) {
    const ref = byId.get(id) as string;
    if (await onlyThere(ctx, ref, id, base)) out.push({ id, branch: `epic/${id}`, ref });
  }
  return out;
}

/**
 * The hint a spec command adds to its refusal of <id> when this working copy has no such spec and its epic's branch has it:
 * a line of its own, or "" when there is no such branch.
 */
export async function epicOnlyHint(ctx: JigCtx, id: string): Promise<string> {
  if (!validId(id)) return "";
  const base = await baseRef(ctx, baseBranch(ctx));
  if (base === "") return "";
  for (const ref of [`${ORIGIN}${id}`, `${LOCAL}${id}`]) {
    if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code !== 0) continue;
    if (!(await onlyThere(ctx, ref, id, base))) return "";
    const s: EpicOnlySpec = { id, branch: `epic/${id}`, ref };
    return `hint: ${id} — ${where(s)}, so Jig cannot see this epic; ${declareFix(s, baseBranch(ctx))}`;
  }
  return "";
}

/** <message>, with the hint on a line of its own when <id> is an epic only its branch has. */
export async function withEpicHint(ctx: JigCtx, id: string, message: string): Promise<string> {
  const hint = await epicOnlyHint(ctx, id);
  return hint === "" ? message : `${message}\n${hint}`;
}
