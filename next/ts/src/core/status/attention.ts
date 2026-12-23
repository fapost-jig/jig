// What needs the reader (`_status_attention` of scripts/lib/status.sh), for the worlds the port draws: a new release, an
// upgrade pull request of the forge cache, a project behind this machine's Jig, a stopped autopilot run, a phase run's
// stops, a design at its gate, a finished task waiting for the reader's git step, a pull request jig opened or the last
// housekeeping run saw open (its state from the forge cache), what that run flagged, a task started ahead of the queue,
// a base behind origin, knowledge waiting for a decision, changed sources; on the staging flow, a parked task's pull
// request into the staging branch and the staging drift report (staging.ts).

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { git, pidAlive, text } from "../exec.ts";
import { showPath } from "../git/refs.ts";
import { versionNewer } from "../install/upgrade.ts";
import { paths } from "../os/paths.ts";
import { fileSize, isFile, mtimeMs, readDir, readText } from "../storage/status.ts";
import { cfg } from "../storage/config.ts";
import { manifestHeader } from "../storage/adapters.ts";
import { atReleaseTag, releaseVersion } from "../version.ts";
import type { Counts } from "./counts.ts";
import { globalDeclared, latestReleaseAvailable } from "./report.ts";
import type { Live, LiveTask } from "./world.ts";
import { utcAgo } from "../queue/read.ts";
import { agentGitLevel } from "../config/validate.ts";
import { cloneRoot } from "../storage/revision.ts";
import { atLimit, modeOf } from "../task/autopilot.ts";
import { stageBeforeGate, stopStage } from "../task/gate.ts";
import { taskBase } from "../task/current.ts";
import { stateGet } from "../task/read.ts";
import { idleWords, stalled } from "../task/stuck.ts";
import { validTaskId } from "../storage/state-read.ts";
import { cacheEntry, NO_ENTRY, readForgeCache } from "../staging/forgecache.ts";
import { declareFix, notOnBaseDetail, specsOnlyOnEpics } from "../spec/onepic.ts";
import { baseBranch } from "../spec/project.ts";
import type { CacheEntry } from "../staging/forgecache.ts";
import { flaggedIds, lastRun } from "../housekeeping/flagged.ts";
import { hkIds } from "../housekeeping/ids.ts";
import { finishedBranch, leaveBlockers } from "../checkout/leave.ts";
import { keptItems } from "./kept.ts";
import type { KeptInfo } from "./kept.ts";
import { upgradePrs } from "./upgrades.ts";
import type { StagingView } from "./staging.ts";
import { shipGit as taskShipGit } from "../task/route.ts";
import { utcEpoch, whenLocal } from "./zone.ts";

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
  /** On the two kinds of a kept worktree: what housekeeping logged of it, for `--json` (kept.ts). */
  readonly kept?: KeptInfo;
  /** On `checkout-on-finished-branch`: what the checkout stands on and what stops it from leaving, for `--json`. */
  readonly checkout?: CheckoutInfo;
  /** On `checkout-on-finished-branch`: the one move offered, `switch-to-base`, as the task actions table words a row. */
  readonly actions?: ReadonlyArray<{ readonly id: string; readonly command: string; readonly reason: string }>;
}

/** The checkout's branch, the base it would go back to, its task, why it is finished and the first thing in the way. */
export interface CheckoutInfo {
  readonly branch: string;
  readonly base: string;
  readonly task: string | null;
  readonly finished: string;
  readonly blocked: string | null;
}

function item(kind: string, stype: string, sid: string, tasks: string, title: string, detail: string, todo: string, url = "", extra = ""): Item {
  return { kind, stype, sid, tasks, title, detail, todo, url, extra };
}

/** `_status_project_behind`: this project's release and the newer release of this machine's Jig, or undefined. */
export async function projectBehind(ctx: JigCtx): Promise<{ from: string; to: string } | undefined> {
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

/** `jig_origin_counts <base>`: how far the base is behind and ahead of origin's copy, or undefined. */
export async function originCounts(ctx: JigCtx, base: string): Promise<{ behind: number; ahead: number } | undefined> {
  const ok = async (ref: string): Promise<boolean> => (await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
  if (!(await ok(`refs/heads/${base}`)) || !(await ok(`refs/remotes/origin/${base}`))) return undefined;
  const r = await git(ctx, ctx.root, ["rev-list", "--left-right", "--count", `refs/remotes/origin/${base}...refs/heads/${base}`]);
  if (r.code !== 0) return undefined;
  const m = /^(\d+)\s+(\d+)\s*$/.exec(text(r.stdout));
  return m === null ? undefined : { behind: Number(m[1]), ahead: Number(m[2]) };
}

/** `jig_origin_fetched_at`: the UTC time of the newest non-empty FETCH_HEAD of the clone, or "". */
export async function originFetchedAt(ctx: JigCtx): Promise<string> {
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

/** The level `task ship` uses for the task and its key (`_task_ship_git_v`); an invalid one reads as agent.git, else none. */
async function shipGit(ctx: JigCtx, t: LiveTask): Promise<{ level: string; key: string }> {
  const r = await taskShipGit(ctx, t.id);
  if (r.ok) return { level: r.level, key: r.key };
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
 * steps; and the tasks whose pull request jig opened, unless the newest housekeeping run saw it settled (`settled`).
 */
async function taskItems(ctx: JigCtx, live: Live, settled: ReadonlySet<string>, staging: StagingView): Promise<{ items: Item[]; prIds: string[] }> {
  const stopped: Item[] = [];
  const quiet: Item[] = [];
  const gates: Item[] = [];
  const gitSteps: Item[] = [];
  const phaseStops: Array<{ phase: string; id: string; reason: string }> = [];
  const prIds: string[] = [];
  for (const t of live.tasks) {
    if (t.prUrl !== "" && !settled.has(t.id)) prIds.push(t.id);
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
    // A run that is on, not paused and not waiting for CI in a ship, with no sign of work for an hour (core/task/stuck.ts).
    if (t.autopilot === "on" && t.paused !== "true" && shippingSince(ctx, t.id) === "") {
      const s = await stalled(ctx, t.id, t.wt);
      if (s !== undefined) {
        const last = `${s.event}${s.text !== "" ? ` ${s.text}` : ""} at ${whenLocal(s.at)}`;
        quiet.push(
          item(
            "autopilot-stalled",
            "task",
            t.id,
            t.id,
            "Autopilot shows no sign of work",
            `No sign of work for ${idleWords(s.idle)}; last record: ${last}`,
            `Look at the session or helper running it: a command may be waiting for input. Stop that command; if the run cannot go on: jig task autopilot ${t.id} stop --reason <text>.`,
          ),
        );
      }
    }
    if (t.gate === "waiting") {
      gates.push(item("gate-waiting", "task", t.id, t.id, "A design is waiting for your decision", "design.md in the task's workspace", "Read the design the agent showed you and approve it, or say what to change."));
    } else if (t.gate === "changed") {
      gates.push(item("gate-changed", "task", t.id, t.id, "A design changed after you approved it", "design.md in the task's workspace", "Read what changed and approve it again before the work goes on."));
    }
    // A task parked at the staging branch has taken its git step already.
    if (t.status === "ready" && t.kc === "true" && t.prUrl === "" && !staging.parked.has(t.id)) {
      const { level, key } = await shipGit(ctx, t);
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
  return { items: [...phaseItems(ctx, phaseStops), ...stopped, ...quiet, ...gates, ...gitSteps], prIds };
}

/** `jig_shipping_since_v <id>`: when a `jig task ship` of the task began waiting for CI, while it still does; "" otherwise. */
export function shippingSince(ctx: JigCtx, id: string): string {
  if (!validTaskId(id)) return "";
  const rec = readText(paths.join(cloneRoot(ctx.root), ".ai", "runtime", "shipping", id));
  if (rec === undefined) return "";
  const value = (key: string): string => {
    for (const raw of rec.split("\n")) {
      const line = raw.replace(/\r$/, "");
      if (line.startsWith(`${key}: `)) return line.slice(key.length + 2);
    }
    return "";
  };
  const pid = value("pid");
  if (!/^[0-9]+$/.test(pid) || !pidAlive(Number(pid))) return "";
  const deadline = value("deadline");
  // The real clock: the deadline is a wait, never pinned.
  if (!/^[0-9]+$/.test(deadline) || Math.floor(Date.now() / 1000) > Number(deadline)) return "";
  return value("since");
}

/** What a pull request item says of its pull request (`_status_pr_item_v`), from the forge cache alone. */
interface PrFacts {
  readonly detail: string;
  readonly extra: string;
  readonly ci: string;
  readonly mergeable: string;
  /** The person's move on it: `land` into the staging branch, or `merge`. */
  readonly move: "land" | "merge";
}

/**
 * `_status_pr_item_v <id> <fallback> <task-url> <move> [<review>]`: the words for the pull request's state from the forge
 * cache's newest line from the task's branch into its base — into the staging branch for a parked task (`land`), or when
 * the cache holds only that one, which makes the move `land` — the fallback when the cache does not say, and the item's
 * data for `jig status --json`. <review> is the parked task's review and reviewers, when the caller knows it better.
 */
function prFacts(
  ctx: JigCtx,
  cache: readonly string[],
  stagingBranch: string,
  id: string,
  fallback: string,
  taskUrl: string,
  asked: "land" | "merge",
  review?: { review: string; waiting: string },
): PrFacts {
  let move = asked;
  let branch = "";
  let base = "";
  if (validTaskId(id)) {
    branch = stateGet(ctx, id, "branch");
    base = taskBase(ctx, id);
  }
  let e: CacheEntry = NO_ENTRY;
  if (move === "land" && stagingBranch !== "" && branch !== "") {
    e = cacheEntry(cache, branch, stagingBranch);
    if (e.state !== "") base = stagingBranch;
  }
  if (e.state === "") e = cacheEntry(cache, branch, base);
  if (e.state === "" && stagingBranch !== "" && branch !== "") {
    e = cacheEntry(cache, branch, stagingBranch);
    if (e.state !== "") {
      base = stagingBranch;
      move = "land";
    }
  }
  if (move === "land" && stagingBranch !== "") base = stagingBranch;
  const state = e.state;
  const at = e.at;
  const url = e.url !== "" ? e.url : taskUrl;
  const ci = e.ci;
  const mergeable = e.mergeable;
  let rv = e.review;
  let wf = e.waiting;
  if (review !== undefined) {
    rv = review.review === "-" ? "" : review.review;
    wf = review.waiting === "-" ? "" : review.waiting;
  }
  let words = fallback;
  if (state !== "" && at !== "") {
    if (state === "open" && mergeable === "conflicting") words = `it conflicts with ${base}, as of ${at}`;
    else if (state === "open" && mergeable === "mergeable" && ci === "green") words = `CI is green and it merges cleanly, as of ${at}`;
    else if (state === "open" && ci === "green") words = `CI is green, as of ${at}`;
    else if (state === "open" && ci === "red") words = `CI is red, as of ${at}`;
    else if (state === "open" && ci === "pending") words = `CI is running, as of ${at}`;
    else if (state === "open") words = `open as of ${at}`;
    else words = `${state} as of ${at}`;
  }
  const d = (v: string): string => (v === "" ? "-" : v);
  const extra = [d(branch), d(base), d(state), d(at), d(url), d(ci), d(mergeable), move, d(rv), d(wf)].join("\t");
  return { detail: words, extra, ci, mergeable, move };
}

/** `_status_pr_move_v <move>`: the item's data with another move (its eighth field). */
function withMove(extra: string, move: string): string {
  const f = extra.split("\t");
  f[7] = move;
  return f.join("\t");
}

/**
 * `_status_pr_offered <id> <move>`: why the row of the move is not offered to the person — the agent is on it (an
 * autopilot run, or a `jig task ship` waiting for CI), and for a merge its checks are not green or it conflicts — or ""
 * when it is.
 */
function prWhyNot(ctx: JigCtx, id: string, f: PrFacts): string {
  if (!validTaskId(id)) return "";
  if (stateGet(ctx, id, "autopilot") === "on" || shippingSince(ctx, id) !== "") return "the agent is on it";
  if (f.move === "land") return "";
  if (f.ci === "red" || f.ci === "pending") return "its checks are not green";
  if (f.mergeable === "conflicting") return "it conflicts with its base";
  return "";
}

/** `_status_pr_todo_v <var> <id> [approved]`: the command when its row is offered, else the person's words. */
function prTodo(id: string, why: string, move: "land" | "merge", approved = false): string {
  const cmd = move === "land" ? `jig task land ${id} --by human` : `jig task merge-pr ${id} --by human`;
  const verb = move === "land" ? "Land" : "Merge";
  const word = move === "land" ? "lands" : "merges";
  const lead = approved ? " once it is approved" : "";
  const settled = approved ? "it is approved and that is settled" : "that is settled";
  const seen = approved ? "where the review stands" : "why it waits";
  if (why === "") return `${verb} it${lead}: ${cmd}; see ${seen}: jig task pr-status ${id} --json`;
  return `Not yet: ${why}. A person ${word} it once ${settled}; see ${seen}: jig task pr-status ${id} --json`;
}

/**
 * Item 4 of `_status_attention`: a pull request waiting for review or merge — one jig opened (`pr_url`) that the newest
 * housekeeping run did not see settled, then one that run saw open. A task abandoned since keeps the fact and changes
 * the ask; a task closed since the run, through the merge gate, has none.
 */
async function prItems(ctx: JigCtx, prIds: readonly string[], hkNote: string, staging: StagingView): Promise<Item[]> {
  const cache = await readForgeCache(ctx);
  const open = hkIds(ctx, / remote=open /);
  const openSet = new Set(open);
  const openClosed = new Set(hkIds(ctx, / status=consolidated remote=open /));
  const ids = [...prIds];
  for (const id of open) if (id !== "" && !ids.includes(id)) ids.push(id);
  const out: Item[] = [];
  for (const id of ids) {
    if (id === "") continue;
    let url = "";
    let live = "";
    if (validTaskId(id)) {
      url = stateGet(ctx, id, "pr_url");
      live = stateGet(ctx, id, "status");
    }
    // Parked at the staging branch: `signal` waits for "prepare for prod", not for this pull request, which is on staging;
    // `review, landing` waits for review and for this person to land it.
    const parked = staging.parked.get(id);
    if (parked?.reason === "signal") continue;
    if (parked !== undefined && parked.hint === "landing") {
      const f = prFacts(ctx, cache, staging.prStaging, id, "parked at the staging branch", url, "land");
      out.push(item("pull-request-waiting", "task", id, id, "A pull request is waiting for review and for you to land it", f.detail, prTodo(id, prWhyNot(ctx, id, f), f.move), url, f.extra));
      continue;
    }
    if (parked?.reason === "review" && parked.review !== "approved") {
      // Parked for review and not landing yet: it waits for a review, or was sent back for changes. Approved and not
      // landing (the person's level is `merge`) is judged below as any open pull request.
      const f = prFacts(ctx, cache, staging.prStaging, id, "parked at the staging branch", url, "land", { review: parked.review, waiting: parked.waiting });
      let detail = f.detail;
      if (parked.waiting !== "-" && parked.waiting !== "") detail = `waiting for review from ${parked.waiting.split(",").join(", ")}; ${detail}`;
      if (parked.review === "changes") {
        // Its move is the fix, not a landing the command refuses: the item carries the resume row instead of land.
        out.push(
          item(
            "pull-request-waiting",
            "task",
            id,
            id,
            "Changes were requested on a pull request",
            detail,
            `Take it back for a fix: jig task resume ${id}; see the review: jig task pr-status ${id} --json`,
            url,
            withMove(f.extra, "resume"),
          ),
        );
      } else {
        out.push(item("pull-request-waiting", "task", id, id, "A pull request is waiting for review", detail, prTodo(id, prWhyNot(ctx, id, f), f.move, true), url, f.extra));
      }
      continue;
    }
    if (live === "consolidated" && url !== "" && openSet.has(id) && !openClosed.has(id)) continue;
    if (live === "abandoned" || live === "archived") {
      out.push(
        item(
          "pull-request-of-abandoned-task",
          "task",
          id,
          id,
          "A pull request was open for a task you abandoned",
          hkNote !== "" ? `open as of ${hkNote}` : "",
          "It may have been closed or merged since: jig last asked the forge then. Run jig housekeeping to refresh, then close on the forge what is still open, or reopen the task. Nothing here will merge it.",
          url,
        ),
      );
    } else if (openSet.has(id)) {
      const f = prFacts(ctx, cache, staging.prStaging, id, `open as of ${hkNote}`, url, "merge");
      const why = prWhyNot(ctx, id, f);
      const still = why === "" ? (f.move === "land" ? `jig task land ${id} --by human` : `jig task merge-pr ${id} --by human`) : `not yet: ${why}; a person takes it once that is settled`;
      out.push(
        item(
          "pull-request-was-open",
          "task",
          id,
          id,
          "A pull request was open at the last housekeeping run",
          f.detail,
          `It may have been merged since: jig last asked the forge then. Run jig housekeeping to refresh, or see it now: jig task pr-status ${id} --json; then, if it is still open: ${still}`,
          url,
          f.extra,
        ),
      );
    } else {
      const f = prFacts(ctx, cache, staging.prStaging, id, "opened by jig task ship", url, "merge");
      out.push(item("pull-request-waiting", "task", id, id, "A pull request is waiting for review or merge", f.detail, prTodo(id, prWhyNot(ctx, id, f), f.move), url, f.extra));
    }
  }
  return out;
}

/**
 * Item 4b of `_status_attention`: the staging drift report, read from git and the forge cache by branch name, so a
 * colleague's task waiting on staging is named too. The person's own commits on staging only, until acknowledged
 * (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged).
 */
function driftItems(staging: StagingView): Item[] {
  const d = staging.drift;
  if (d === undefined) return [];
  const s = staging.driftStaging;
  const out: Item[] = [];
  for (const u of d.unpromoted) {
    const promote = u.here ? `run jig task promote ${u.id}` : `run jig task promote ${u.id} from any checkout, or ask its owner`;
    out.push(
      item("staging-unpromoted", "task", u.id, u.id, `Waiting on ${s} with no promotion`, `${u.branch} has been on ${s} for ${u.days} day(s)`, `Once it passed its test on ${s}, ${promote}. Jig takes nothing off ${s}.`, "", `${u.branch}\t${u.days}`),
    );
  }
  for (const c of d.conflicting) {
    out.push(
      item(
        "promotion-conflicting",
        "task",
        c.id,
        c.id,
        `The promotion conflicts with ${c.base}`,
        `open and conflicting as of ${c.at}, as the forge last said`,
        `Run jig task promote ${c.id} again: it pushes a merge of ${c.base} into the task branch once that merge is resolved, and names the files that conflict.`,
        c.url,
        `${c.branch}\t${c.base}\topen\t${c.at}`,
      ),
    );
  }
  if (d.unowned !== undefined) {
    const cmd = d.unowned.command;
    // The count, then each listed commit as <sha><GS><date><GS><subject>, tab-separated.
    const list = d.unowned.commits.map((o) => `\t${o.sha}\u001d${o.date}\u001d${o.subject}`).join("");
    out.push(
      item(
        "staging-unowned",
        "project",
        "",
        "",
        `Your work on ${s} that no live task branch holds`,
        `${d.unowned.count} commit(s) of yours on ${s} that the base does not have`,
        `Bring what the base still needs to it through a task; once you know the rest, run ${cmd} to stop being told (${cmd} --dry-run lists them). Jig takes nothing off ${s}.`,
        "",
        `${d.unowned.count}${list}`,
      ),
    );
  }
  return out;
}

/** Items 5 and 6 of `_status_attention`: what the newest housekeeping run flagged and this disk does not disprove. */
function flagItems(ctx: JigCtx, hkNote: string): Item[] {
  const out: Item[] = [];
  const per = (kind: string, ids: readonly string[], title: string, todo: string): void => {
    for (const id of ids) if (id !== "") out.push(item(kind, "task", id, id, title, hkNote, todo));
  };
  const nc = flaggedIds(ctx, "needs-consolidation");
  const archived = (id: string): boolean => validTaskId(id) && stateGet(ctx, id, "status") === "archived";
  per("needs-consolidation", nc.filter((id) => !archived(id)), "Merged: the task can be closed", "Tell the agent to close this task (jig-consolidate).");
  for (const id of nc.filter(archived)) {
    out.push(item("needs-consolidation", "task", id, id, "Merged: the task can be closed", hkNote, `It is archived: run jig task unarchive ${id}, then tell the agent to close it (jig-consolidate).`));
  }
  per("wrong-base", flaggedIds(ctx, "wrong-base"), "The work landed on a different branch than planned", "Check where its pull request was merged; the details are in .ai/runtime/housekeeping.log.");
  per("closed-unmerged", flaggedIds(ctx, "abandoned?"), "The pull request was closed without merging", "Reopen it, or tell the agent to abandon the task.");
  out.push(...keptItems(ctx, hkNote));
  return out;
}

/** `_status_hk_stale <at> <forge>`: the pull request states of that run cannot be trusted as current. */
export function hkStale(ctx: JigCtx, at: string, forge: string): boolean {
  if (forge === "failed") return true;
  const cadence = cfg(ctx, ctx.keys, "housekeeping.cadence", "1d");
  const raw = cadence.endsWith("d") ? cadence.slice(0, -1) : cadence;
  const days = /^[0-9]+$/.test(raw) ? Number(raw) : 1;
  const past = utcEpoch(at);
  if (past === undefined) return true;
  return ctx.clock.epoch() - past > days * 86400;
}

/** The item for a checkout that stands on a finished task's branch (adr-20261216-a-finished-branch-leaves-the-checkout). */
async function finishedCheckoutItem(ctx: JigCtx, lv: Awaited<ReturnType<typeof finishedBranch>>): Promise<Item> {
  const finished = lv.finished as string;
  const auto = (await leaveBlockers(ctx, lv, "auto"))[0];
  const command = (await leaveBlockers(ctx, lv, "command"))[0];
  const why = finished === "merged" ? `its work is in ${lv.base}` : lv.task === undefined ? finished : `task ${lv.task} is ${finished}`;
  const detail =
    `${lv.branch} is finished (${why}); ` + (auto === undefined ? "housekeeping switches this checkout to " + lv.base + " on its next run" : `not switched: ${auto.text}`);
  const base: Item = item("checkout-on-finished-branch", "project", "", lv.task ?? "", "This checkout is still on a finished task's branch", detail, `jig checkout base --from ${lv.branch}`);
  return {
    ...base,
    checkout: { branch: lv.branch, base: lv.base, task: lv.task ?? null, finished, blocked: auto?.code ?? null },
    actions: [{ id: "switch-to-base", command: `jig checkout base --from ${lv.branch}`, reason: command === undefined ? "" : `checkout base: ${command.text}` }],
  };
}

/**
 * An epic whose spec is only on its own branch, one item each (core/spec/onepic.ts): Jig cannot see it until its spec is
 * declared on the base, and the item says how.
 */
export async function epicNotOnBaseItems(ctx: JigCtx): Promise<Item[]> {
  const base = baseBranch(ctx);
  return (await specsOnlyOnEpics(ctx)).map((s) =>
    item(
      "epic-spec-not-on-base",
      "project",
      "",
      "",
      "An epic is invisible to Jig: its spec is not on the base branch",
      notOnBaseDetail(s),
      `Jig reads specs from ${base}, so this epic is missing from jig spec list and jig status; ${declareFix(s, base)}.`,
    ),
  );
}

/** `_status_attention`, in its order. */
export async function attention(ctx: JigCtx, live: Live, counts: Counts, staging: StagingView): Promise<Item[]> {
  const items: Item[] = [];
  const latest = latestReleaseAvailable(ctx);
  if (latest !== "") items.push(item("release-available", "project", "", "", `jig v${latest} is out`, "", "jig self-update, then jig upgrade"));
  const behind = await projectBehind(ctx);
  let covered = false;
  for (const u of await upgradePrs(ctx)) {
    if (behind !== undefined && (u.to === "-" || !versionNewer(behind.to, u.to))) covered = true;
    const url = u.url === "-" ? "" : u.url;
    if (u.state === "open") {
      items.push(
        item(
          "upgrade-pull-request-waiting",
          "project",
          "",
          "",
          "An upgrade of Jig waits for its pull request to be merged",
          `${u.branch} into ${u.base}, open as of ${u.at}`,
          "Review and merge the pull request, then run jig upgrade --land to bring it here.",
          url,
          `${u.branch}\t${u.base}\topen\t${u.at}\t${u.to}`,
        ),
      );
    } else {
      items.push(
        item(
          "upgrade-pull-request-merged",
          "project",
          "",
          "",
          "An upgrade of Jig was merged but is not here yet",
          `${u.branch} merged into ${u.base} as of ${u.at}; ${u.base} here is still at ${u.have}`,
          "jig upgrade --land",
          url,
          `${u.branch}\t${u.base}\tmerged\t${u.at}\t${u.to}`,
        ),
      );
    }
  }
  // The checkout stands on a finished task's branch: the way to a newer Jig is off it, not a merge into it.
  const lv = await finishedBranch(ctx);
  if (behind !== undefined && !covered) {
    const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
    const branch = lv.branch;
    let have = "";
    if (branch !== "" && branch !== base) {
      const m = /^jig\.version:[ \t]*(.*)$/m.exec((await showPath(ctx, `refs/heads/${base}`, ".ai/manifest")) ?? "");
      have = m === null ? "" : (m[1] as string).split("+")[0] as string;
    }
    if (have !== "" && !versionNewer(behind.to, have)) {
      if (lv.finished === undefined) {
        items.push(item("upgrade-on-base", "project", "", "", `Jig on ${base} is newer than on this branch`, `${branch} runs ${behind.from}; ${base} here already has ${have}`, `git merge ${base}`));
      }
    } else {
      items.push(item("upgrade-available", "project", "", "", "Jig in this project is older than on this machine", `this project runs ${behind.from}; this machine has ${behind.to}`, "jig upgrade"));
    }
  }
  if (lv.finished !== undefined) items.push(await finishedCheckoutItem(ctx, lv));
  const run = lastRun(ctx);
  const hkNote = run === undefined ? "" : `housekeeping at ${whenLocal(run.at)}`;
  const settled = new Set(hkIds(ctx, / remote=(merged|closed) /));
  const tasks = await taskItems(ctx, live, settled, staging);
  items.push(...tasks.items);
  items.push(...(await prItems(ctx, tasks.prIds, hkNote, staging)));
  items.push(...driftItems(staging));
  items.push(...flagItems(ctx, hkNote));
  for (const t of live.tasks) {
    if (t.ooo === "") continue;
    items.push(
      item("started-out-of-order", "task", t.id, t.id, `${t.id} was started ahead of the queue`, `ahead of ${t.ooo}: ${t.oooReason}`, `Check the reason; if it does not hold, pause ${t.id} and take ${t.ooo}.`),
    );
  }
  const obase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const ob = (await originCounts(ctx, obase))?.behind;
  if (ob !== undefined && ob > 0) {
    const fetched = await originFetchedAt(ctx);
    items.push(
      item("base-behind-origin", "project", "", "", "This checkout is behind origin", `${obase} is ${ob} commit(s) behind origin/${obase}${fetched !== "" ? `, as of the fetch at ${fetched}` : ""}`, "jig refresh"),
    );
  }
  items.push(...(await epicNotOnBaseItems(ctx)));
  if (counts.proposals !== undefined && counts.proposals > 0) {
    items.push(item("knowledge-proposed", "project", "", "", "Knowledge is waiting for your decision", `${counts.proposals} document(s) proposed`, "Ask the agent: what's proposed? (jig-accept)"));
  }
  if (counts.sources !== undefined && counts.sources > 0) {
    items.push(item("sources-changed", "project", "", "", "Adopted rule files changed since you approved them", `${counts.sources} file(s)`, "Ask the agent to go through the changed sources with you (jig-accept)."));
  }
  return items;
}
