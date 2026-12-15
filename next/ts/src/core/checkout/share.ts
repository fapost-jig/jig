// `jig_share_candidates` (scripts/lib/common.sh): the top-level directories of a checkout that `worktree.share` should name
// and does not — ignored by git, not a repository itself, holding at least one separate repository directly inside (a `.git`
// directory; a `.git` file is a worktree, not a package). Composer's path repositories under `packages/` are the case. Read
// by `jig status`, which hints at them, and by a worktree's bootstrap, which says so
// (adr-20261002-a-worktree-shares-a-directory-by-mirroring-it).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { cfgList } from "../storage/config.ts";
import { isDir, isFile, readDir } from "../storage/status.ts";

/**
 * The candidates of the checkout at `root`, one per directory, in the order git lists them. `extra` are directories shared
 * besides the key — a task's own `share` — which count as declared, as `worktree.share`'s entries do (`packages/` names
 * `packages`).
 */
export async function shareCandidates(ctx: JigCtx, root: string, extra: readonly string[] = []): Promise<string[]> {
  const declared = new Set<string>();
  for (let one of [...cfgList(ctx, ctx.keys, "worktree.share"), ...extra]) {
    while (one.length > 1 && one.endsWith("/")) one = one.slice(0, -1);
    if (one !== "") declared.add(one);
  }
  const r = await git(ctx, root, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]);
  const out: string[] = [];
  for (const entry of text(r.stdout).split("\n")) {
    const dir = entry.replace(/\/$/, "");
    if (dir === "" || dir.includes("/") || entry === dir) continue;
    if (isDir(paths.join(root, dir, ".git")) || isFile(paths.join(root, dir, ".git"))) continue;
    if (declared.has(dir)) continue;
    const kids = readDir(paths.join(root, dir)) ?? [];
    const sorted = kids.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const plain = sorted.filter((k) => !k.startsWith("."));
    const hidden = sorted.filter((k) => k.startsWith(".") && k !== "." && k !== ".." && k.length > 1 && k[1] !== ".");
    if ([...plain, ...hidden].some((k) => isDir(paths.join(root, dir, k, ".git")))) out.push(dir);
  }
  return out;
}
