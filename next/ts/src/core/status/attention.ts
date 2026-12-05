// What needs the reader (`_status_attention` of scripts/lib/status.sh), for the worlds the port draws: a new release, a
// project behind this machine's Jig, a stopped autopilot run, a phase run's stops, a design at its gate, a finished
// task waiting for the reader's git step, a pull request jig opened, a task started ahead of the queue, a base behind
// origin, knowledge waiting for a decision, changed sources. The forge cache, the staging flow and housekeeping flags
// come from worlds report.ts refuses.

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
import type { Live, LiveTask } from "./world.ts";
import { utcAgo } from "../queue/read.ts";
import { agentGitLevel } from "../config/validate.ts";
import { cloneRoot } from "../storage/revision.ts";
import { atLimit, modeOf } from "../task/autopilot.ts";
import { stageBeforeGate, stopStage } from "../task/gate.ts";
import { taskBase } from "../task/current.ts";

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

/** `_status_ship_git_v` as the git-step card asks it on the direct flow: the level `task ship` uses, and its key. */
function shipGit(ctx: JigCtx, t: LiveTask): { level: string; key: string } {
  const auto = t.autopilot === "on" || (t.autopilot === "stopped" && modeOf(ctx, t.id) === "unattended");
  const key = auto && cfg(ctx, ctx.keys, "autopilot.git", "") !== "" ? "autopilot.git" : "agent.git";
  const value = cfg(ctx, ctx.keys, key, key === "agent.git" ? "none" : "");
  if (agentGitLevel(value)) return { level: value, key };
  const g = cfg(ctx, ctx.keys, "agent.git", "none");
  return { level: agentGitLevel(g) ? g : "none", key: "agent.git" };
}

/** A stop's reason quoted as what was said then: the age leads, the reason follows a colon. */
function stopWords(ctx: JigCtx, reason: string, at: string): string {
  const r = reason === "" || reason === "-" ? "no reason recorded" : reason;
  const ago = at === "" || at === "-" ? "" : utcAgo(ctx.clock, at);
  if (ago === "") return `stopped: ${r}`;
  if (ago === "just now") return `stopped just now: ${r}`;
  return `stopped ${ago} ago: ${r}`;
}

/** `_status_attention_phase_stops`: one item per phase, its stopped tasks listed in it. */
function phaseItems(ctx: JigCtx, stops: ReadonlyArray<{ phase: string; id: string; reason: string }>): Item[] {
  const out: Item[] = [];
  const phases = [...new Set(stops.map((s) => s.phase))].filter((p) => p !== "").sort(byteOrder);
  for (const phase of phases) {
    let detail = "";
    let by = "";
    const ids: string[] = [];
    for (const s of stops) {
      if (s.phase !== phase || s.id === "") continue;
      if (modeOf(ctx, s.id) === "unattended") by += `${by !== "" ? ", " : ""}${s.id}`;
      detail += `${detail !== "" ? "; " : ""}${s.id} — ${s.reason}`;
      ids.push(s.id);
    }
    if (by !== "") by = `; add --by human for the unattended: ${by}`;
    const todo =
      ids.length > 1
        ? `Answer each from any session: jig task autopilot <id> answer --answer <text>${by}; the coordinator resumes them.`
        : `Answer from any session: jig task autopilot <id> answer --answer <text>${by}; the coordinator resumes it.`;
    out.push(item("phase-stopped", "phase", phase, ids.join(" "), "A phase run is waiting for you", detail, todo));
  }
  return out;
}

/** `sort` under LC_ALL=C. */
function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/**
 * The per-task items of `_status_attention`, in its order: a phase run's stops, the stopped runs, the gates, the git
 * steps, then the pull requests jig opened (with no housekeeping log and no forge cache, which report.ts refuses).
 */
function taskItems(ctx: JigCtx, live: Live): Item[] {
  const stopped: Item[] = [];
  const gates: Item[] = [];
  const gitSteps: Item[] = [];
  const phaseStops: Array<{ phase: string; id: string; reason: string }> = [];
  const prIds: string[] = [];
  for (const t of live.tasks) {
    if (t.prUrl !== "") prIds.push(t.id);
    const f = t.facts;
    if (t.autopilot === "stopped" && f !== undefined && f.answered.replace(/-/g, "") === "") {
      const verbatim = f.stop === "-" ? "" : f.stop;
      const reason = stopWords(ctx, f.stop, f.stopAt);
      if (f.phase !== "" && f.phase !== "-") {
        phaseStops.push({ phase: f.phase, id: t.id, reason });
        continue;
      }
      const at = f.stopAt !== "" ? f.stopAt : "-";
      if (modeOf(ctx, t.id) !== "unattended" && stageBeforeGate(stopStage(ctx, t.id))) {
        if (t.gate === "waiting") {
          gates.push(
            item("gate-waiting", "task", t.id, t.id, "A design is waiting for your decision", reason, "Read the design the agent showed you and approve it, or answer its questions; the stopped run resumes after either.", "", at),
          );
          continue;
        }
        if (t.gate === "changed") {
          gates.push(
            item("gate-changed", "task", t.id, t.id, "A design changed after you approved it", reason, "Read what changed and approve it again, or answer its questions; the stopped run resumes after either.", "", at),
          );
          continue;
        }
      }
      const by = modeOf(ctx, t.id) === "unattended" ? " --by human" : "";
      let todo = `Answer from any session: jig task autopilot ${t.id} answer --answer <text>${by}; the run resumes when a session with a free slot runs jig task autopilot ${t.id} resume (jig queue next lists it under resume first).`;
      if (atLimit(ctx, t.id)) todo = "Nothing resumes this run: it ships a draft. To finish the task yourself, tell the agent in this task's session; it hands the run over to you.";
      stopped.push(item("autopilot-stopped", "task", t.id, t.id, "Autopilot stopped and is waiting for you", reason, todo, "", `${verbatim !== "" ? verbatim : "-"}\t${at}`));
      continue;
    }
    if (t.gate === "waiting") {
      gates.push(item("gate-waiting", "task", t.id, t.id, "A design is waiting for your decision", "design.md in the task's workspace", "Read the design the agent showed you and approve it, or say what to change."));
    } else if (t.gate === "changed") {
      gates.push(item("gate-changed", "task", t.id, t.id, "A design changed after you approved it", "design.md in the task's workspace", "Read what changed and approve it again before the work goes on."));
    }
    if (t.status === "ready" && t.kc === "true" && t.prUrl === "") {
      const { level, key } = shipGit(ctx, t);
      const queue =
        level === "none"
          ? "Review the changes and commit them: the agent may not commit in this clone."
          : level === "commit"
            ? "Push the task's branch: the agent may commit but not push in this clone."
            : level === "push"
              ? "Open a pull request for the task's branch: the agent may push but not open one here."
              : "";
      if (queue !== "") gitSteps.push(item("git-step", "task", t.id, t.id, "Ready for your step in git", `${key}: ${level}`, queue));
    }
  }
  const prs: Item[] = [];
  for (const id of prIds) {
    const t = live.tasks.find((x) => x.id === id) as LiveTask;
    const url = t.prUrl;
    const base = taskBase(ctx, id);
    let todo: string;
    if (t.autopilot === "on") {
      todo = `Not yet: the agent is on it. A person merges it once that is settled; see why it waits: jig task pr-status ${id} --json`;
    } else {
      if (isFile(paths.join(cloneRoot(ctx.root), ".ai", "runtime", "shipping", id))) throw notPorted("a jig task ship waiting for CI, on the status page");
      todo = `Merge it: jig task merge-pr ${id} --by human; see why it waits: jig task pr-status ${id} --json`;
    }
    const extra = `${t.branch !== "" ? t.branch : "-"}\t${base !== "" ? base : "-"}\t-\t-\t${url !== "" ? url : "-"}\t-\t-\tmerge\t-\t-`;
    prs.push(item("pull-request-waiting", "task", id, id, "A pull request is waiting for review or merge", "opened by jig task ship", todo, url, extra));
  }
  return [...phaseItems(ctx, phaseStops), ...stopped, ...gates, ...gitSteps, ...prs];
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
  items.push(...taskItems(ctx, live));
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
