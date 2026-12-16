// The size of a task's change: what `jig measure` reports per class and what `jig task autopilot <id> end` keeps for
// `jig metrics` once the branch is gone. Git reads only, pinned with --no-renames so the number does not depend on the
// machine's `diff.renames`. Imports nothing but the git runner: autopilot loads it at start-up.

import type { Ctx } from "../context.ts";
import { git, text } from "../exec.ts";

export interface ChangeSize {
  readonly commits: number;
  readonly files: number;
  readonly added: number;
  readonly deleted: number;
}

async function gitOut(ctx: Ctx, args: readonly string[]): Promise<{ ok: boolean; out: string }> {
  const r = await git(ctx, ctx.root, args);
  return { ok: r.code === 0, out: text(r.stdout) };
}

/** `base..refs/heads/<branch>` sized; undefined when the fork point or the branch is not there any more. */
export async function changeSize(ctx: Ctx, base: string, branch: string): Promise<ChangeSize | undefined> {
  if (base === "" || branch === "") return undefined;
  if (!(await gitOut(ctx, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])).ok) return undefined;
  const tip = `refs/heads/${branch}`;
  if (!(await gitOut(ctx, ["rev-parse", "--verify", "--quiet", tip])).ok) return undefined;
  // --no-renames: a renamed file is two files and all their lines on every machine, whatever diff.renames says.
  const commits = Number((await gitOut(ctx, ["rev-list", "--count", `${base}..${tip}`])).out.trim() || "0");
  const names = (await gitOut(ctx, ["diff", "--no-renames", "--name-only", base, tip])).out;
  const files = names === "" ? 0 : names.replace(/\n$/, "").split("\n").length;
  let added = 0;
  let deleted = 0;
  for (const l of (await gitOut(ctx, ["diff", "--no-renames", "--numstat", base, tip])).out.split("\n")) {
    if (l === "") continue;
    const [a, d] = l.split(/[ \t]+/);
    // A binary file's columns are `-`: it has no lines to count.
    added += a === "-" ? 0 : Number(a ?? 0) || 0;
    deleted += d === "-" ? 0 : Number(d ?? 0) || 0;
  }
  return { commits, files, added, deleted };
}
