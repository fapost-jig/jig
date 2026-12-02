// What needs the reader (`_status_attention` of scripts/lib/status.sh), for the worlds the port draws: a new release, a
// project behind this machine's Jig, a task started ahead of the queue, a base behind origin, knowledge waiting for a
// decision, changed sources. The items of autopilot runs, gates, pull requests, the staging flow and housekeeping
// flags come from worlds world.ts refuses; a finished task waiting for the reader's git step is refused here.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { showPath } from "../git/refs.ts";
import { versionNewer } from "../install/upgrade.ts";
import { paths } from "../os/paths.ts";
import { fileSize, isFile, mtimeMs, readDir } from "../storage/status.ts";
import { cfg } from "../storage/config.ts";
import { manifestHeader } from "../storage/adapters.ts";
import { atReleaseTag, releaseVersion } from "../version.ts";
import type { Counts } from "./counts.ts";
import { globalDeclared, latestReleaseAvailable } from "./report.ts";
import { notPorted } from "./world.ts";
import type { Live } from "./world.ts";

/** One attention item (`_status_attn`): the kind a program reads, its subject, and what a card says. */
export interface Item {
  readonly kind: string;
  /** `task`, `phase` or `project`. */
  readonly stype: string;
  readonly sid: string;
  readonly tasks: string;
  readonly title: string;
  readonly detail: string;
  readonly todo: string;
  readonly url: string;
  readonly extra: string;
}

function item(kind: string, stype: string, sid: string, tasks: string, title: string, detail: string, todo: string, url = "", extra = ""): Item {
  return { kind, stype, sid, tasks, title, detail, todo, url, extra };
}

/** `_status_project_behind`: this project's release and the newer release of this machine's Jig, or undefined. */
async function projectBehind(ctx: JigCtx): Promise<{ from: string; to: string } | undefined> {
  if (!isFile(paths.join(ctx.root, ".ai", "manifest"))) return undefined;
  const raw = manifestHeader(ctx, "jig.version");
  if (raw === undefined) return undefined;
  const project = raw.split("+")[0] as string;
  const g = globalDeclared(ctx);
  if (g === undefined) return undefined;
  if (releaseVersion(`v${g.declared}`) === undefined) return undefined;
  if (!(await atReleaseTag(ctx, g.src, g.declared))) return undefined;
  if (releaseVersion(`v${project}`) === undefined) return undefined;
  if (!versionNewer(g.declared, project)) return undefined;
  return { from: project, to: g.declared };
}

/** `jig_origin_counts <base>`: "<behind> <ahead>" of the base against origin's copy, or undefined. */
async function originBehind(ctx: JigCtx, base: string): Promise<number | undefined> {
  const ok = async (ref: string): Promise<boolean> => (await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
  if (!(await ok(`refs/heads/${base}`)) || !(await ok(`refs/remotes/origin/${base}`))) return undefined;
  const r = await git(ctx, ctx.root, ["rev-list", "--left-right", "--count", `refs/remotes/origin/${base}...refs/heads/${base}`]);
  if (r.code !== 0) return undefined;
  const m = /^(\d+)\s+(\d+)\s*$/.exec(text(r.stdout));
  return m === null ? undefined : Number(m[1]);
}

/** `jig_origin_fetched_at`: the UTC time of the newest non-empty FETCH_HEAD of the clone, or "". */
async function originFetchedAt(ctx: JigCtx): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--git-common-dir"]);
  if (r.code !== 0) return "";
  const d = text(r.stdout).replace(/\n+$/, "");
  const common = paths.resolve(ctx.root, paths.fromOs(d));
  const files = [paths.join(common, "FETCH_HEAD")];
  for (const w of readDir(paths.join(common, "worktrees")) ?? []) files.push(paths.join(common, "worktrees", w, "FETCH_HEAD"));
  let best: number | undefined;
  for (const f of files) {
    if (!isFile(f) || (fileSize(f) ?? 0) === 0) continue;
    const m = mtimeMs(f);
    if (m === undefined) continue;
    const s = Math.floor(m / 1000);
    if (best === undefined || s > best) best = s;
  }
  return best === undefined ? "" : nowUtc({ epoch: () => best as number });
}

/** `_status_attention`, in its order. */
export async function attention(ctx: JigCtx, live: Live, counts: Counts): Promise<Item[]> {
  const items: Item[] = [];
  const latest = latestReleaseAvailable(ctx);
  if (latest !== "") items.push(item("release-available", "project", "", "", `jig v${latest} is out`, "", "jig self-update, then jig upgrade"));
  const behind = await projectBehind(ctx);
  if (behind !== undefined) {
    const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
    const branchR = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const branch = branchR.code === 0 ? text(branchR.stdout).replace(/\n+$/, "") : "";
    let have = "";
    if (branch !== "" && branch !== base) {
      const m = /^jig\.version:[ \t]*(.*)$/m.exec((await showPath(ctx, `refs/heads/${base}`, ".ai/manifest")) ?? "");
      have = m === null ? "" : (m[1] as string).split("+")[0] as string;
    }
    if (have !== "" && !versionNewer(behind.to, have)) {
      items.push(item("upgrade-on-base", "project", "", "", `Jig on ${base} is newer than on this branch`, `${branch} runs ${behind.from}; ${base} here already has ${have}`, `git merge ${base}`));
    } else {
      items.push(item("upgrade-available", "project", "", "", "Jig in this project is older than on this machine", `this project runs ${behind.from}; this machine has ${behind.to}`, "jig upgrade"));
    }
  }
  for (const t of live.tasks) {
    if (t.status === "ready" && t.kc === "true" && t.prUrl === "") throw notPorted("a finished task waiting for your git step, on the status page");
  }
  for (const t of live.tasks) {
    if (t.ooo === "") continue;
    items.push(
      item("started-out-of-order", "task", t.id, t.id, `${t.id} was started ahead of the queue`, `ahead of ${t.ooo}: ${t.oooReason}`, `Check the reason; if it does not hold, pause ${t.id} and take ${t.ooo}.`),
    );
  }
  const obase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const ob = await originBehind(ctx, obase);
  if (ob !== undefined && ob > 0) {
    const fetched = await originFetchedAt(ctx);
    items.push(
      item("base-behind-origin", "project", "", "", "This checkout is behind origin", `${obase} is ${ob} commit(s) behind origin/${obase}${fetched !== "" ? `, as of the fetch at ${fetched}` : ""}`, "jig refresh"),
    );
  }
  if (counts.proposals !== undefined && counts.proposals > 0) {
    items.push(item("knowledge-proposed", "project", "", "", "Knowledge is waiting for your decision", `${counts.proposals} document(s) proposed`, "Ask the agent: what's proposed? (jig-accept)"));
  }
  if (counts.sources !== undefined && counts.sources > 0) {
    items.push(item("sources-changed", "project", "", "", "Adopted rule files changed since you approved them", `${counts.sources} file(s)`, "Ask the agent to go through the changed sources with you (jig-accept)."));
  }
  return items;
}
