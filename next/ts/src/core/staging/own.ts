// The person's own commits on the staging branch (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged):
// those the staging drift report counts and `jig staging ack` records as known. Ported from common.sh
// (`jig_staging_own`, `jig_staging_patch_ids`, `jig_staging_ack_file`).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { isSymlink, physicalDir, readText } from "../storage/files.ts";
import { textLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { worktreeHolds } from "../task/workspace.ts";
import { settled } from "./content.ts";

/** One commit the ack would acknowledge: `<sha><TAB><author-date><TAB><subject>` in bash. */
export interface Own {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
}

/**
 * `jig_staging_ack_file`: `.ai/runtime/staging-acked` of the checkout that owns the task workspaces, so a task worktree
 * and the main checkout read the same acknowledgements (as the forge cache).
 */
export async function stagingAckFile(ctx: JigCtx): Promise<string> {
  const link = paths.join(ctx.root, ".ai", "workspace", "tasks");
  if (isSymlink(link)) {
    const real = physicalDir(link);
    if (real !== undefined && (await worktreeHolds(ctx, real, ".ai/workspace/tasks"))) {
      return `${real.slice(0, -"/workspace/tasks".length)}/runtime/staging-acked`;
    }
  }
  return paths.join(ctx.root, ".ai", "runtime", "staging-acked");
}

async function gitOut(ctx: JigCtx, args: readonly string[], input?: string): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, args, input === undefined ? undefined : { input });
  return r.code === 0 ? text(r.stdout) : undefined;
}

/** `jig_staging_patch_ids`: `<patch-id> <sha>` lines for the commits, by content; a commit with no diff has none. */
export async function patchIds(ctx: JigCtx, shas: readonly string[]): Promise<string> {
  const log = await git(ctx, ctx.root, ["log", "--no-walk=unsorted", "--stdin", "-p", "--full-index", "--no-color", "--no-ext-diff", "--format=commit %H"], { input: shas.map((s) => `${s}\n`).join("") });
  const r = await git(ctx, ctx.root, ["patch-id", "--stable"], { input: log.stdout });
  return r.code === 0 ? text(r.stdout) : "";
}

/**
 * `jig_staging_own <staging-tip> <base-sha> <exclude>...`: the commits of the staging tip, merges left out, that the base
 * and the excluded refs do not hold, that are this clone's person's and that the person has not acknowledged; newest first.
 * What is judged only then, since it is the dearest: the commits that stand for a live task's work by content (`held`, a
 * squash of it), and those whose work the base has by content (a squash or a rebase promotion of a branch that is gone).
 */
export async function ownCommits(
  ctx: JigCtx,
  stip: string,
  bsha: string,
  excl: readonly string[],
  held: () => Promise<ReadonlySet<string>>,
): Promise<Own[]> {
  const ident = ((await gitOut(ctx, ["var", "GIT_AUTHOR_IDENT"])) ?? "").replace(/\n+$/, "");
  let name = "";
  let email = "";
  const lt = ident.indexOf(" <");
  if (lt >= 0 && ident.indexOf(">", lt) >= 0) {
    name = ident.slice(0, lt);
    const rest = ident.slice(lt + 2);
    email = rest.slice(0, rest.indexOf(">"));
  }
  if (email === "" && name === "") return [];
  const args = ["log", "--no-merges", "--no-color", "--format=%H\t%aE\t%aN\t%aI\t%s", stip, `^${bsha}`];
  if (excl.length > 0) args.push("--not", ...excl);
  const listing = await gitOut(ctx, args);
  if (listing === undefined) return [];
  const e = email.toLowerCase();
  const n = name.toLowerCase();
  let list: Own[] = [];
  for (const line of textLines(listing)) {
    const f = line.split("\t");
    if ((f[0] ?? "") === "") continue;
    if (!((e !== "" && (f[1] ?? "").toLowerCase() === e) || (n !== "" && (f[2] ?? "").toLowerCase() === n))) continue;
    // awk's `$5` onwards joined by spaces: a tab in a subject reads as a space.
    list.push({ sha: f[0] as string, date: f[3] ?? "", subject: f.slice(4).join(" ") });
  }
  if (list.length === 0) return [];
  const ackf = await stagingAckFile(ctx);
  const acked = readText(ackf) ?? "";
  if (acked !== "") {
    const ack = new Set<string>();
    for (const l of textLines(acked)) {
      const w = l.split(/[ \t]+/).filter((x) => x !== "");
      if (w[0] !== undefined) ack.add(w[0]);
      if (w[1] !== undefined) ack.add(w[1]);
    }
    const pid = new Map<string, string>();
    for (const l of textLines(await patchIds(ctx, list.map((o) => o.sha)))) {
      const w = l.split(/[ \t]+/).filter((x) => x !== "");
      if (w.length === 2) pid.set(w[1] as string, w[0] as string);
    }
    list = list.filter((o) => {
      const p = pid.get(o.sha);
      if (p !== undefined && ack.has(p)) return false;
      return !ack.has(o.sha);
    });
  }
  if (list.length === 0) return [];
  const kept = await held();
  list = list.filter((o) => !kept.has(o.sha));
  const gone = await settled(ctx, bsha, stip, list.map((o) => o.sha));
  return list.filter((o) => !gone.has(o.sha));
}

