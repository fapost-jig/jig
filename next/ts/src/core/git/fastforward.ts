// `jig_base_fast_forward <base>` (scripts/lib/common.sh): fast-forward the base to origin's, the only move it ever
// makes — `merge --ff-only` where it is checked out here (git itself refuses to touch changes a fast-forward would
// overwrite), `git branch -f` where it is checked out nowhere; elsewhere, ahead, diverged or missing, nothing moves.
// Shared by `jig refresh` and, once ported, `jig upgrade`.

import type { Ctx } from "../context.ts";
import { git, text } from "../exec.ts";

export interface FastForward {
  /** fast-forwarded, up-to-date, missing, diverged, blocked-by-changes or checked-out-elsewhere. */
  readonly outcome: string;
  readonly from: string;
  readonly to: string;
  readonly message: string;
  /** The worktree the base is checked out in, when that is why it did not move. */
  readonly where: string;
}

type GitCtx = Pick<Ctx, "root" | "exec">;

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** Lines without the blank ones (`sed '/^[[:space:]]*$/d'`), chomped. */
function nonBlank(s: string): string {
  return s
    .split("\n")
    .filter((l) => /[^\s]/.test(l))
    .join("\n");
}

async function sha(ctx: GitCtx, ref: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? chomp(text(r.stdout)) : "";
}

/** `jig_branch_worktree <branch>`: the worktree it is checked out in, "" for none, "?" when git cannot list them. */
export async function branchWorktree(ctx: GitCtx, branch: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return "?";
  let wt = "";
  for (const line of chomp(text(r.stdout)).split("\n")) {
    if (line.startsWith("worktree ")) wt = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return wt;
  }
  return "";
}

export async function baseFastForward(ctx: GitCtx, base: string): Promise<FastForward> {
  const originSha = await sha(ctx, `refs/remotes/origin/${base}`);
  const localSha = await sha(ctx, `refs/heads/${base}`);
  const at = (outcome: string, message = "", to = localSha, where = ""): FastForward => ({ outcome, from: localSha, to, message, where });
  if (originSha === "" || localSha === "") {
    return at("missing", originSha === "" ? `origin/${base} is not known here` : `there is no branch ${base} here`);
  }
  if (localSha === originSha) return at("up-to-date");
  if ((await git(ctx, ctx.root, ["merge-base", "--is-ancestor", localSha, originSha])).code !== 0) {
    return at("diverged", `${base} here has commits origin/${base} does not have, so it cannot be fast-forwarded`);
  }
  const h = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "HEAD"]);
  const here = h.code === 0 ? chomp(text(h.stdout)) : "";
  if (here === `refs/heads/${base}`) {
    const m = await git(ctx, ctx.root, ["-c", "merge.autoStash=false", "merge", "--ff-only", "-q", originSha]);
    if (m.code === 0) return at("fast-forwarded", "", originSha);
    const msg = nonBlank(text(m.stderr) + text(m.stdout));
    return at("blocked-by-changes", msg !== "" ? msg : `git refused to fast-forward ${base} over the changes in this checkout`);
  }
  const where = await branchWorktree(ctx, base);
  if (where === "?") return at("checked-out-elsewhere", `git could not list this clone's worktrees, so ${base} may be checked out in one; nothing was changed`);
  if (where !== "") return at("checked-out-elsewhere", `${base} is checked out in ${where}; it moves there, with \`jig refresh\` run in it`, localSha, where);
  if ((await sha(ctx, `refs/heads/${base}`)) !== localSha) return at("diverged", `${base} moved while it was being fast-forwarded; nothing was changed`);
  const b = await git(ctx, ctx.root, ["branch", "-f", base, originSha]);
  if (b.code === 0) return at("fast-forwarded", "", originSha);
  const msg = nonBlank(text(b.stderr) + text(b.stdout));
  return at("checked-out-elsewhere", msg !== "" ? msg : `git refused to move ${base}`);
}
