// `jig doctor` (cmd_doctor in scripts/lib/doctor.sh): "does my environment work", for the person running jig. One line
// per check — `ok`, `warn` or `fail`, then "<check>: <what was seen>", and for warn and fail a line naming the fix. A
// pipe gets them as each check runs; a terminal gets what needs the person first and the passing checks in one line.
//
// A reporting command: every answer is the one the command that owns it gives (status's framework versions, upgrade's
// pending lines, the adapters' hints, the profile stack, the host runtime report), never recomputed here, and it writes
// nothing. It runs outside a repository (the global checks only) and in an uninitialised one (plus one line).

import type { Ctx, JigCtx } from "../context.ts";
import type { Env } from "../clock.ts";
import { JigError } from "../errors.ts";
import { commandOnPath, git, text } from "../exec.ts";
import { RELEASE_CHECK_TIMEOUT, checkNewestRelease } from "../release.ts";
import { adapterNamed } from "../install/adapters.ts";
import { hiddenHooks, hookRecords, hooksStep, hooksStepAt, planHooks } from "../install/hooks.ts";
import type { HookOutcome, HooksStep } from "../install/hooks.ts";
import { fallbackVersion } from "../install/init.ts";
import { sectionReportState } from "../install/section.ts";
import { upgradePending, upgradeSource, versionLt } from "../install/upgrade.ts";
import { Out } from "../output.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { KEY_ROWS, LOCAL_ONLY_KEYS, isKnownKey, isLocalOnlyKey } from "../config/registry.ts";
import { hasKey, mentionsKey } from "../config/text.ts";
import { agentGitLevel } from "../config/validate.ts";
import { globalSource, manifestHeader } from "../storage/adapters.ts";
import { cfg, localConfigFile, projectConfigFile, readConfigFile } from "../storage/config.ts";
import { isDir, isFile, linkKind, readDir, readText } from "../storage/doctor.ts";
import { declaredVersion } from "../storage/framework.ts";
import { cloneRoot } from "../storage/revision.ts";
import { frameworkVersions, manifestSource } from "../status/report.ts";
import { hostRuntimeReport } from "../verify/hostruntime.ts";
import { NOTIFY_HOOK_SILENT } from "../notify/session.ts";
import { HOOK_SILENT_FIX, SESSION_HOOK_SILENT, hookStartsPort } from "../hooks.ts";
import { Profiles, validName } from "../verify/profiles.ts";
import { resolveRunEnv } from "../verify/runenv.ts";
import { releaseVersion } from "../version.ts";
import { declareFix, notOnBaseDetail, specsOnlyOnEpics } from "../spec/onepic.ts";
import { baseBranch } from "../spec/project.ts";

const INSTALL_FIX = "curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash";

type Level = "ok" | "warn" | "fail";

/** What the machine answers that a test may stand in for: the link probe (the only one that makes anything). */
export interface DoctorProbes {
  linkKind(tmpdir: string): "symlink" | "junction" | "none";
}

const REAL_PROBES: DoctorProbes = { linkKind: (t) => linkKind(t) };

/** The report as it is drawn: each check's line printed at once in a pipe, kept for the end at a terminal. */
class Report {
  ok = 0;
  warnings = 0;
  fails = 0;
  private readonly okNames: string[] = [];
  private readonly problems: Array<[Level, string, string, string]> = [];

  private readonly out: Out;
  private readonly write: (t: string) => void;

  constructor(out: Out, write: (t: string) => void) {
    this.out = out;
    this.write = write;
  }

  /** `_doctor_record`. */
  private record(level: Level, check: string, what: string, fix: string): void {
    if (!this.out.terminal) {
      this.write(this.out.status(level, `${check}: ${what}`));
      if (fix !== "") this.write(this.out.detail("fix", fix));
      return;
    }
    if (level === "ok") this.okNames.push(check);
    else this.problems.push([level, check, what, fix]);
  }

  pass(check: string, what: string): void {
    this.record("ok", check, what, "");
    this.ok++;
  }

  warn(check: string, what: string, fix = ""): void {
    this.record("warn", check, what, fix);
    this.warnings++;
  }

  fail(check: string, what: string, fix = ""): void {
    this.record("fail", check, what, fix);
    this.fails++;
  }

  /** `_doctor_report`: at a terminal, failures, then warnings, each with its fix, then the passing checks as one group. */
  end(): void {
    if (!this.out.terminal) return;
    let shown = false;
    for (const level of ["fail", "warn"] as const) {
      for (const [l, check, what, fix] of this.problems) {
        if (l !== level) continue;
        this.write(this.out.status(level, `${check}: ${what}`));
        if (fix !== "") this.write(this.out.detail("fix", fix));
        shown = true;
      }
    }
    if (this.okNames.length === 0) return;
    if (shown) this.write(this.out.gap());
    this.write(this.out.group("ok", `${this.okNames.length} passed`, this.okNames));
  }
}

async function gitText(ctx: Pick<Ctx, "exec">, args: readonly string[], cwd: string): Promise<string | undefined> {
  try {
    const r = await ctx.exec("git", args, { cwd });
    return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : undefined;
  } catch {
    return undefined;
  }
}

/** `_doctor_check_git`. */
async function checkGit(base: Ctx, r: Report): Promise<void> {
  const v = await gitText(base, ["--version"], base.root);
  if (v !== undefined) r.pass("git", v);
  else r.fail("git", "not found on PATH", "install git: https://git-scm.com/downloads");
}

/** `_doctor_check_git_identity`: the effective configuration, as `git commit` itself looks it up. */
async function checkIdentity(base: Ctx, r: Report): Promise<void> {
  const name = (await gitText(base, ["config", "--get", "user.name"], base.root)) ?? "";
  const email = (await gitText(base, ["config", "--get", "user.email"], base.root)) ?? "";
  const missing: string[] = [];
  const fixes: string[] = [];
  if (name === "") {
    missing.push("user.name");
    fixes.push('git config --global user.name "Your Name"');
  }
  if (email === "") {
    missing.push("user.email");
    fixes.push("git config --global user.email you@example.com");
  }
  if (missing.length > 0) r.warn("git identity", `not set: ${missing.join(", ")}`, fixes.join("; "));
  else r.pass("git identity", `${name} <${email}>`);
}

/** `_doctor_check_global_jig`: a missing global copy is a warning, since a project's installed copy works without one. */
function checkGlobalJig(exe: string, root: string, r: Report): void {
  if (exe === "") {
    r.warn("global jig", "not found on PATH", INSTALL_FIX);
    return;
  }
  const version = declaredVersion(paths.join(root, "scripts"));
  if (version !== undefined) r.pass("global jig", `${exe} (${version})`);
  else r.warn("global jig", `${exe} (version unreadable)`, INSTALL_FIX);
}

/** `_doctor_check_link_kind`: a task worktree needs a link to a directory (ADR-0029). */
function checkLinkKind(env: Env, probes: DoctorProbes, r: Report): void {
  const tmp = paths.fromOs(bashTempDir(env));
  const kind = probes.linkKind(tmp.length > 1 ? tmp.replace(/\/+$/, "") : tmp);
  if (kind === "symlink") r.pass("directory links", "symlink");
  else if (kind === "junction") r.pass("directory links", "junction (symlinks unavailable)");
  else r.warn("directory links", "task worktrees are unavailable", "enable Windows Developer Mode, or use a local NTFS or POSIX filesystem");
}

/** `_doctor_check_jigcmd_global`: the Windows launcher beside the global jig, asked only where cmd.exe can run. */
function checkJigCmdGlobal(env: Env, exe: string, r: Report): void {
  if (!commandOnPath("cmd", env) || exe === "") return;
  const dir = paths.dirname(exe);
  if (isFile(paths.join(dir, "jig.cmd"))) r.pass("jig.cmd (global)", paths.join(dir, "jig.cmd"));
  else r.warn("jig.cmd (global)", `missing next to ${exe}`, "update the global framework (jig self-update)");
}

/** `_doctor_check_newest_release`: nothing to ask without a global jig whose version reads. */
async function checkLatestRelease(base: Ctx, exe: string, root: string, r: Report): Promise<void> {
  if (exe === "") return;
  const current = declaredVersion(paths.join(root, "scripts"));
  if (current === undefined) return;
  const a = await checkNewestRelease(base, root);
  if (a.code === 1) return r.warn("latest release", `could not check: no origin remote at ${root}`);
  if (a.code === 3) return r.warn("latest release", `could not check: origin did not answer within ${RELEASE_CHECK_TIMEOUT}s`);
  if (a.code === 4) return r.warn("latest release", "could not check: origin has no release tag");
  if (a.code !== 0) return r.warn("latest release", "could not check: git ls-remote origin failed", `check network access and the origin remote at ${root}`);
  const bestV = releaseVersion(a.tag) ?? "";
  if (versionLt(current, bestV)) r.warn("latest release", `${a.tag} available (this checkout: v${current})`, "jig self-update, then jig upgrade");
  else r.pass("latest release", `up to date (v${current})`);
}

/** The version check's outcome, which the upgrade check reads (`version_state`, `version_project`). */
interface VersionSeen {
  state: "" | "mismatch" | "unavailable" | "current";
  project: string;
}

/** `_doctor_check_framework_version`: status's comparison, reformatted into doctor's line. */
async function checkFrameworkVersion(ctx: JigCtx, seen: VersionSeen, r: Report): Promise<void> {
  if (!isFile(paths.join(ctx.root, ".ai", "manifest"))) {
    r.warn("framework version", "manifest missing", "jig init");
    return;
  }
  const project = manifestHeader(ctx, "jig.version") ?? "";
  seen.project = project;
  const lines: string[] = [];
  await frameworkVersions(ctx, project, lines);
  const first = (lines[0] ?? "").replace(/^framework versions: /, "");
  const hint = lines
    .filter((l) => l.startsWith("hint: "))
    .map((l) => l.slice(6))
    .join("\n");
  if (first.includes("mismatch")) {
    seen.state = "mismatch";
    r.warn("framework version", first, hint);
  } else if (first.includes("unavailable")) {
    seen.state = "unavailable";
    r.pass("framework version", first);
  } else {
    seen.state = "current";
    r.pass("framework version", first);
  }
}

/** `_doctor_check_upgrade`: upgrade's own dry run measures this install against its source. */
async function checkUpgrade(ctx: JigCtx, seen: VersionSeen, r: Report): Promise<void> {
  const pending = await upgradePending(ctx);
  if (pending.code === 4) {
    r.warn("upgrade check", "not measured: the framework source is not a release", "run `jig upgrade --dry-run` to see where it stands");
    return;
  }
  if (pending.code === 5) {
    r.warn("upgrade check", "not measured: the framework source carries no scripts/jig.mjs", "run `jig upgrade --dry-run` to see the ways out");
    return;
  }
  if (pending.code !== 0) {
    r.fail("upgrade check", "cannot determine pending state", "run `jig upgrade --dry-run` to see the error");
    return;
  }
  const n = pending.lines.filter((l) => l !== "").length;
  if (n === 0) {
    r.pass("upgrade check", "up to date");
    return;
  }
  // Named as the dry run found it, not as the manifest records it: the record may be another machine's path.
  const src = upgradeSource(ctx) ?? "";
  if (seen.state === "current" && src !== "") {
    r.warn("upgrade check", `${n} pending item(s) although the version is the same (${seen.project}): pending measures this install against its source, ${src}`, "jig upgrade");
  } else {
    r.warn("upgrade check", `${n} pending item(s)`, "jig upgrade");
  }
}

/** `_doctor_check_executable_bits`: read from the index, since the question is whether the tracked file lost its bit. */
async function checkExecutableBits(ctx: JigCtx, r: Report): Promise<void> {
  const res = await git(ctx, ctx.root, ["ls-files", "-s", "--", ".ai/scripts/jig", ".ai/scripts/jig-session-hook", ".ai/profiles/*/verify.sh"]);
  const out = res.code === 0 ? text(res.stdout) : "";
  let tracked = false;
  const bad: string[] = [];
  for (const line of out.split("\n")) {
    if (line === "") continue;
    tracked = true;
    const mode = line.slice(0, line.indexOf(" "));
    const path = line.slice(line.indexOf("\t") + 1);
    if (mode !== "100755" && path !== "") bad.push(path);
  }
  if (bad.length > 0) r.warn("executable bits", `missing +x: ${bad.join(" ")}`, `git add --chmod=+x ${bad.join(" ")}`);
  else if (tracked) r.pass("executable bits", "tracked entry points executable");
  else r.pass("executable bits", "not committed yet");
}

/** `_doctor_check_jigcmd_project`. */
function checkJigCmdProject(ctx: JigCtx, r: Report): void {
  if (!commandOnPath("cmd", ctx.env)) return;
  if (isFile(paths.join(ctx.root, ".ai", "scripts", "jig.cmd"))) r.pass("jig.cmd (project)", ".ai/scripts/jig.cmd");
  else r.warn("jig.cmd (project)", "missing", "jig upgrade");
}

/** `_doctor_bracket_list`: a manifest header shaped `[a, b]`, as words. */
export function bracketList(value: string): string[] {
  return value
    .replace(/[[\]]/g, "")
    .replace(/,/g, " ")
    .split(" ")
    .filter((w) => w !== "");
}

/**
 * The adapters the manifest says this project has installed, each with its adapter, from the recorded source's
 * adapters directory: none when that source or directory is not here. An adapter name that is not a name is refused; an
 * adapter the source has but this port does not know is skipped without a word, as bash skips an adapter without the
 * function a check asks for (the port runs no source's adapter.sh).
 */
function installedAdapters(ctx: JigCtx): Array<[string, NonNullable<ReturnType<typeof adapterNamed>>]> {
  const source = manifestSource(ctx);
  if (source === "" || !isDir(paths.join(source, "adapters"))) return [];
  const out: Array<[string, NonNullable<ReturnType<typeof adapterNamed>>]> = [];
  for (const a of bracketList(manifestHeader(ctx, "adapters") ?? "")) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(a)) throw new JigError("failed", `invalid adapter name: ${a}`);
    if (!isFile(paths.join(source, "adapters", a, "adapter.sh"))) continue;
    const ad = adapterNamed(a);
    if (ad !== undefined) out.push([a, ad]);
  }
  return out;
}

/**
 * `_doctor_check_session_hooks`. Installed hooks whose `.ai/scripts/jig` cannot start the port do nothing
 * (hookStartsPort): a warning.
 */
async function checkSessionHooks(ctx: JigCtx, r: Report, reaches: () => Promise<boolean>): Promise<void> {
  for (const [a, ad] of installedAdapters(ctx)) {
    const h = ad.sessionHookHint(ctx.root);
    if (h.code === 2) r.pass(`session hook (${a})`, "not applicable to this runtime");
    else if (h.text.replace(/\n+$/, "") !== "") r.warn(`session hook (${a})`, "not installed", "jig init --session-hook");
    else if (!(await reaches())) r.warn(`session hook (${a})`, SESSION_HOOK_SILENT, HOOK_SILENT_FIX);
    else r.pass(`session hook (${a})`, "installed");
  }
}

/**
 * The after-edit check hook of each runtime that has one: where it is not connected the check warns, its fix saying what happens
 * next: `jig upgrade` connects it, or the person pastes the lines (the hook was removed, or the runtime's file is not plain JSON).
 * The hook is an offer, never a failure. The snippet itself is `jig init`'s to print: doctor keeps to its line shapes.
 */
export async function checkCheckHooks(ctx: JigCtx, r: Pick<Report, "pass" | "warn">): Promise<void> {
  const records = hookRecords(ctx);
  const installed = installedAdapters(ctx);
  const hidden = await hiddenHooks(ctx, installed.map(([a]) => a), { sessionHook: false, records, connect: false });
  for (const [a, ad] of installed) {
    const h = ad.checkHookHint(ctx.root);
    if (h.code === 2) continue;
    // What an upgrade would do decides the fix: connect it, or leave it to the person. Built before "installed" is said: a hidden
    // file may hold an older group, which the substring test cannot tell.
    const o = planHooks(ctx.root, [a], { sessionHook: false, records, hidden }).find((x) => x.entry.hook === "check-on-edit");
    const hiddenFix = o?.hidden === true ? hiddenHookFix(o, hooksStepAt(ctx.root, manifestHeader(ctx, "jig.mode") === "link", fallbackVersion(ctx))) : undefined;
    if (o?.update === true && o.action === "keep-ignored") r.warn(`check-on-edit hook (${a})`, "connected by an older Jig", hiddenFix ?? "");
    else if (h.text.replace(/\n+$/, "") === "") r.pass(`check-on-edit hook (${a})`, "installed");
    else r.warn(`check-on-edit hook (${a})`, "not installed", hiddenFix ?? checkHookFix(o?.action, o?.reason));
  }
}

/** The fix of a check hook in a file git hides: no upgrade brings it. Which jig runs the command is `stepFor`'s. */
function hiddenHookFix(o: HookOutcome, way: HooksStep): string {
  const command = hooksStep(way, "");
  if (o.action === "keep-malformed") return `Jig cannot edit ${o.entry.file} (${o.reason}); run ${command}, which prints the lines to add`;
  if (o.update === true) return `run ${command}, which brings it up to date`;
  return `git ignores ${o.entry.file}, so no commit or upgrade brings the hook here; unless it was removed on purpose, run ${command}, which connects it in this copy of the project`;
}

/** The fix of a check hook that is not connected, by what `jig upgrade` would do about it; `reason` is why a file is not edited. */
export function checkHookFix(action: string | undefined, reason = ""): string {
  if (action === "keep-removed") return CHECK_HOOK_REMOVED_FIX;
  if (action === "keep-malformed") return `jig upgrade cannot edit the runtime's file (${reason === "" ? "it is not plain JSON" : reason}); ${CHECK_HOOK_LINES}`;
  return CHECK_HOOK_FIX;
}

/** Where the lines of a check hook that is not connected are found. */
const CHECK_HOOK_LINES = "add the lines jig init prints (or https://jig.fapost.in/configuration#a-check-after-each-edit) to the runtime's settings";

/** The fix of a hook `jig upgrade` connects. */
export const CHECK_HOOK_FIX = `run jig upgrade, which connects it (or ${CHECK_HOOK_LINES})`;

/** The fix of a hook Jig connected and the person removed: `jig upgrade` never adds it back. */
export const CHECK_HOOK_REMOVED_FIX = `you removed it, so jig upgrade does not add it back; to turn it on again, ${CHECK_HOOK_LINES}`;

/**
 * `_doctor_check_notify_hooks`: only while notify.interactive is true; the snippet is printed where it is found. A
 * connected hook whose `.ai/scripts/jig` cannot start the port sends nothing (hookStartsPort): a warning.
 */
async function checkNotifyHooks(ctx: JigCtx, r: Report, write: (t: string) => void, reaches: () => Promise<boolean>): Promise<void> {
  if (cfg(ctx, ctx.keys, "notify.interactive", "false") !== "true") return;
  for (const [a, ad] of installedAdapters(ctx)) {
    const h = ad.notifyHookHint(ctx.root);
    if (h.code === 2) {
      r.pass(`notify hook (${a})`, "not applicable to this runtime");
      continue;
    }
    const hint = h.text.replace(/\n+$/, "");
    if (hint !== "") {
      write(`${hint}\n`);
      r.warn(`notify hook (${a})`, "not connected", "add the snippet above to your own settings");
    } else if (!(await reaches())) {
      r.warn(`notify hook (${a})`, NOTIFY_HOOK_SILENT, HOOK_SILENT_FIX);
    } else r.pass(`notify hook (${a})`, "connected");
  }
}

/** `_doctor_check_instructions`: the adapter answers, and the same section state `jig status` prints. */
async function checkInstructions(ctx: JigCtx, r: Report): Promise<void> {
  const adapters = installedAdapters(ctx);
  if (adapters.length === 0) return;
  const section = await sectionReportState(ctx, paths.join(ctx.root, "AGENTS.md"), manifestHeader(ctx, "instructions.section") ?? "", `${manifestSource(ctx)}/templates/AGENTS.md`);
  for (const [a, ad] of adapters) {
    if (ad.instructionsHint(ctx.root) !== "") {
      r.warn(`instructions (${a})`, `no Jig section in ${ad.instructionsFile}`, "run the jig-init skill, which merges the section with your consent");
    } else if (section === "unmarked") {
      r.warn(`instructions (${a})`, "Jig section in AGENTS.md is not marked, so upgrades cannot reach it", "run the jig-init skill, which adds the markers with your consent");
    } else if (section === "modified") {
      r.pass(`instructions (${a})`, "Jig section changed here; upgrades keep your text");
    } else {
      r.pass(`instructions (${a})`, "Jig section present and kept current");
    }
  }
}

/** `_doctor_check_config_local`: only when a local file exists, whether git keeps it out of commits. */
async function checkConfigLocal(ctx: JigCtx, r: Report): Promise<void> {
  if (!isFile(localConfigFile(ctx))) return;
  const res = await git(ctx, cloneRoot(ctx.root), ["check-ignore", "-q", ".ai/config.local.yaml"]);
  if (res.code === 0) r.pass("config.local", "ignored by git");
  else r.warn("config.local", "not ignored by git, can be committed", "jig init");
}

/** `_doctor_check_profiles`: a profile installed under .ai/profiles that profiles: does not reach never runs. */
function checkProfiles(ctx: JigCtx, r: Report): void {
  const dir = paths.join(ctx.root, ".ai", "profiles");
  if (!isDir(dir)) return;
  const stack = new Profiles(ctx, () => undefined).stack([]);
  if ("error" in stack) {
    r.warn("profiles", `the profile stack does not resolve: ${stack.error}`, "fix extends: or profiles: (jig verify refuses until then)");
    return;
  }
  const reached = new Set(stack.names);
  const names = (readDir(dir) ?? [])
    .filter((n) => !n.startsWith(".") && isDir(paths.join(dir, n)) && validName(n) && !reached.has(n))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (names.length === 0) {
    r.pass("profiles", "every profile under .ai/profiles is active");
    return;
  }
  r.warn("profiles", `${names.join(", ")} under .ai/profiles not reached by profiles: or extends, never run`, "add it to profiles: in .ai/config.yaml, or remove .ai/profiles/<name>");
}

/** `_doctor_check_config_keys`: keys the project file does not mention (on their defaults), and keys jig does not read. */
function checkConfigKeys(ctx: JigCtx, r: Report): void {
  const file = projectConfigFile(ctx);
  const body = readText(file);
  if (body === undefined || !isFile(file)) return;
  const unmentioned = KEY_ROWS.map((row) => row.key).filter((k) => !isLocalOnlyKey(k) && !mentionsKey(body, k));
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const line of body.split("\n")) {
    const m = /^([A-Za-z0-9_.-]*):/.exec(line);
    if (m === null) continue;
    const key = m[1] as string;
    if (seen.has(key)) continue;
    seen.add(key);
    if (key !== "" && !isKnownKey(key)) unknown.push(key);
  }
  if (unmentioned.length > 0) {
    r.pass("config keys", `${unmentioned.length} not mentioned in .ai/config.yaml, each on its default: ${unmentioned.join(", ")} (jig config keys)`);
  }
  if (unknown.length > 0) {
    r.warn("config keys", `.ai/config.yaml sets keys jig does not read: ${unknown.join(", ")}`, "correct the spelling, or remove the lines (jig config keys lists every key)");
  }
}

/** `jig_git_flow_problems`: one line per fault in the project's choice of flow. */
export async function gitFlowProblems(ctx: JigCtx): Promise<string[]> {
  const c = (key: string, def: string): string => cfg(ctx, ctx.keys, key, def);
  const flow = c("git.flow", "direct");
  if (flow !== "direct" && flow !== "staging") return [`git.flow: '${flow}' is not a flow: direct or staging`];
  if (flow !== "staging") return [];
  const out: string[] = [];
  const branch = c("git.staging_branch", "");
  if (branch === "") out.push("git.staging_branch: the staging flow needs the name of the staging branch");
  else if ((await git(ctx, ctx.root, ["check-ref-format", "--branch", branch])).code !== 0) out.push(`git.staging_branch: git rejects the name '${branch}'`);
  else if (branch.startsWith("refs/") || branch.startsWith("origin/")) {
    out.push(`git.staging_branch: '${branch}' is a ref; write the branch's own name, as in git.base_branch`);
  } else if (branch === c("git.base_branch", "main")) {
    out.push(`git.staging_branch: '${branch}' is the base branch; the staging branch has to be another one`);
  }
  const land = c("git.staging_land", "pr");
  if (land !== "pr" && land !== "external") out.push(`git.staging_land: '${land}' is not pr or external`);
  const review = c("git.staging_review", "ask");
  if (review !== "ask" && review !== "require" && review !== "none") out.push(`git.staging_review: '${review}' is not ask, require or none`);
  const promote = c("git.promote_merge", "human");
  if (promote !== "human" && promote !== "auto") out.push(`git.promote_merge: '${promote}' is not human or auto`);
  return out;
}

/** `_doctor_check_git_flow`. */
/**
 * An epic whose spec is only on its own branch (core/spec/onepic.ts): a warning each, since Jig cannot see the epic until its
 * spec is declared on the base. Silent when there is none, so that a project without one reads as before.
 */
export async function checkEpicSpecs(ctx: JigCtx, r: { warn(check: string, what: string, fix?: string): void }): Promise<void> {
  const base = baseBranch(ctx);
  for (const s of await specsOnlyOnEpics(ctx)) r.warn("epic spec", `${notOnBaseDetail(s)}, so Jig cannot see this epic`, declareFix(s, base));
}

async function checkGitFlow(ctx: JigCtx, r: Report): Promise<void> {
  const problems = await gitFlowProblems(ctx);
  if (problems.length > 0) {
    for (const p of problems) r.fail("git flow", p, "correct it in .ai/config.yaml");
    return;
  }
  const c = (key: string, def: string): string => cfg(ctx, ctx.keys, key, def);
  if (c("git.flow", "direct") === "staging") {
    r.pass(
      "git flow",
      `staging, through ${c("git.staging_branch", "")} (land: ${c("git.staging_land", "pr")}, review: ${c("git.staging_review", "ask")}, promote: ${c("git.promote_merge", "human")})`,
    );
    return;
  }
  const body = readText(projectConfigFile(ctx));
  const has = (key: string): boolean => body !== undefined && isFile(projectConfigFile(ctx)) && hasKey(body, key);
  for (const key of ["git.staging_branch", "git.staging_land", "git.staging_review", "git.promote_merge"]) {
    if (has(key)) r.warn("git flow", `${key} is set, and the direct flow does not read it`, "set git.flow: staging, or remove the line");
  }
  // `jig_staging_offer`: origin's branches named stage or staging as of the last fetch, until a flow is named.
  if (has("git.flow")) return;
  const names: string[] = [];
  for (const b of ["stage", "staging"]) {
    if ((await git(ctx, ctx.root, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${b}`])).code === 0) names.push(b);
  }
  if (names.length > 0) {
    r.warn(
      "git flow",
      `direct; origin has a branch named ${names.join(" ")}, which the staging flow could use`,
      "ask your agent to set up Jig (jig-setup), or name the flow with git.flow in .ai/config.yaml",
    );
  }
}

/** `jig_config_project_ignored`'s keys: the local-only keys set, all the same, in .ai/config.yaml. */
function projectIgnored(ctx: JigCtx): Set<string> {
  const file = projectConfigFile(ctx);
  return new Set(LOCAL_ONLY_KEYS.filter((k) => (readConfigFile(file, k) ?? "") !== ""));
}

/** `_doctor_check_agent_git`: both an ignored project value and an invalid local one are reported. */
function checkAgentGit(ctx: JigCtx, r: Report): void {
  const level = cfg(ctx, ctx.keys, "agent.git", "none");
  if (projectIgnored(ctx).has("agent.git")) {
    r.warn("agent.git", "set in .ai/config.yaml, ignored there", "move it to .ai/config.local.yaml");
    if (agentGitLevel(level)) return;
  }
  if (agentGitLevel(level)) r.pass("agent.git", level);
  else r.warn("agent.git", `invalid value: ${level} (expected none|commit|push|pr|merge)`, "set agent.git to none, commit, push, pr or merge in .ai/config.local.yaml");
}

/** `_doctor_check_agent_git_staging`: silent while it is unset or valid. */
function checkAgentGitStaging(ctx: JigCtx, r: Report): void {
  if (projectIgnored(ctx).has("agent.git_staging")) {
    r.warn("agent.git_staging", "set in .ai/config.yaml, ignored there", "move it to .ai/config.local.yaml");
  }
  const value = cfg(ctx, ctx.keys, "agent.git_staging", "");
  if (value !== "" && !agentGitLevel(value)) {
    r.warn(
      "agent.git_staging",
      `invalid value: ${value} (expected none|commit|push|pr|merge)`,
      "set agent.git_staging to none, commit, push, pr or merge in .ai/config.local.yaml",
    );
  }
}

/** `_doctor_check_host_runtime`: only where the checks run on this machine, and verify would run them. */
async function checkHostRuntime(ctx: JigCtx, r: Report): Promise<void> {
  const env = await resolveRunEnv(ctx);
  if (env.refusal !== "" || env.exec !== "") return;
  for (const [state, rt, what] of await hostRuntimeReport(ctx, env.path)) {
    if (state === "ok") r.pass(`host ${rt}`, what);
    else if (state === "mismatch") {
      r.warn(
        `host ${rt}`,
        what,
        `run the checks where the project runs (jig config set run.exec '<prefix>' --local, or ask the jig-setup skill), or switch this machine's ${rt} to the project's version`,
      );
    } else r.warn(`host ${rt}`, what, "compare the versions by hand");
  }
}

/** What scripts/jig chose for this run (its JavaScript part sets `globalThis.jigLauncher` before it imports the port). */
export interface LauncherChoice {
  readonly engine: "bundle" | "sources";
  /** The file it imported: scripts/jig.mjs, or next/ts/src/cli/main.ts. */
  readonly entry: string;
}

/** The launcher's choice for this process; undefined when the port was not started by scripts/jig (tests). */
export function launcherChoice(): LauncherChoice | undefined {
  const c = (globalThis as { jigLauncher?: unknown }).jigLauncher;
  if (typeof c !== "object" || c === null) return undefined;
  const { engine, entry } = c as { engine?: unknown; entry?: unknown };
  if ((engine !== "bundle" && engine !== "sources") || typeof entry !== "string") return undefined;
  return { engine, entry };
}

/**
 * `_doctor_check_engine`: which Jig runs, as the launcher chose it — the port, from the bundle or from the sources. The
 * bash Jig reports its own line, with the reason the launcher gave it. A run not started by the launcher reports none.
 */
function checkEngine(choice: LauncherChoice | undefined, r: Report): void {
  if (choice !== undefined) r.pass("engine", `port (${choice.engine}: ${choice.entry})`);
}

export interface DoctorOpts {
  /** Where the command was started: the global checks run here, git included. */
  readonly base: Ctx;
  /** The repository it was started in, physical; undefined outside one. */
  readonly root: string | undefined;
  readonly project: (root: string) => JigCtx;
  readonly stdoutTerminal: boolean;
  readonly out: (t: string) => void;
  readonly probes?: DoctorProbes | undefined;
  /** What the launcher chose; by default the one this process was started with (launcherChoice). */
  readonly launcher?: LauncherChoice | undefined;
}

/** `cmd_doctor`: the report through `out`; the exit status, 1 when a check failed. */
export async function doctor(o: DoctorOpts): Promise<number> {
  const out = new Out(o.base.env, o.stdoutTerminal);
  const r = new Report(out, o.out);
  const probes = o.probes ?? REAL_PROBES;
  const root = globalSource(o.base.env) ?? "";
  const exe = root === "" ? "" : paths.join(root, "scripts", "jig");

  checkEngine("launcher" in o ? o.launcher : launcherChoice(), r);
  await checkGit(o.base, r);
  await checkIdentity(o.base, r);
  checkGlobalJig(exe, root, r);
  checkLinkKind(o.base.env, probes, r);
  checkJigCmdGlobal(o.base.env, exe, r);
  await checkLatestRelease(o.base, exe, root, r);

  if (o.root !== undefined) {
    if (isFile(paths.join(o.root, ".ai", "config.yaml"))) {
      const ctx = o.project(o.root);
      const seen: VersionSeen = { state: "", project: "" };
      await checkFrameworkVersion(ctx, seen, r);
      await checkUpgrade(ctx, seen, r);
      await checkExecutableBits(ctx, r);
      checkJigCmdProject(ctx, r);
      // Whether the project's launcher starts the port is the project's answer, asked once for every hook.
      let reach: boolean | undefined;
      const reaches = async (): Promise<boolean> => (reach ??= await hookStartsPort(ctx));
      await checkSessionHooks(ctx, r, reaches);
      await checkNotifyHooks(ctx, r, o.out, reaches);
      await checkCheckHooks(ctx, r);
      await checkInstructions(ctx, r);
      await checkConfigLocal(ctx, r);
      checkProfiles(ctx, r);
      checkConfigKeys(ctx, r);
      await checkGitFlow(ctx, r);
      await checkEpicSpecs(ctx, r);
      checkAgentGit(ctx, r);
      checkAgentGitStaging(ctx, r);
      await checkHostRuntime(ctx, r);
    } else {
      r.warn("project", "not initialised", "jig init");
    }
  }

  r.end();
  o.out(out.summary(`doctor: ${r.ok} ok, ${r.warnings} warn, ${r.fails} fail`));
  return r.fails === 0 ? 0 : 1;
}
