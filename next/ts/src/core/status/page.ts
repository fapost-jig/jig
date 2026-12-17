// The status page, `.ai/runtime/status.html` (`_status_html_page` and the section writers of scripts/lib/status.sh):
// one self-contained file that answers what needs the reader, what is running, how far the specifications are, and
// then everything `jig status` prints. Every value is escaped: task ids, reasons, titles and paths are text people wrote.

import { parkedWords } from "./staging.ts";
import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, readText } from "../storage/status.ts";
import { specLink, taskGoal } from "../queue/facts.ts";
import { listRows } from "../spec/list.ts";
import { epicOf, specIds, specsDir } from "../spec/project.ts";
import { specTitle } from "../spec/roadmap.ts";
import { readByteString } from "../storage/spec.ts";
import { readStateValue, validTaskId } from "../storage/state-read.ts";
import type { Item } from "./attention.ts";
import type { Counts } from "./counts.ts";
import { PAGE_SCRIPT, PAGE_STYLE } from "./page-static.ts";
import { agentGitLine, autopilotGitLine, housekeepingAge } from "./report.ts";
import type { Facts } from "./report.ts";
import { draftCount, epicStatus, phaseRows, u } from "./specs.ts";
import type { PhaseLine } from "./specs.ts";
import { blockingFindings, waivers } from "./world.ts";
import { utcAgo } from "../queue/read.ts";
import { specPlan } from "../spec/plan.ts";
import type { LiveTask } from "./world.ts";
import { localStamp, whenLocal } from "./zone.ts";
import { flaggedIds, lastRun } from "../housekeeping/flagged.ts";
import { hkStale } from "./attention.ts";

const REFRESH = 10;

/** `_status_h`: text escaped for HTML text and attribute values. */
export function h(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function htmlItem(label: string, value: string, attention: boolean): string {
  return `<div class="${attention ? "item attention" : "item"}"><dt>${h(label)}</dt><dd>${h(value)}</dd></div>\n`;
}

function htmlCount(label: string, n: number | undefined): string {
  if (n === undefined) return htmlItem(label, "unknown", false);
  if (n === 0) return htmlItem(label, "none", false);
  return htmlItem(label, String(n), true);
}

/** `_status_card`. */
function card(title: string, id: string, detail: string, todo: string, url: string, badge: string): string {
  let s = `<div class="card"><h3>${h(title)}${badge !== "" ? ` ${badge}` : ""}</h3>`;
  if (id !== "" || detail !== "") {
    s += "<p>";
    if (id !== "") s += `<code>${h(id)}</code>`;
    if (id !== "" && detail !== "") s += " · ";
    if (detail !== "") s += h(detail);
    s += "</p>";
  }
  if (url.startsWith("https://")) s += `<p><a href="${h(url)}">${h(url)}</a></p>`;
  else if (url !== "") s += `<p><code>${h(url)}</code></p>`;
  return `${s}<p class="todo">${h(todo)}</p></div>\n`;
}

/** `_status_html_needs`. `stale` says the newest housekeeping run's pull request data cannot be trusted as current. */
function needs(items: readonly Item[], stale: boolean): string {
  let s = '<section id="needs">\n<h2>Needs you</h2>\n';
  if (items.length > 0) {
    s += '<div class="cards">\n';
    for (const it of items) {
      const label = it.stype === "phase" ? `phase ${it.sid}` : it.sid;
      const badge = it.kind === "autopilot-stopped" || it.kind === "phase-stopped" ? '<span class="badge warn">autopilot stopped</span>' : "";
      s += card(it.title, label, it.detail, it.todo, it.url, badge);
    }
    s += "</div>\n";
  } else {
    s += '<p class="nothing">Nothing needs you right now.</p>\n';
    if (stale) s += '<p class="muted">Pull request data is stale, so a pull request waiting for you may be missing here.</p>\n';
  }
  return `${s}</section>\n`;
}

/** `_status_html_stage`: where the task is on its route; only an autopilot run records its stage. */
function stage(ctx: JigCtx, t: LiveTask): string {
  const f = t.facts;
  if (t.autopilot === "on") {
    const repairs = f?.repairs ?? "";
    const st = f === undefined || f.stage === "" || f.stage === "-" ? "starting" : f.stage;
    const at = f?.stageAt ?? "";
    let s = `<span class="badge">autopilot</span> ${h(st)}`;
    const ago = at === "" || at === "-" ? "" : utcAgo(ctx.clock, at);
    if (ago === "just now") s += ' <span class="muted">just started</span>';
    else if (ago !== "") s += ` <span class="muted">for ${h(ago)}</span>`;
    return `${s} <span class="muted">repairs ${h(repairs !== "" ? repairs : "0")}/2</span>`;
  }
  if (t.branch === "") return '<span class="muted">filed, not started</span>';
  let s = "";
  if (t.autopilot === "done" && f !== undefined && f.handover !== "" && f.handover !== "-") s += '<span class="badge">taken over by a person</span> ';
  switch (t.gate) {
    case "waiting":
      return `${s}<span class="badge warn">design at the gate</span>`;
    case "answered":
      return `${s}<span class="badge">answer at the gate, waiting for the agent</span>`;
    case "changed":
      return `${s}<span class="badge warn">design changed after approval</span>`;
    case "approved":
      return `${s}<span class="badge ok">design approved</span>`;
    default:
      return `${s}<span class="muted">not tracked outside autopilot</span>`;
  }
}

/** `_status_html_task_row`. <parked> is the task's parked words, "" when it is not parked. */
function taskRow(ctx: JigCtx, t: LiveTask, parked: string): string {
  let s = `<tr><td class="id"><code>${h(t.id)}</code></td><td>${h(t.cls !== "" ? t.cls : "-")}`;
  if (t.depth === "lean" || t.depth === "hotfix") s += ` <span class="badge">${t.depth}</span>`;
  if (t.lowered !== "") s += ` <span class="badge warn">lowered from ${h(t.lowered)}</span>`;
  if (waivers(ctx, t.id) !== "") s += ' <span class="badge warn">hook waived</span>';
  if (t.ooo !== "") s += ` <span class="badge warn" title="${h(`ahead of ${t.ooo}${t.oooReason !== "" ? `: ${t.oooReason}` : ""}`)}">out of order</span>`;
  s += `</td><td>${h(t.status)}`;
  if (t.paused === "true") {
    s += ' <span class="badge warn">paused</span>';
    if (t.reason !== "") s += ` <span class="muted">${h(t.reason)}</span>`;
  }
  if (parked !== "") s += ` <span class="badge">parked: ${h(parked)}</span>`;
  s += "</td><td>";
  s += stage(ctx, t);
  s += t.base !== "" ? `</td><td>${h(t.base)}</td>` : '</td><td class="muted">-</td>';
  s += t.wt !== "" ? `<td class="path"><code>${h(t.wt)}</code><br><span class="muted">${h(String(t.uncommitted))} uncommitted</span></td>` : '<td class="muted">-</td>';
  const receipt = t.receipt.replace(/^receipt: /, "");
  const cls = receipt === "current" ? "ok" : receipt.startsWith("stale") || receipt.includes("required") ? "bad" : "";
  s += `<td><span class="badge${cls !== "" ? ` ${cls}` : ""}">${h(receipt)}</span></td>`;
  const blocking = blockingFindings(ctx, t.id);
  if (blocking.length === 0) return `${s}<td class="muted">none</td></tr>`;
  s += '<td><ul class="findings">';
  for (const b of blocking) if (b !== "") s += `<li><code>${h(b)}</code></li>`;
  return `${s}</ul><span class="muted">details: <code>jig task findings ${h(t.id)}</code></span></td></tr>`;
}

function taskTable(rows: string): string {
  return (
    '<div class="scroll"><table>\n' +
    "<thead><tr><th>Task</th><th>Class</th><th>Status</th><th>Stage</th><th>Base</th><th>Worktree</th><th>Review receipt</th><th>Blocking findings</th></tr></thead>\n<tbody>\n" +
    rows +
    "</tbody>\n</table></div>\n"
  );
}

export interface Group {
  readonly key: string;
  readonly title: string;
  readonly kind: string;
  readonly done: number | undefined;
  readonly total: number | undefined;
}

/** `_status_task_groups`: the specs the running tasks belong to, epics first, then specs, in spec order. */
export function taskGroups(ctx: JigCtx, ids: readonly string[], phases: readonly PhaseLine[]): { groups: Group[]; of: Map<string, string> } {
  const root = specsDir(ctx.root);
  const of = new Map<string, string>();
  const used = new Set<string>();
  for (const id of ids) {
    let sid = "";
    const md = readText(paths.join(ctx.root, ".ai", "workspace", "tasks", id, "task.md"));
    if (md !== undefined) {
      const link = specLink(md);
      if (link.kind === "spec") sid = link.id;
    }
    if (sid !== "" && !isDir(paths.join(root, sid))) sid = "";
    of.set(id, sid);
    if (sid !== "") used.add(sid);
  }
  const groups: Group[] = [];
  if (used.size === 0) return { groups, of };
  const sums = new Map<string, { d: number; t: number }>();
  for (const p of phases) {
    const s = sums.get(p.id) ?? { d: 0, t: 0 };
    sums.set(p.id, { d: s.d + p.done, t: s.t + p.total });
  }
  for (const pass of ["epic", "spec"]) {
    for (const sid of specIds(ctx.root)) {
      if (!used.has(sid)) continue;
      const roadmap = paths.join(root, sid, "roadmap.md");
      const kind = isFile(roadmap) && epicOf(roadmap) !== "" ? "epic" : "spec";
      if (kind !== pass) continue;
      const spec = paths.join(root, sid, "spec.md");
      const title = isFile(spec) ? u(specTitle(readByteString(spec) ?? "")) : "";
      const sum = sums.get(sid);
      groups.push({ key: sid, title: title !== "" ? title : sid, kind, done: sum?.d, total: sum?.t });
    }
  }
  return { groups, of };
}

/** `_status_html_tasks`: "Running now". */
function tasksSection(ctx: JigCtx, f: Facts, phases: readonly PhaseLine[]): string {
  let s = '<section id="tasks">\n<h2>Running now</h2>\n';
  const ranked: Array<{ rank: number; id: string; row: string }> = [];
  let paused = "";
  let parked = "";
  for (const t of f.live.tasks) {
    if (t.autopilot === "stopped") continue;
    const p = f.staging.parked.get(t.id);
    const row = taskRow(ctx, t, p === undefined ? "" : parkedWords(p));
    // Waiting at the staging branch: not running, listed apart like a pause.
    if (p !== undefined) {
      parked += `${row}\n`;
      continue;
    }
    if (t.paused === "true") {
      paused += `${row}\n`;
      continue;
    }
    const rank = t.autopilot === "on" ? 1 : t.branch === "" ? 4 : t.status === "ready" ? 3 : 2;
    ranked.push({ rank, id: t.id, row });
  }
  // `sort -s -t TAB -k 1,1`: stable by rank.
  const sorted = ranked.map((r, i) => ({ ...r, i })).sort((a, b) => a.rank - b.rank || a.i - b.i);
  const { groups, of } = taskGroups(
    ctx,
    ranked.map((r) => r.id),
    phases,
  );
  if (sorted.length === 0) {
    s += '<p class="empty">Nothing is running.</p>\n';
  } else if (groups.length === 0) {
    s += taskTable(sorted.map((r) => `${r.row}\n`).join(""));
  } else {
    const all: Array<Group | undefined> = [...groups, undefined];
    for (const g of all) {
      let heading: string;
      const key = g?.key ?? "";
      if (g !== undefined) {
        heading = `<h3><code>${h(g.key)}</code>`;
        if (g.title !== g.key) heading += ` ${h(g.title)}`;
        heading += ` <span class="badge">${h(g.kind)}</span>`;
        if (g.total !== undefined && g.done !== undefined) {
          const pct = g.total === 0 ? 0 : Math.trunc((g.done * 100) / g.total);
          heading += ` <span class="muted"><span class="bar"><span style="width: ${pct}%"></span></span>${h(String(g.done))}/${h(String(g.total))} done</span>`;
        }
        heading += "</h3>";
      } else {
        heading = "<h3>Other tasks</h3>";
      }
      const body = sorted
        .filter((r) => (of.get(r.id) ?? "") === key)
        .map((r) => `${r.row}\n`)
        .join("");
      if (body === "") continue;
      s += `${heading}\n${taskTable(body)}`;
    }
  }
  if (paused !== "") s += `<details id="paused"><summary>Paused</summary>\n${taskTable(paused)}</details>\n`;
  if (parked !== "") s += `<details id="parked"><summary>Parked at the staging branch</summary>\n${taskTable(parked)}</details>\n`;
  if (f.live.archived.length > 0) {
    s += `<details id="archived"><summary>Archive (${f.live.archived.length})</summary>\n`;
    s += '<div class="scroll"><table>\n<tr><th>Task</th><th>Goal</th><th>Archived</th><th>Reason</th></tr>\n';
    for (const id of f.live.archived) {
      if (id === "") continue;
      let goal = "";
      let at = "";
      let why = "";
      if (validTaskId(id)) {
        const md = paths.join(ctx.root, ".ai", "workspace", "tasks", id, "task.md");
        goal = taskGoal(isFile(md) ? readText(md) : undefined);
        at = readStateValue(ctx, id, "archived_at") ?? "";
        why = readStateValue(ctx, id, "archived_reason") ?? "";
      }
      s += `<tr><td><code>${h(id)}</code></td><td>${h(goal)}</td><td>${h(at)}</td><td>${h(why)}</td></tr>\n`;
    }
    s += "</table></div>\n</details>\n";
  }
  if (f.live.finished > 0) s += `<p class="muted">${f.live.finished} finished, not listed (<code>jig task list --all</code>).</p>\n`;
  return `${s}</section>\n`;
}

/** `_status_phase_of`: the run's phase, "" when it is not part of one. */
function phaseOf(t: LiveTask): string {
  const p = t.facts?.phase ?? "";
  return p === "-" ? "" : p;
}

/** `_status_phase_slots`: "N of M slots free", floored at zero. */
function phaseSlots(limit: string, building: string): string {
  if (!/^[0-9]+$/.test(`${limit}${building}`)) return "";
  const free = Math.max(0, Number(limit) - Number(building));
  return `${free} of ${limit} slots free`;
}

/** `_status_html_phase_tasks`: the live tasks of one phase, each with its run, pull request and receipt. */
function phaseTasks(f: Facts, want: string): string {
  let body = "";
  for (const t of f.live.tasks) {
    if (phaseOf(t) !== want) continue;
    body += `<tr><td class="id"><code>${h(t.id)}</code></td>`;
    body += t.kc === "true" ? "<td>waiting to ship</td>" : `<td>${h(t.autopilot !== "" ? t.autopilot : "building")}</td>`;
    body += t.prUrl.startsWith("https://") ? `<td><a href="${h(t.prUrl)}">${h(t.prUrl)}</a></td>` : '<td class="muted">-</td>';
    body += `<td>${h(t.receipt.replace(/^receipt: /, ""))}</td></tr>\n`;
  }
  if (body === "") return "";
  return `<div class="scroll"><table>\n<thead><tr><th>Task</th><th>Run</th><th>Pull request</th><th>Receipt</th></tr></thead>\n<tbody>\n${body}</tbody>\n</table></div>\n`;
}

/** `_status_html_one_phase`: one running phase — its waves and free slots (`spec plan`), its tasks, its blockers. */
async function onePhase(ctx: JigCtx, f: Facts, phase: string): Promise<string> {
  const slash = phase.lastIndexOf("/");
  const sid = slash < 0 ? phase : phase.slice(0, slash);
  const num = slash < 0 ? phase : phase.slice(slash + 1);
  let s = `<h3><code>${h(sid)}</code> · phase ${h(num)}</h3>\n`;
  let rows = "";
  try {
    await specPlan(async () => Promise.resolve(ctx), [sid, "--phase", num, "--format", "tsv"], {
      out: (b) => {
        rows += b;
      },
      err: () => undefined,
    });
  } catch {
    rows = "";
  }
  rows = u(rows).replace(/\n+$/, "");
  let waves = "";
  let slots = "";
  let blockers = "";
  let problems = "";
  if (rows === "") {
    s += `<p class="empty">No plan for this phase here; <code>jig spec plan ${h(sid)} --phase ${h(num)}</code> says why.</p>\n`;
  } else {
    for (const line of rows.split("\n")) {
      const [kind = "", a = "", b = "", ...rest] = line.split("\t");
      const c = rest.join("\t");
      if (kind === "parallel") slots = phaseSlots(a, b);
      else if (kind === "wave") waves += `${waves !== "" ? ", " : ""}wave ${a} ${b}`;
      else if (kind === "blocker") blockers += `${blockers !== "" ? ", " : ""}${b}`;
      else if (kind === "problem") problems += `<li>${h(`wave ${a}: "${c}" is ${b}`)}</li>`;
    }
    s += `<p class="muted">${h(waves !== "" ? waves : "no waves")}${slots !== "" ? ` · ${h(slots)}` : ""}</p>\n`;
  }
  s += phaseTasks(f, phase);
  if (blockers !== "") s += `<p class="muted">The next wave waits on: ${h(blockers)}.</p>\n`;
  if (problems !== "") s += `<p>The waves list has a problem:</p>\n<ul>${problems}</ul>\n`;
  return s;
}

/** `_status_html_phase_run`: the phases a running or stopped autopilot run belongs to. */
async function phaseRun(ctx: JigCtx, f: Facts): Promise<string> {
  const phases: string[] = [];
  for (const t of f.live.tasks) {
    if (t.autopilot !== "on" && t.autopilot !== "stopped") continue;
    const p = phaseOf(t);
    if (p !== "" && !phases.includes(p)) phases.push(p);
  }
  if (phases.length === 0) return "";
  let s = '<section id="phase-run">\n<h2>Phase run</h2>\n';
  for (const p of phases.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) s += await onePhase(ctx, f, p);
  return `${s}</section>\n`;
}

/** `_status_html_specs`. */
async function specsSection(ctx: JigCtx, phases: readonly PhaseLine[]): Promise<string> {
  let s = '<section id="specs">\n<h2>Specifications</h2>\n';
  const rows = await listRows(ctx);
  if (rows.length === 0) return `${s}<p class="empty">No specifications.</p>\n</section>\n`;
  s += '<div class="scroll"><table>\n<thead><tr><th>Spec</th><th>Title</th><th>Progress</th></tr></thead>\n<tbody>\n';
  for (const [id, title, state] of rows) s += `<tr><td><code>${h(u(id))}</code></td><td>${h(u(title))}</td><td>${h(u(state))}</td></tr>\n`;
  s += "</tbody>\n</table></div>\n";
  for (const [bid, btitle] of rows) {
    const id = u(bid);
    let body = "";
    let source = "";
    for (const p of phases) {
      if (p.id !== id) continue;
      if (p.source !== "") source = p.source;
      const pct = p.total === 0 ? 0 : Math.trunc((p.done * 100) / p.total);
      const phase = p.phase === "-" ? "" : p.phase;
      const ptitle = p.title === "-" ? "" : p.title;
      body += `<tr><td>${h(phase)}</td><td>${h(ptitle)}</td><td><span class="bar"><span style="width: ${pct}%"></span></span>${h(String(p.done))}/${h(String(p.total))} done</td><td>${h(String(p.filed))}</td><td>${h(String(p.fog))}</td></tr>\n`;
    }
    if (body === "") continue;
    s += `<h3><code>${h(id)}</code> ${h(u(btitle))}</h3>\n`;
    if (source !== "") s += `<p class="muted">From ${h(source)}.</p>\n`;
    s += '<div class="scroll"><table>\n<thead><tr><th>Phase</th><th>Title</th><th>Progress</th><th>Filed</th><th>Fog</th></tr></thead>\n<tbody>\n';
    s += `${body}</tbody>\n</table></div>\n`;
  }
  const epics = await epicStatus(ctx);
  if (epics.length > 0) s += `<ul>\n${epics.map((e) => `<li>${h(e)}</li>\n`).join("")}</ul>\n`;
  return `${s}</section>\n`;
}

/** `_status_html_summary`. */
function summary(ctx: JigCtx, f: Facts, counts: Counts): string {
  let s = '<section id="summary">\n<h2>At a glance</h2>\n<dl class="summary">\n';
  s += htmlItem("Current task", f.current, false);
  if (f.next !== "") s += htmlItem("Next task", f.next.replace(/^next: /, ""), false);
  s += htmlCount("Knowledge awaiting decision", counts.proposals);
  s += htmlCount("Linked sources changed", counts.sources);
  const drafts = draftCount(ctx);
  if (drafts !== 0) s += htmlItem("Idea drafts", String(drafts), false);
  s += htmlCount("Needs consolidation", flaggedIds(ctx, "needs-consolidation").length);
  s += htmlCount("Worktrees kept", flaggedIds(ctx, "worktree-kept").length);
  s += htmlCount("Landed on the wrong base", flaggedIds(ctx, "wrong-base").length);
  s += htmlItem("Housekeeping last ran", housekeepingAge(ctx), false);
  s += htmlItem("agent.git", agentGitLine(ctx).replace(/^agent\.git: /, ""), false);
  const ap = autopilotGitLine(ctx);
  if (ap !== "") s += htmlItem("autopilot.git", ap.replace(/^autopilot\.git: /, ""), false);
  return `${s}</dl>\n</section>\n`;
}

/** `_status_html_freshness`'s first paragraph: how current the pull request data of the newest housekeeping run is. */
function freshness(run: { at: string; forge: string } | undefined, stale: boolean): string {
  if (run === undefined) return '<p class="muted">Housekeeping has not run yet: a pull request shows here only when jig opened it, until <code>jig housekeeping</code> runs.</p>\n';
  const when = h(whenLocal(run.at));
  if (run.forge === "none") return `<p class="muted">Housekeeping last ran at ${when}, with no GitHub or GitLab to ask: open pull requests are shown only for tasks jig opened them for.</p>\n`;
  if (stale) return `<p class="muted">Pull request data from housekeeping at ${when} <span class="badge warn">stale</span> — run <code>jig housekeeping</code> to update it.</p>\n`;
  return `<p class="muted">Pull request data from housekeeping at ${when}.</p>\n`;
}

/** `_status_html_page`: the whole page. `report` is the plain report's text without its last newline. */
export async function pageHtml(ctx: JigCtx, f: Facts, items: readonly Item[], report: string): Promise<string> {
  const project = paths.basename(ctx.root);
  const generated = localStamp(ctx.clock.epoch(), true);
  const phases = await phaseRows(ctx);
  let s = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="color-scheme" content="light dark">\n';
  s += `<noscript><meta http-equiv="refresh" content="${REFRESH}"></noscript>\n`;
  s += `<title>Jig status: ${h(project)}</title>\n`;
  s += PAGE_STYLE;
  s += "<h1>Jig status</h1>\n";
  s += `<p class="muted">Project <strong>${h(project)}</strong> · updated ${h(generated)} · jig ${h(f.version)}</p>\n`;
  s += `<p class="muted">This page refreshes itself every ${REFRESH} seconds while it is open, and jig redraws it whenever a task changes.</p>\n`;
  const run = lastRun(ctx);
  const stale = run !== undefined && hkStale(ctx, run.at, run.forge);
  s += freshness(run, stale);
  if (f.counts.at !== "") s += `<p class="muted">Knowledge and upgrade counts from the last full <code>jig status</code> at ${h(whenLocal(f.counts.at))}.</p>\n`;
  s += needs(items, stale);
  s += await phaseRun(ctx, f);
  s += tasksSection(ctx, f, phases);
  s += await specsSection(ctx, phases);
  s += summary(ctx, f, f.counts);
  s += '<section id="report">\n<h2>Full report</h2>\n';
  s += `<details id="full-report"><summary>What <code>jig status</code> prints</summary>\n<pre>${h(report)}</pre>\n</details>\n</section>\n`;
  s += "</main>\n";
  s += PAGE_SCRIPT;
  s += "</body>\n</html>\n";
  return s;
}
