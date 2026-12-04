// `jig_fresh_base_ref <name> <who>` (scripts/lib/common.sh): the ref to cut a branch from <name> — the fresher of
// refs/heads/<name> and refs/remotes/origin/<name>, or HEAD when neither exists. Diverged refs are refused rather than
// guessed. Shared by `jig task start` and `jig upgrade`, which must never disagree about which commit is fresh.

import type { Ctx } from "../context.ts";
import { die } from "../errors.ts";
import { git } from "../exec.ts";

/** The ref to cut from `base`; `who` prefixes the messages, `err` takes the note that origin's copy was taken. */
export async function freshBaseRef(ctx: Pick<Ctx, "root" | "exec" | "env">, base: string, who: string, err: (text: string) => void): Promise<string> {
  const local = `refs/heads/${base}`;
  const remote = `refs/remotes/origin/${base}`;
  const has = async (r: string): Promise<boolean> => (await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", r])).code === 0;
  const anc = async (a: string, b: string): Promise<boolean> => (await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b])).code === 0;
  const hl = await has(local);
  const hr = await has(remote);
  if (hl && hr) {
    if (await anc(local, remote)) {
      if (!(await anc(remote, local))) {
        if ((ctx.env["JIG_QUIET"] ?? "") === "") err(`jig: ${who}: local ${base} is behind origin/${base}; branching from origin/${base}\n`);
        return remote;
      }
      return local;
    }
    if (await anc(remote, local)) return local;
    throw die(`${who}: ${base} and origin/${base} have diverged; reconcile them first`);
  }
  if (hl) return local;
  if (hr) return remote;
  return "HEAD";
}
