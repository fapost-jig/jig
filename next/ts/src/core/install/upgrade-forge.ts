// What `jig upgrade` asks the forge and keeps of its answer (scripts/lib/upgrade.sh `_upgrade_land_prs`,
// `_upgrade_branch_pr`; scripts/lib/forgecache.sh `forgecache_record`): the pull requests of Jig's upgrade branches into
// the base, the one of a single branch, and a pull request the upgrade has just opened or merged put into the forge
// cache, so `jig status` hears of it at once.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { ownPid } from "../exec.ts";
import { Forge, glabFields } from "../forge/forge.ts";
import { paths } from "../os/paths.ts";
import { forgeCacheFile, readForgeCache } from "../staging/forgecache.ts";
import { mkdirsOk, move, writeOk } from "../storage/housekeeping.ts";
import { recordChanged } from "../task/written.ts";

/** One pull request of an upgrade branch: `<head> <state> <head-commit> <url>`, state open|merged|closed. */
export interface UpgradePrRow {
  readonly head: string;
  readonly state: string;
  readonly sha: string;
  readonly url: string;
}

/**
 * `_upgrade_land_prs <forge> <base> [<head>]`: the forge's pull requests from Jig's upgrade branches into <base>, newest
 * first; with <head>, only that branch's. Undefined when the forge did not answer.
 */
export async function landPrs(forge: Forge, kind: string, base: string, head = ""): Promise<UpgradePrRow[] | undefined> {
  let rows: string[];
  if (kind === "github") {
    const r = await forge.gh(
      [
        "pr",
        "list",
        "--state",
        "all",
        "--base",
        base,
        "--limit",
        "100",
        ...(head !== "" ? ["--head", head] : []),
        "--json",
        "headRefName,state,headRefOid,url",
        "--jq",
        '.[] | "\\(.headRefName)\\t\\(.state)\\t\\(.headRefOid)\\t\\(.url)"',
      ],
      false,
    );
    if (r.code !== 0) return undefined;
    rows = r.stdout.split("\n");
  } else if (kind === "gitlab") {
    const r = await forge.glab(["mr", "list", "--all", "--target-branch", base, ...(head !== "" ? ["--source-branch", head] : []), "--output", "json"]);
    if (r.code !== 0) return undefined;
    rows = glabFields(r.stdout, ["source_branch", "state", "sha", "web_url@/merge_requests/"]);
  } else {
    return undefined;
  }
  const out: UpgradePrRow[] = [];
  for (const line of rows) {
    if (line === "") continue;
    const f = line.split("\t");
    const h = f[0] ?? "";
    if (!h.startsWith("jig/upgrade-") || h.length <= 12) continue;
    let s = (f[1] ?? "").toLowerCase();
    if (s === "opened") s = "open";
    if (s === "locked") s = "closed";
    if (s !== "open" && s !== "merged" && s !== "closed") continue;
    out.push({ head: h, state: s, sha: f[2] ?? "", url: f[3] ?? "" });
  }
  return out;
}

/**
 * `_upgrade_branch_pr <base> <branch>`: the pull request of <branch> into <base> the forge holds — the open one, else the
 * newest — as its state and URL; undefined when there is none or the forge does not answer.
 */
export async function branchPr(ctx: JigCtx, base: string, branch: string): Promise<{ state: string; url: string } | undefined> {
  const forge = new Forge(ctx, { at: undefined }, () => undefined);
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    return undefined;
  }
  if (kind !== "github" && kind !== "gitlab") return undefined;
  let rows: UpgradePrRow[] | undefined;
  try {
    rows = await landPrs(forge, kind, base, branch);
  } catch {
    return undefined;
  }
  if (rows === undefined) return undefined;
  let first: { state: string; url: string } | undefined;
  for (const r of rows) {
    if (r.head !== branch || r.url === "" || r.url === "null") continue;
    if (r.state === "open") return { state: r.state, url: r.url };
    if (first === undefined) first = { state: r.state, url: r.url };
  }
  return first;
}

/**
 * `forgecache_record <head> <base> <state> <head-commit> <url>`: one pull request this command has just heard of, at the
 * top of the forge cache in place of any line for the same head and base. Nothing in a checkout that borrows another's
 * cache; never a failure of its own.
 */
export async function forgeCacheRecord(ctx: JigCtx, head: string, base: string, state: string, sha0: string, url0: string): Promise<void> {
  if (head === "" || base === "") return;
  if (state !== "open" && state !== "merged" && state !== "closed") return;
  const sha = sha0 === "" || /[^0-9a-f]/.test(sha0) ? "-" : sha0;
  const url = url0 === "" || /[ \t\n\v\f\r]/.test(url0) ? "-" : url0;
  const file = await forgeCacheFile(ctx);
  if (file !== paths.join(ctx.root, ".ai", "runtime", "forge-cache")) return;
  const rest = (await readForgeCache(ctx)).filter((l) => {
    const f = l.split("\t");
    return !(f[0] === head && f[1] === base);
  });
  const row = `${head}\t${base}\t${state}\t-\t${nowUtc(ctx.clock)}\t${sha}\t${url}\t-\t-\t-`;
  const tmp = `${file}.tmp.${ownPid()}`;
  if (!mkdirsOk(paths.dirname(file))) return;
  const body = `# jig forge cache: <head> <base> <state> <ci> <fetched_at> <head-commit> <url> <mergeable> <review> <waiting_for> [<reviewed_at>], written by jig housekeeping\n${[row, ...rest].map((r) => `${r}\n`).join("")}`;
  if (!writeOk(tmp, body)) return;
  try {
    move(tmp, file);
  } catch {
    return;
  }
  recordChanged(ctx, () => undefined);
}
