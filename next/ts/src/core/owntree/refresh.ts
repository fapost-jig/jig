// `jig refresh` (scripts/lib/refresh.sh; adr-20261112-refresh-brings-the-clone-up-to-origin): fetch origin, then
// fast-forward the base branch to origin's, without moving the person's checkout and never over their changes, and
// close the writes in Jig's own tree that are over. A base that cannot move is an answer, not a failure.

import { nowUtc, fixedClock } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import type { Lines } from "../forge/forge.ts";
import { netCallSeconds, realNow } from "../forge/net.ts";
import { forgeCacheWrite, forgeInit } from "../housekeeping/forgefacts.ts";
import type { CacheWritten } from "../housekeeping/forgefacts.ts";
import type { ForgeWorld } from "../housekeeping/forgefacts.ts";
import { baseFastForward } from "../git/fastforward.ts";
import type { FastForward } from "../git/fastforward.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { fetchHeads, mtimeSeconds, physicalDir, sizeOf } from "../storage/owntree.ts";
import { revisionBump } from "../storage/revision.ts";
import { OwnTree } from "./owntree.ts";
import { pageTouchLater } from "../status/dirty.ts";

export const REFRESH_USAGE = "usage: jig refresh [--forge] [--json]";

interface Closed {
  readonly target: string;
  readonly branch: string;
  readonly why: string;
}

/** `_refresh_refs`: what refresh can move, one ref per line. */
async function refs(ctx: JigCtx, base: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/origin", `refs/heads/${base}`]);
  return r.code === 0 ? text(r.stdout) : "";
}

/** `jig_origin_fetched_at`: when this clone last fetched, as UTC, or undefined when no fetch shows. */
export async function originFetchedAt(ctx: JigCtx): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--git-common-dir"]);
  if (r.code !== 0) return undefined;
  const d = paths.fromOs(text(r.stdout).replace(/\n+$/, ""));
  const common = physicalDir(paths.isAbsolute(d) ? d : paths.join(ctx.root, d));
  if (common === undefined) return undefined;
  let best: number | undefined;
  for (const f of fetchHeads(common)) {
    if ((sizeOf(f) ?? 0) <= 0) continue;
    const m = mtimeSeconds(f);
    if (m === undefined) continue;
    if (best === undefined || m > best) best = m;
  }
  return best === undefined ? undefined : nowUtc(fixedClock(best));
}

export async function refresh(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, err: Lines): Promise<string> {
  let forgeOnly = false;
  for (const a of args) {
    if (a === "--json") continue;
    if (a === "--forge") {
      forgeOnly = true;
      continue;
    }
    if (a === "-h" || a === "--help") return `${REFRESH_USAGE}\n`;
    throw new JigError("usage", `refresh: unexpected argument: ${a}; ${REFRESH_USAGE}`);
  }
  const ctx = await project();
  if (forgeOnly) return forgeFacts(ctx, json, err);
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const before = await refs(ctx, base);
  const ot = new OwnTree(ctx, err);

  // The fetch: the clone's own account, no prompt, `--no-prune`, bounded.
  let fetch = "";
  let fetchMsg = "";
  if (!(await ot.forge.hasOrigin())) {
    fetch = "skipped";
    fetchMsg = "this clone has no origin";
  } else {
    await ot.forge.originAccount("refresh", "read");
    ot.deadline.at = realNow() + netCallSeconds(ctx.env);
    const r = await ot.forge.gitOrigin(["fetch", "--quiet", "--no-prune", "origin"]);
    if (r.code === 0) fetch = "done";
    else {
      fetch = "failed";
      fetchMsg = r.stderr
        .split("\n")
        .filter((l) => /[^\s]/.test(l))
        .slice(-3)
        .join("\n");
      if (fetchMsg === "") fetchMsg = "git fetch failed";
    }
    ot.deadline.at = undefined;
  }

  const ff = await baseFastForward(ctx, base);

  // Close the writes that are over, each under the lock, judged quietly: what judge() refuses leaves its record as it
  // was, and a lock another write holds leaves it for the next refresh.
  const closed: Closed[] = [];
  if (fetch === "done") {
    ot.who = "refresh";
    for (const target of ot.targets()) {
      if (!(await ot.waiting(target))) continue;
      if (!ot.lock.take("refresh", `${ot.recordsDir()}/lock`)) continue;
      const line = await judgeQuietly(ot, target);
      ot.lock.release();
      if (line !== undefined) closed.push(line);
    }
  }
  if ((await refs(ctx, base)) !== before) revisionBump(ctx.root, ctx.clock);
  // What the status page shows moved with the base: it is redrawn (`jig_status_page_touch`).
  pageTouchLater();

  if (json) return jsonAnswer(ctx, fetch, fetchMsg, base, ff, closed);
  return textAnswer(fetch, fetchMsg, base, ff, closed);
}

/** `_refresh_write_judge <target>`: judge the write again from its record and, when it is over, mark the record. */
async function judgeQuietly(ot: OwnTree, target: string): Promise<Closed | undefined> {
  const sink = ot.forge.sink;
  ot.forge.sink = () => {};
  try {
    ot.target = target;
    ot.resetOrigin();
    if (!ot.recordRead(target)) return undefined;
    const recPushed = ot.r.pushed;
    if (!(await ot.waiting(target))) return undefined;
    ot.r.pushed = recPushed;
    await ot.judge(ot.r.branch, ot.r.base);
    if (ot.j !== "gone") return undefined;
    await ot.recordOver(target);
    return { target, branch: ot.r.branch, why: ot.jWhy };
  } catch {
    return undefined;
  } finally {
    ot.forge.sink = sink;
  }
}

function textAnswer(fetch: string, fetchMsg: string, base: string, ff: FastForward, closed: readonly Closed[]): string {
  let t = fetch === "done" ? "fetch: done\n" : `fetch: ${fetch} (${fetchMsg})\n`;
  if (ff.outcome === "fast-forwarded") t += `${base}: fast-forwarded ${ff.from.slice(0, 12)}..${ff.to.slice(0, 12)}\n`;
  else if (ff.outcome === "up-to-date") t += `${base}: up to date with origin/${base}\n`;
  else t += `${base}: ${ff.outcome} — ${ff.message.split("\n").join(" ").replace(/ *$/, "")}\n`;
  for (const c of closed) t += `writes: closed ${c.target} on ${c.branch} (${c.why})\n`;
  return t;
}

async function jsonAnswer(ctx: JigCtx, fetch: string, fetchMsg: string, base: string, ff: FastForward, closed: readonly Closed[]): Promise<string> {
  const at = (await originFetchedAt(ctx)) ?? "";
  let rec = `{"fetch":{"outcome":${jsonQuote(fetch)},"message":${jsonStrOrNull(fetchMsg)},"fetched_at":${jsonStrOrNull(at)}}`;
  rec += `,"base":{"name":${jsonQuote(base)},"outcome":${jsonQuote(ff.outcome)},"from":${jsonStrOrNull(ff.from)},"to":${jsonStrOrNull(ff.to)}`;
  rec += `,"checked_out_in":${jsonStrOrNull(ff.where)},"message":${jsonStrOrNull(ff.message)}}`;
  rec += `,"writes":[${closed.map((c) => `{"target":${jsonQuote(c.target)},"branch":${jsonQuote(c.branch)},"reason":${jsonQuote(c.why)}}`).join(",")}]}`;
  return `${rec}\n`;
}

/**
 * `jig refresh --forge`: read what the forge says of the pull requests into the forge cache and nothing else — no fetch, no
 * base moved, no write judged. What housekeeping writes as one step of a run, without its lock, its log or its branch
 * sweep, so it can run whenever the board wants fresh facts. A forge that does not answer leaves the cache as it was.
 */
async function forgeFacts(ctx: JigCtx, json: boolean, err: Lines): Promise<string> {
  const forge = new Forge(ctx, { at: undefined }, err);
  const fw: ForgeWorld = { kind: "none", token: "none", prs: [], stale: false };
  await forgeInit(ctx, forge, fw, "refresh");
  let outcome: "written" | "unavailable" | "none" = "none";
  let kind: string = fw.kind;
  let message = "";
  let w: CacheWritten = { wrote: false, rows: 0, open: 0, at: "" };
  if (fw.token === "failed") {
    outcome = "unavailable";
    kind = fw.failed ?? "none";
    message = "the forge did not answer";
  } else if (fw.kind === "github" || fw.kind === "gitlab") {
    // The cache is one per clone: a worktree that borrows another's tasks directory writes that checkout's file.
    w = await forgeCacheWrite(ctx, forge, fw, { borrowed: true });
    if (w.wrote) {
      outcome = "written";
      if (w.unanswered === true) message = "the checks did not answer; the last ones heard are kept";
    }
    else {
      outcome = "unavailable";
      message = "the forge cache could not be written";
    }
  } else {
    message = await forge.noneWhy();
  }
  // What the status page shows moved with the cache: it is redrawn.
  pageTouchLater();
  if (json) {
    const at = outcome === "written" ? w.at : "";
    return `{"forge":{"kind":${jsonQuote(kind)},"outcome":${jsonQuote(outcome)},"message":${jsonStrOrNull(message)},"pull_requests":${w.rows},"open":${w.open},"fetched_at":${jsonStrOrNull(at)}}}\n`;
  }
  if (outcome === "written") return `forge: ${kind}: ${w.rows} pull request${w.rows === 1 ? "" : "s"}, ${w.open} open${message !== "" ? ` (${message})` : ""}\n`;
  return `forge: ${outcome} (${message})\n`;
}
