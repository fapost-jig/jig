// The git questions about refs that `jig spec` and the writes in Jig's own tree ask (scripts/lib/spec.sh, common.sh,
// owntree.sh): every call goes through `ctx.exec`.

import type { Ctx } from "../context.ts";
import { git, text } from "../exec.ts";

export type GitCtx = Pick<Ctx, "root" | "exec">;

/** `_spec_sha <ref>`: the commit <ref> names, or "". */
export async function sha(ctx: GitCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** `git merge-base --is-ancestor <a> <b>`. */
export async function isAncestor(ctx: GitCtx, a: string, b: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b]);
  return r.code === 0;
}

/** `git symbolic-ref --quiet --short HEAD`, asked now (a switch changes it); "" when HEAD is detached. */
export async function headBranch(ctx: GitCtx): Promise<string> {
  const r = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** `git check-ref-format --branch <name>` succeeds. */
export async function branchNameOk(ctx: GitCtx, name: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["check-ref-format", "--branch", name]);
  return r.code === 0;
}

/** `jig_base_ref_v`: `refs/remotes/origin/<name>`, else `refs/heads/<name>`, else "". */
export async function baseRef(ctx: GitCtx, name: string): Promise<string> {
  if (name === "") return "";
  if ((await sha(ctx, `refs/remotes/origin/${name}`)) !== "") return `refs/remotes/origin/${name}`;
  if ((await sha(ctx, `refs/heads/${name}`)) !== "") return `refs/heads/${name}`;
  return "";
}

/** `jig_git_show_path <ref> <path>`: the file at <ref> as a byte string, or undefined. */
export async function showPath(ctx: GitCtx, ref: string, path: string): Promise<string | undefined> {
  const s = await sha(ctx, ref);
  if (s === "") return undefined;
  const r = await git(ctx, ctx.root, ["show", `${s}:${path}`]);
  return r.code === 0 ? r.stdout.toString("latin1") : undefined;
}

/** `git rev-list --count <range>`, or undefined. */
export async function countCommits(ctx: GitCtx, range: string): Promise<number | undefined> {
  const r = await git(ctx, ctx.root, ["rev-list", "--count", range]);
  if (r.code !== 0) return undefined;
  const n = Number(text(r.stdout).trim());
  return Number.isFinite(n) ? n : undefined;
}

/** `git merge-base <a> <b>`, or "". */
export async function mergeBase(ctx: GitCtx, a: string, b: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["merge-base", a, b]);
  return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
}

/** `ot_touched_equal <tip> <base-ref>`: every path the branch changed reads the same on the base. */
export async function touchedEqual(ctx: GitCtx, tip: string, base: string): Promise<boolean> {
  const mb = await mergeBase(ctx, tip, base);
  if (mb === "") return false;
  const d = await git(ctx, ctx.root, ["diff", "--name-only", "--no-renames", mb, tip]);
  const files = d.code === 0 ? text(d.stdout).split("\n").filter((l) => l !== "") : [];
  if (files.length === 0) return false;
  const q = await git(ctx, ctx.root, ["diff", "--quiet", base, tip, "--", ...files]);
  return q.code === 0;
}
