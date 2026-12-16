// The upgrade pull requests the forge cache knows (`_status_upgrade_prs`, `_status_upgrade_rebuilds` of
// scripts/lib/status.sh): an upgrade of Jig waiting for its merge, or merged and not brought here yet. Read from the cache
// housekeeping and `jig upgrade` wrote; no forge is asked. The text report prints a line each, the page a card each.

import type { JigCtx } from "../context.ts";
import { inOrder } from "../exec.ts";
import { versionNewer } from "../install/upgrade.ts";
import { cfg } from "../storage/config.ts";
import { cacheUpgrades, readForgeCache } from "../staging/forgecache.ts";
import { branchIsJigs, branchVersion, versionAt } from "../housekeeping/branches.ts";

/** `_status_upgrade_rebuilds <branch> <have>`: the branch records another build of the release the base has. */
async function upgradeRebuilds(ctx: JigCtx, b: string, have: string): Promise<boolean> {
  for (const ref of [`refs/heads/${b}`, `refs/remotes/origin/${b}`]) {
    const label = await versionAt(ctx, ref);
    if (label === "") continue;
    return label !== "" && have !== "" && label !== have && label.split("+")[0] === have.split("+")[0];
  }
  return false;
}

/** One upgrade pull request that still needs the reader (`_status_upgrade_prs`). */
export interface UpgradePr {
  readonly state: "open" | "merged";
  readonly branch: string;
  readonly base: string;
  /** The version the branch is named for, `-` when its name holds none. */
  readonly to: string;
  /** The older version the base here records, `-` for an open one. */
  readonly have: string;
  readonly at: string;
  /** `-` when the cache does not know it. */
  readonly url: string;
}

/** `_status_upgrade_prs`: the upgrade pull requests of the forge cache that still need the reader; no forge is asked. */
export async function upgradePrs(ctx: JigCtx): Promise<UpgradePr[]> {
  const cache = await readForgeCache(ctx);
  if (cache.length === 0) return [];
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const have = await versionAt(ctx, `refs/heads/${base}`);
  // Each branch's versions are asked of git side by side; the list keeps the cache's order.
  const rows = await inOrder(cacheUpgrades(cache, base), async (u): Promise<UpgradePr | undefined> => {
    if (u.branch === "" || !branchIsJigs(ctx, u.branch)) return undefined;
    const to = branchVersion(u.branch);
    if (u.state === "open") {
      if (to !== "" && have !== "" && !versionNewer(to, have) && !(await upgradeRebuilds(ctx, u.branch, have))) return undefined;
      return { state: "open", branch: u.branch, base, to: to !== "" ? to : "-", have: "-", at: u.at, url: u.url };
    }
    if (u.state === "merged") {
      if (to === "" || have === "") return undefined;
      if (!versionNewer(to, have) && !(await upgradeRebuilds(ctx, u.branch, have))) return undefined;
      return { state: "merged", branch: u.branch, base, to, have, at: u.at, url: u.url };
    }
    return undefined;
  });
  return rows.filter((r): r is UpgradePr => r !== undefined);
}
