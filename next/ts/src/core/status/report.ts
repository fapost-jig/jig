// The plain report `jig status` prints (`_status_report` of scripts/lib/status.sh and the line helpers it calls): what
// every reader that is not a terminal gets — a pipe, an agent, the status page. Line for line as bash prints it, for the
// worlds the port draws (world.ts refuses the others), the housekeeping log's flags and the forge cache's upgrade pull
// requests included.

import type { JigCtx } from "../context.ts";
import { git, text as bytesText } from "../exec.ts";
import { adapterNamed } from "../install/adapters.ts";
import { manifestEntries } from "../install/manifest.ts";
import { sectionReportState } from "../install/section.ts";
import { versionNewer } from "../install/upgrade.ts";
import { hashList } from "../git/hash.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import { fileAgeDays } from "../storage/housekeeping.ts";
import { isDir, isFile, isSymlink, physicalDir, readBytes, readDir, readLink, readText } from "../storage/status.ts";
import { pauseRequest, queuePlace, utcAgo } from "../queue/read.ts";
import { adviceText, queueAdvice } from "../queue/next.ts";
import { readQueueFile, readQueueLines } from "../storage/queue.ts";
import { adaptersDir, adapterPresent, globalSource, manifestHeader } from "../storage/adapters.ts";
import { cfg, cfgList, localConfigFile, readConfigFile } from "../storage/config.ts";
import { readGhMemo } from "../storage/gh.ts";
import { cloneRoot, ownTreeRecordFile } from "../storage/revision.ts";
import { isSecretKey, MASK } from "../config/registry.ts";
import { agentGitLevel } from "../config/validate.ts";
import { latestFailure } from "../notify/send.ts";
import { NOTIFY_HOOK_SILENT_STATUS } from "../notify/session.ts";
import { SESSION_HOOK_SILENT_STATUS, hookStartsPort } from "../hooks.ts";
import { writeWaiting } from "../owntree/owntree.ts";
import { releaseVersion, sourceVersion, sourceWhere } from "../version.ts";
import { declaredVersion } from "../storage/framework.ts";
import { Profiles, validName } from "../verify/profiles.ts";
import { shareCandidates } from "../checkout/share.ts";
import { checkoutLines } from "./checkout.ts";
import { keptLines } from "./kept.ts";
import type { Counts } from "./counts.ts";
import { specLines } from "./specs.ts";
import { ReportRefused, autopilotNote, blockingFindings, waivers } from "./world.ts";
import { atLimit, modeOf } from "../task/autopilot.ts";
import type { Live } from "./world.ts";
import { validTaskId } from "../storage/state-read.ts";
import { flaggedIds } from "../housekeeping/flagged.ts";
import { upgradePrs } from "./upgrades.ts";
import { parkedWords } from "./staging.ts";
import type { StagingView } from "./staging.ts";
import { driftLines } from "../staging/drift.ts";

/** What one report is drawn from, read once and shared with the page. */
export interface Facts {
  readonly version: string;
  readonly initialised: boolean;
  readonly counts: Counts;
  readonly live: Live;
  /** `_status_next_line`'s answer, or "" when the clone has no queue or it says nothing. */
  readonly next: string;
  readonly current: string;
  /** The staging flow of the live tasks (staging.ts); NO_STAGING on the direct flow. */
  readonly staging: StagingView;
}

/** `_status_next_line`: the first line `jig queue next` prints, when it is the advice. */
export async function nextLine(ctx: JigCtx): Promise<string> {
  if (readQueueFile(ctx).kind === "missing") return "";
  try {
    const { advice, notQueued } = await queueAdvice(ctx);
    const first = adviceText(ctx, advice, notQueued).split("\n")[0] ?? "";
    return first.startsWith("next: ") ? first : "";
  } catch {
    return "";
  }
}

/** `jig_config_clone_root`'s `.ai/config.local.yaml`. */
function localFile(ctx: JigCtx): string {
  return localConfigFile(ctx);
}

/** `_status_config_local`. */
async function configLocal(ctx: JigCtx, out: string[]): Promise<void> {
  const file = localFile(ctx);
  const own = paths.join(ctx.root, ".ai", "config.local.yaml");
  if (own !== file && isFile(own)) out.push(`config.local: ignored ${own} (a worktree reads ${file})`);
  if (isFile(file)) {
    const seen = new Set<string>();
    for (const line of (readText(file) ?? "").split("\n")) {
      const m = /^([A-Za-z0-9_.-]*):/.exec(line);
      if (m === null) continue;
      const key = m[1] as string;
      if (seen.has(key)) continue;
      seen.add(key);
      if (key === "") continue;
      let value = readConfigFile(file, key) ?? "";
      if (value === "") continue;
      if (ctx.keys.local.has(key)) {
        if (isSecretKey(key)) value = MASK;
        out.push(`config.local: ${key}=${value}`);
      } else {
        out.push(`config.local: ignored ${key} (not a local key)`);
      }
    }
    const r = await git(ctx, cloneRoot(ctx.root), ["check-ignore", "-q", ".ai/config.local.yaml"]);
    if (r.code !== 0) out.push("config.local: .ai/config.local.yaml is not ignored by git and can be committed (fix: jig init)");
  }
  const project = paths.join(ctx.root, ".ai", "config.yaml");
  for (const key of ctx.keys.localOnly) {
    const v = readConfigFile(project, key) ?? "";
    if (v === "") continue;
    if (isSecretKey(key)) {
      out.push(
        `config.local: ${key} in .ai/config.yaml is ignored (set it in .ai/config.local.yaml; a token in a committed file is anyone's once pushed: revoke it with @BotFather)`,
      );
      continue;
    }
    out.push(`config.local: ${key} in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)`);
  }
}

const QUEUES: Record<string, string> = {
  none: "uncommitted files",
  commit: "unpushed commits",
  push: "pushed branches without a pull request",
  pr: "open pull requests",
  merge: "pull requests left open: red or silent CI, a draft, branch protection",
};

/** `_status_agent_git`. */
export function agentGitLine(ctx: JigCtx): string {
  const level = cfg(ctx, ctx.keys, "agent.git", "none");
  if (agentGitLevel(level)) return `agent.git: ${level} (review queue: ${QUEUES[level] ?? ""})`;
  return `agent.git: invalid value ${level} (expected none|commit|push|pr|merge)`;
}

/** `_status_autopilot_git`: "" when it answers from an invalid agent.git (that line says so already). */
export function autopilotGitLine(ctx: JigCtx): string {
  const own = cfg(ctx, ctx.keys, "autopilot.git", "");
  const [level, key] = own !== "" ? [own, "autopilot.git"] : [cfg(ctx, ctx.keys, "agent.git", "none"), "agent.git"];
  if (agentGitLevel(level)) return `autopilot.git: ${level} (from ${key})`;
  if (key === "autopilot.git") return `autopilot.git: invalid value ${level} (expected none|commit|push|pr|merge)`;
  return "";
}

/** `_status_github_account`. */
function githubAccount(ctx: JigCtx, out: string[]): void {
  if (cfg(ctx, ctx.keys, "github.account", "") !== "") return;
  const line = readGhMemo(cloneRoot(ctx.root));
  if (line === undefined) return;
  const f = (line.split("\n")[0] ?? "").split("\t");
  const login = f[1] ?? "";
  const how = (f[2] ?? "").replace(/\t.*$/, "");
  if (how !== "detected" || login === "") return;
  out.push(`github.account: ${login} (found: the gh account that may push here; jig config set --local github.account <login> names another)`);
}

/** The global framework this checkout uses, and the version it declares: `jig_global_executable` read, never run. */
export function globalDeclared(ctx: JigCtx): { src: string; declared: string } | undefined {
  const src = globalSource(ctx.env);
  if (src === undefined) return undefined;
  const declared = declaredVersion(paths.join(src, "scripts"));
  return declared === undefined ? undefined : { src, declared };
}

/** `jig_release_version "v<x>"` succeeds. */
function isRelease(v: string): boolean {
  return releaseVersion(`v${v}`) !== undefined;
}

/** `_status_framework_versions`. */
export async function frameworkVersions(ctx: JigCtx, project: string, out: string[]): Promise<void> {
  const src = globalSource(ctx.env);
  const global = src === undefined ? undefined : await sourceVersion(ctx, src);
  if (src === undefined || global === undefined) {
    out.push(`framework versions: project=${project} global=unavailable`);
    return;
  }
  if (project === global) {
    out.push(`framework versions: project=${project} global=${global} current`);
    return;
  }
  out.push(`framework versions: project=${project} global=${global} mismatch`);
  if (global.includes("+")) {
    out.push(
      `hint: the global jig is on the development channel (${await sourceWhere(ctx, src)}); copy-mode projects take releases only — return it to a release, or develop Jig in a clone of its own`,
    );
    return;
  }
  if (project.includes("+")) {
    out.push(`hint: this project carries unreleased Jig (${project}); \`jig upgrade\` from a released Jig returns it to the release`);
    return;
  }
  if (isRelease(global) && isRelease(project)) {
    if (versionNewer(global, project)) {
      out.push("hint: the global framework is newer; run `jig upgrade --dry-run`");
      return;
    }
    if (versionNewer(project, global)) {
      out.push("hint: the project is newer than the global framework; run `jig self-update`");
      return;
    }
  }
  out.push("hint: run `jig self-update`, then `jig upgrade --dry-run`");
}

/** `_status_latest_release_available`: the version housekeeping found newer than the global framework, or "". */
export function latestReleaseAvailable(ctx: JigCtx): string {
  const text = readText(paths.join(ctx.root, ".ai", "runtime", "latest-release"));
  if (text === undefined) return "";
  let latest = "";
  for (const tok of text.split(/[ \n]/)) if (tok.startsWith("latest=")) latest = tok.slice(7);
  if (latest === "") return "";
  const g = globalDeclared(ctx);
  if (g === undefined) return "";
  if (!isRelease(latest) || !isRelease(g.declared)) return "";
  return versionNewer(latest, g.declared) ? latest : "";
}

/** `_status_report`'s drift lines: one pass over the manifest, one git process for every file still on disk. */
async function drift(ctx: JigCtx, pending: number | undefined, out: string[]): Promise<void> {
  const present: Array<[string, string]> = [];
  const missing: string[] = [];
  for (const line of manifestEntries(ctx.root)) {
    const sp = line.indexOf(" ");
    const mhash = sp < 0 ? line : line.slice(0, sp);
    const rel = sp < 0 ? line : line.slice(sp + 1);
    if (isFile(paths.join(ctx.root, rel))) present.push([mhash, rel]);
    else missing.push(rel);
  }
  let hashes: string[];
  let said = "";
  try {
    hashes = await hashList(ctx, ctx.root, present.map(([, rel]) => rel), (t) => (said = t));
  } catch {
    throw new ReportRefused("status: could not hash the installed files", said);
  }
  const modified: string[] = [];
  present.forEach(([mhash, rel], i) => {
    if ((hashes[i] ?? "") !== mhash) modified.push(rel);
  });
  out.push(
    pending !== undefined
      ? `drift: ${modified.length} modified, ${missing.length} missing, ${pending} pending`
      : `drift: ${modified.length} modified, ${missing.length} missing`,
  );
  if (modified.length > 0) out.push("modified:", ...modified.map((r) => `  ${r}`));
  if (missing.length > 0) out.push("missing:", ...missing.map((r) => `  ${r}`));
}

/** `ot_targets` and `ot_waiting`: the writes Jig committed in its own tree that have not landed. */
async function writesWaiting(ctx: JigCtx): Promise<number> {
  const dir = paths.dirname(ownTreeRecordFile(ctx.root, "knowledge"));
  let n = 0;
  for (const name of (readDir(dir) ?? []).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    if (!isFile(paths.join(dir, name))) continue;
    let target: string;
    if (name === "knowledge") target = "knowledge";
    else if (name.startsWith("spec-") && validTaskId(name.slice(5))) target = `spec:${name.slice(5)}`;
    else continue;
    if ((await writeWaiting(ctx, target as Parameters<typeof writeWaiting>[1])) !== undefined) n++;
  }
  return n;
}

/** The task lines and what follows them under the task (`_status_report`'s loop). */
function taskLines(ctx: JigCtx, f: Facts, out: string[], waiting: Waiting[]): { found: boolean; parked: string } {
  const queue = readQueueLines(ctx);
  let found = false;
  let parkedLine = "";
  for (const t of f.live.tasks) {
    // A task parked at the staging branch is not listed with the work going on: it is named on the `parked:` line.
    const parked = f.staging.parked.get(t.id);
    if (parked !== undefined) {
      parkedLine += `${parkedLine !== "" ? ", " : ""}${t.id} (${parkedWords(parked)})`;
      continue;
    }
    found = true;
    let line = `task ${t.id} class=${t.cls} status=${t.status}`;
    if (t.issue !== "") line += ` issue=${t.issue}`;
    let q = "";
    const place = queuePlace(queue, t.id);
    if (place !== undefined) {
      line += ` queue=${place.rank}/${place.count}`;
      if (place.priority !== "-") line += ` priority=${place.priority}`;
      for (const d of place.deps) if (d.on !== "") q += `  waits for ${d.on}: ${d.reason}\n`;
    }
    const pause = pauseRequest(queue, t.id);
    if (pause !== undefined) {
      let ago = utcAgo(ctx.clock, pause.at);
      if (ago === "") ago = `at ${pause.at}`;
      else if (ago !== "just now") ago = `${ago} ago`;
      q += `  pause requested ${ago}${pause.reason !== "" ? `: ${pause.reason}` : ""}\n`;
    }
    if (t.depth === "lean" || t.depth === "hotfix") line += ` depth=${t.depth}`;
    if (t.lowered !== "") line += ` lowered=${t.lowered}`;
    const w = waivers(ctx, t.id);
    if (w !== "") {
      let n = 0;
      for (const wl of w.split("\n")) {
        const parts = wl.split("\t");
        const gate = parts[0] ?? "";
        if (gate === "") continue;
        n++;
        q += `  hook waived: hooks.${gate} ${parts[1] ?? ""}: ${parts.slice(3).join("\t")}\n`;
      }
      if (n !== 0) line += ` waived=${n}`;
    }
    if (t.ooo !== "") {
      line += ` out_of_order=${t.ooo}`;
      q += `  started ahead of ${t.ooo}${t.oooReason !== "" ? `: ${t.oooReason}` : ""}\n`;
    }
    if (t.wt !== "") line += ` worktree=${t.wt} uncommitted=${t.uncommitted}`;
    if (t.setup !== "" && t.setup !== "ok") line += ` setup=${t.setup}`;
    if (t.base !== "" && t.base !== f.live.defaultBase) line += ` base=${t.base}`;
    const st = f.staging.states.get(t.id);
    if (st !== undefined) line += ` staging=${st}`;
    if (t.paused === "true") line += t.reason !== "" ? ` paused (${t.reason})` : " paused";
    const blocking = blockingFindings(ctx, t.id);
    if (blocking.length > 0) line += ` blocking=${blocking.length}`;
    if (t.receipt.startsWith("receipt: stale")) line += " review=stale";
    if (t.autopilot !== "") {
      const note = autopilotNote(ctx, t.id);
      if (note !== "") line += ` ${note}`;
    }
    // A run waiting for a person and not yet answered goes to the `waiting for you:` block, its question verbatim.
    if (t.autopilot === "stopped" && t.facts !== undefined && (t.facts.answered === "" || t.facts.answered === "-")) {
      const reason = t.facts.stop !== "" && t.facts.stop !== "-" ? t.facts.stop : "no reason recorded";
      let mark = atLimit(ctx, t.id) ? "repairs used up: its draft, or a handover" : "";
      if (t.facts.phase !== "" && t.facts.phase !== "-") mark = `phase ${t.facts.phase}${mark !== "" ? `; ${mark}` : ""}`;
      if (modeOf(ctx, t.id) === "unattended" && !atLimit(ctx, t.id)) mark = `unattended${mark !== "" ? `; ${mark}` : ""}`;
      waiting.push({ at: t.facts.stopAt !== "" ? t.facts.stopAt : "-", id: t.id, rest: `${mark !== "" ? ` (${mark})` : ""}: ${reason}` });
    }
    out.push(line);
    if (q !== "") out.push(...q.replace(/\n$/, "").split("\n"));
  }
  return { found, parked: parkedLine };
}

/** One row of the `waiting for you:` block: the stop's time, the task, its marker and reason. */
interface Waiting {
  readonly at: string;
  readonly id: string;
  readonly rest: string;
}

/** `_status_waiting_block`: the header and a line per run stopped for a person, oldest stop first. */
function waitingBlock(rows: readonly Waiting[], out: string[]): void {
  if (rows.length === 0) return;
  const word = rows.length === 1 ? "run" : "runs";
  const by = rows.some((r) => r.rest.includes("(unattended")) ? "; add --by human for a run marked unattended" : "";
  out.push(`waiting for you: ${rows.length} autopilot ${word} (answer: jig task autopilot <id> answer --answer <text>${by})`);
  // `LC_ALL=C sort -t TAB -k1,1 -k2,2`: by the time, then the id, then the whole line as the last resort.
  const key = (r: Waiting): string => `${r.at}\t${r.id}\t${r.rest}`;
  const sorted = [...rows].sort((a, b) => Buffer.compare(Buffer.from(a.at), Buffer.from(b.at)) || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)) || Buffer.compare(Buffer.from(key(a)), Buffer.from(key(b))));
  for (const r of sorted) out.push(`  ${r.id}${r.rest}`);
}

/** `_status_gate_hooks`: a line for each hook path a gate would refuse (`jig_gate_hook_problems`), judged here. */
function gateHookLines(ctx: JigCtx, out: string[]): void {
  for (const gate of ["ready", "consolidate", "ship"]) {
    for (const path of cfgList(ctx, ctx.keys, `hooks.${gate}`)) {
      if (path === "") continue;
      let problem = "";
      if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) problem = "is absolute";
      else if (path === ".." || path.startsWith("../") || path.endsWith("/..") || path.includes("/../")) problem = "leaves the project";
      else if (!isFile(paths.join(ctx.root, path))) problem = "does not exist";
      if (problem !== "") out.push(`gate hook: hooks.${gate} names ${path}, which ${problem}; every ${gate} gate refuses until it is fixed`);
    }
  }
}

/** `_status_housekeeping_age`. */
export function housekeepingAge(ctx: JigCtx): string {
  const file = paths.join(ctx.root, ".ai", "runtime", "last-housekeeping");
  return isFile(file) ? `${fileAgeDays(file)} days ago` : "never";
}

/** `_status_unreached_profiles`. */
function unreachedProfiles(ctx: JigCtx, out: string[]): void {
  const dir = paths.join(ctx.root, ".ai", "profiles");
  if (!isDir(dir)) return;
  const p = new Profiles(ctx, () => undefined);
  const stack = p.stack([]);
  if ("error" in stack) return;
  const reached = new Set(stack.names);
  const names = (readDir(dir) ?? [])
    .filter((n) => isDir(paths.join(dir, n)) && validName(n) && !reached.has(n))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (names.length === 0) return;
  out.push(`profiles unreached: ${names.join(", ")} (not in profiles: in .ai/config.yaml, so never run)`);
}

/** The adapters `jig status` reports on, with the adapters directory of the recorded source. */
function adapters(ctx: JigCtx, src: string): string[] {
  if (src === "" || !isDir(paths.join(src, "adapters"))) return [];
  const words = cfgList(ctx, ctx.keys, "adapters");
  const list = words.length > 0 ? words : ["claude", "codex"];
  return list.filter((a) => /^[A-Za-z0-9_-]+$/.test(a) && adapterPresent(paths.join(src, "adapters"), a));
}

/** `manifest_source`: the recorded source, `.` read as the project and `global` as the global framework; "" for none. */
export function manifestSource(ctx: JigCtx): string {
  const src = manifestHeader(ctx, "jig.source") ?? "";
  if (src === ".") return ctx.root;
  if (src === "global") return globalSource(ctx.env) ?? "";
  // A manifest bash wrote under Git Bash names the source in its own spelling (`/c/...`, `/tmp/...`).
  return paths.fromOs(fromGitBash(src));
}

/** `_status_session_hook`, `_status_notify_hook` and `_status_instructions`. */
async function adapterLines(ctx: JigCtx, out: string[]): Promise<void> {
  const src = manifestSource(ctx);
  const names = adapters(ctx, src);
  // An adapter the source has but this port does not know has no line: bash skips an adapter without the function it asks
  // for, and the port never runs a source's adapter.sh (`jig init` and `jig upgrade` refuse such an adapter by name).
  const known = names.flatMap((a) => {
    const ad = adapterNamed(a);
    return ad === undefined ? [] : [[a, ad] as const];
  });
  // Installed hooks whose `.ai/scripts/jig` cannot start the port do nothing (hookStartsPort): asked once, for the project.
  let reaches: boolean | undefined;
  for (const [a, ad] of known) {
    const h = ad.sessionHookHint(ctx.root);
    if (h.code === 2) continue;
    if (h.text !== "") out.push(`session hook (${a}): not installed`);
    else if (!(reaches ??= await hookStartsPort(ctx))) out.push(`session hook (${a}): ${SESSION_HOOK_SILENT_STATUS}`);
    else out.push(`session hook (${a}): installed`);
  }
  // The after-edit check hook: connected or not, one line per runtime that has such a hook.
  for (const [a, ad] of known) {
    const h = ad.checkHookHint(ctx.root);
    if (h.code === 2) continue;
    out.push(`check-on-edit hook (${a}): ${h.text.replace(/\n+$/, "") !== "" ? "not installed" : "installed"}`);
  }
  // Only while `notify.interactive` is true; exit 2 (a runtime with no such hook) prints nothing.
  if (cfg(ctx, ctx.keys, "notify.interactive", "false") === "true") {
    // A connected hook whose `.ai/scripts/jig` cannot start the port sends nothing (hookStartsPort).
    for (const [a, ad] of known) {
      const h = ad.notifyHookHint(ctx.root);
      if (h.code === 2) continue;
      if (h.text.replace(/\n+$/, "") !== "") out.push(`notify hook (${a}): not connected (jig doctor shows the snippet)`);
      else if (!(reaches ??= await hookStartsPort(ctx))) out.push(`notify hook (${a}): ${NOTIFY_HOOK_SILENT_STATUS}`);
      else out.push(`notify hook (${a}): connected`);
    }
  }
  if (names.length === 0) return;
  const section = await sectionReportState(ctx, paths.join(ctx.root, "AGENTS.md"), manifestHeader(ctx, "instructions.section") ?? "", `${src}/templates/AGENTS.md`);
  for (const [a, ad] of known) {
    const hint = ad.instructionsHint(ctx.root);
    if (hint !== "") {
      const file = a === "claude" ? "CLAUDE.md" : "AGENTS.md";
      out.push(`instructions (${a}): no Jig section in ${file} (run the jig-init skill)`);
    } else if (section === "unmarked") {
      out.push(`instructions (${a}): Jig section in AGENTS.md is not marked — upgrades cannot reach it (run the jig-init skill)`);
    } else if (section === "modified") {
      out.push(`instructions (${a}): Jig section in AGENTS.md was changed here; upgrades keep your text`);
    } else {
      out.push(`instructions (${a}): ok`);
    }
  }
}

/** `diff -rq -x .jig-global a/ b/` finds nothing: the same names and the same bytes, the marker left out at any depth. */
function sameTree(a: string, b: string): boolean {
  const names = (d: string): string[] =>
    (readDir(d) ?? []).filter((n) => n !== ".jig-global").sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
  const na = names(a);
  const nb = names(b);
  if (na.join("\0") !== nb.join("\0")) return false;
  for (const n of na) {
    const pa = paths.join(a, n);
    const pb = paths.join(b, n);
    if (isDir(pa) !== isDir(pb)) return false;
    if (isDir(pa)) {
      if (!sameTree(pa, pb)) return false;
    } else {
      const ba = readBytes(pa);
      const bb = readBytes(pb);
      if (ba === undefined || bb === undefined || !ba.equals(bb)) return false;
    }
  }
  return true;
}

/**
 * `_status_global_skill`: the personal jig-pr-review Jig placed for Claude Code, when it is not what this project has. Bash
 * asks only where its framework has scripts/lib/globalskill.sh; the port places the skill itself
 * (core/install/global-skill.ts), so it asks whatever library is beside it, and the line outlives scripts/lib.
 */
function globalSkill(ctx: JigCtx, out: string[]): void {
  const mine = paths.join(ctx.root, ".claude", "skills", "jig-pr-review");
  if (!isDir(mine)) return;
  const source = globalSource(ctx.env);
  const home = ctx.env["HOME"] ?? "";
  if (source === undefined || home === "") return;
  const path = paths.join(paths.fromOs(home), ".claude", "skills", "jig-pr-review");
  if (isSymlink(path)) {
    const t = readLink(path);
    if (t === undefined) return;
    const target = t.startsWith("/") ? t : paths.join(paths.dirname(path), t);
    const a = physicalDir(target);
    if (a === undefined || a !== physicalDir(paths.join(source, "skills", "jig-pr-review"))) return;
  } else if (!isDir(path) || !isFile(paths.join(path, ".jig-global"))) return;
  if (sameTree(path, mine)) return;
  const ver = declaredVersion(paths.join(source, "scripts")) ?? "unknown";
  out.push(`pr-review skill: personal ${ver} shadows this project's (${path})`);
}

/** `_status_report`, as lines. */
export async function reportLines(ctx: JigCtx, f: Facts): Promise<string[]> {
  const out: string[] = [`jig ${f.version}`];
  if (!f.initialised) {
    out.push("initialised: no", "hint: run `jig init` to bootstrap this project");
    return out;
  }
  out.push("initialised: yes");
  await configLocal(ctx, out);
  gateHookLines(ctx, out);
  out.push(agentGitLine(ctx));
  const ap = autopilotGitLine(ctx);
  if (ap !== "") out.push(ap);
  githubAccount(ctx, out);
  const failing = latestFailure(ctx.root);
  if (failing !== undefined) out.push(`notify: Telegram messages are failing: ${failing.why} (${failing.who}, ${failing.time})`);
  if (isFile(paths.join(ctx.root, ".ai", "manifest"))) {
    const version = manifestHeader(ctx, "jig.version") ?? "";
    const mode = manifestHeader(ctx, "jig.mode") ?? "";
    const src = manifestSource(ctx);
    out.push(`manifest: version=${version} mode=${mode} source=${src !== "" ? src : (manifestHeader(ctx, "jig.source") ?? "")}`);
    await frameworkVersions(ctx, version, out);
    for (const u of await upgradePrs(ctx)) {
      const url = u.url === "-" ? "" : u.url;
      if (u.state === "open") out.push(`upgrade pull request: ${u.branch} into ${u.base} open as of ${u.at}${url !== "" ? ` (${url})` : ""}; merge it, then run \`jig upgrade --land\``);
      else out.push(`upgrade pull request: ${u.branch} merged into ${u.base} as of ${u.at}, ${u.base} here is still at ${u.have}; run \`jig upgrade --land\``);
    }
  } else {
    out.push("manifest: missing");
  }
  const latest = latestReleaseAvailable(ctx);
  if (latest !== "") out.push(`hint: jig v${latest} is out; run \`jig self-update\`, then \`jig upgrade\``);
  if (cfg(ctx, ctx.keys, "worktree.setup", "") === "") {
    for (const dir of await shareCandidates(ctx, ctx.root)) {
      out.push(
        `hint: ${dir}/ holds separate repositories a task worktree cannot reach; for a task that edits them: \`jig task bootstrap <id> --share ${dir}\`; for every task: add \`worktree.share: [${dir}]\` to .ai/config.yaml`,
      );
    }
  }
  globalSkill(ctx, out);
  await drift(ctx, f.counts.pending, out);
  const p = f.counts.proposals;
  if (p === undefined) out.push("proposals: unknown (run jig status)");
  else if (p > 0) out.push(`proposals: ${p} awaiting decision (jig knowledge proposed)`);
  else out.push("proposals: none");
  if (f.counts.sources !== undefined && f.counts.sources > 0) out.push(`sources changed: ${f.counts.sources} (jig knowledge sources)`);
  out.push(...(await specLines(ctx)));
  const waiting = await writesWaiting(ctx);
  if (waiting !== 0) out.push(`writes: ${waiting} waiting (jig writes)`);
  // The project's git flow and where its tasks stand on the staging branch, then the staging drift report: nothing on
  // the default `direct` flow.
  if (f.staging.flowLine !== "") out.push(f.staging.flowLine);
  if (f.staging.drift !== undefined) out.push(...driftLines(f.staging.driftStaging, f.staging.drift));
  const stops: Waiting[] = [];
  const tl = taskLines(ctx, f, out, stops);
  if (!tl.found && tl.parked === "") out.push("no active tasks");
  if (tl.parked !== "") out.push(`parked: ${tl.parked}`);
  waitingBlock(stops, out);
  if (f.live.finished > 0) out.push(`(${f.live.finished} finished; jig task list --all)`);
  if (f.live.archived.length > 0) out.push(`archived: ${f.live.archived.length} (jig task list --status archived)`);
  if (f.next !== "") out.push(f.next);
  out.push(`current task: ${f.current}`);
  out.push(...(await checkoutLines(ctx)));
  out.push(`housekeeping: ${housekeepingAge(ctx)}`);
  // Tasks a housekeeping flag still stands for: flagged by the last run, and not disproved since by this disk.
  const nc = flaggedIds(ctx, "needs-consolidation").length;
  if (nc !== 0) out.push(`needs consolidation: ${nc} task(s) (see .ai/runtime/housekeeping.log)`);
  const kept = flaggedIds(ctx, "worktree-kept").length;
  if (kept !== 0) out.push(`worktrees kept: ${kept} task(s) (see .ai/runtime/housekeeping.log)`, ...keptLines(ctx));
  const wrong = flaggedIds(ctx, "wrong-base").length;
  if (wrong !== 0) out.push(`wrong base: ${wrong} task(s) (see .ai/runtime/housekeeping.log)`);
  unreachedProfiles(ctx, out);
  await adapterLines(ctx, out);
  return out;
}
