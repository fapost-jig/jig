// `jig upgrade` (cmd_upgrade in scripts/lib/upgrade.sh): update the framework-owned files of an installed project from a
// framework source without touching a file somebody changed (domains/install decision table, ADR-0003), keep the marked
// section of AGENTS.md current, and, in copy mode, carry the change as a unit of work on a branch of its own
// (adr-20260930-an-upgrade-is-a-unit-of-work).
//
// Ported here: both modes, dry and real; the source a plain upgrade reads from; the checks a real run makes before it
// starts; the branch it cuts in the checkout; the self-check; the commit at `agent.git` none or commit; `--json`; and
// `upgradePending`, the question `jig status`, `jig verify` and `jig doctor` ask. Not ported yet, refused by name so
// that nothing half-runs: a run built in Jig's own tree (a project with an origin whose level pushes), the push, pull
// request and merge, `--land`, the forge's answer about an unmerged upgrade branch, and the hand-off to newer code
// (bash runs the source's own bash dispatcher, which a port that runs no bash cannot). The report is the plain form a
// pipe gets; the grouped form a terminal gets waits for an output layer.

import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import type { NetDeadline } from "../forge/net.ts";
import { hashList } from "../git/hash.ts";
import { paths } from "../os/paths.ts";
import { busyHolder } from "../owntree/lock.ts";
import { checkoutAgo } from "../checkout/taken.ts";
import { busySeconds, recordCheckout } from "../checkout/record.ts";
import { checkoutSession } from "../checkout/session.ts";
import { KEY_ROWS, isLocalOnlyKey } from "../config/registry.ts";
import { mentionsKey } from "../config/text.ts";
import { globalSource, manifestHeader } from "../storage/adapters.ts";
import { byteCompare } from "../storage/bytes.ts";
import { mtimeSeconds, recordValue } from "../storage/checkout.ts";
import { cfg } from "../storage/config.ts";
import { isSourceRoot } from "../storage/framework.ts";
import * as fsi from "../storage/install.ts";
import { cloneRoot } from "../storage/revision.ts";
import { requireReleasedSource, sourceReleased, sourceTakenVersion } from "../version.ts";
import { busyTtl } from "../verify/busy.ts";
import { Profiles, cfgWords, validName } from "../verify/profiles.ts";
import { validTaskId } from "../storage/state-read.ts";
import { adapterNamed } from "./adapters.ts";
import { Installer, fallbackVersion, relpath, sourceDeclared } from "./init.ts";
import { manifestEntries, manifestPaths, writeManifest } from "./manifest.ts";
import { sectionHash, sectionRead, sectionState, sectionWrite } from "./section.ts";

/** The branches this command cuts, and recognises as its own on a repeat. */
const BRANCH_PREFIX = "jig/upgrade-";

const BEGIN_MARK = "<!-- jig:begin -->";
const END_MARK = "<!-- jig:end -->";

/** Where the run's text goes: stdout, stderr (`--json` keeps stdout for the data), or a capture (the self-check). */
export interface UpgradeIo {
  out(text: string): void;
  err(text: string): void;
}

export interface UpgradeOpts {
  readonly ctx: JigCtx;
  readonly args: readonly string[];
  /** The directory the command was run in, as the shell names it (logical), for a relative `--from`. */
  readonly cwd: string;
  readonly io: UpgradeIo;
  /** `--json`: the run's text goes to stderr and its data object is returned. */
  readonly json: boolean;
}

interface Flags {
  from: string | undefined;
  dryRun: boolean;
  unreleased: boolean;
  quiet: boolean;
}

/** `_upgrade_run`'s arguments; `--json` and `--land` are taken off before. */
export function parseUpgradeFlags(args: readonly string[]): Flags {
  const f: Flags = { from: undefined, dryRun: false, unreleased: false, quiet: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    switch (a) {
      case "--from":
        if (i + 1 >= args.length) throw new JigError("usage", "upgrade: --from requires a value");
        f.from = args[++i] as string;
        break;
      case "--dry-run":
        f.dryRun = true;
        break;
      case "--unreleased":
        f.unreleased = true;
        break;
      case "--quiet":
        f.quiet = true;
        break;
      default:
        throw new JigError("usage", `upgrade: unknown argument: ${a}`);
    }
  }
  return f;
}

function notPorted(what: string): JigError {
  return new JigError("failed", `upgrade: ${what} is not ported to TypeScript yet; run it with the bash jig. Nothing was changed`);
}

// --- versions ------------------------------------------------------------------------------------------------------

/** `jig_version_newer <a> <b>`: both release numbers (a `+<build>` part ignored) and `a` the newer. */
export function versionNewer(a: string, b: string): boolean {
  const pa = /^(\d+)\.(\d+)\.(\d+)$/.exec(a.split("+")[0] as string);
  const pb = /^(\d+)\.(\d+)\.(\d+)$/.exec(b.split("+")[0] as string);
  if (pa === null || pb === null) return false;
  for (let i = 1; i <= 3; i++) {
    const x = Number(pa[i]);
    const y = Number(pb[i]);
    if (x !== y) return x > y;
  }
  return false;
}

/** `jig_version_lt <a> <b>`: a version that does not start with a digit is older than anything. */
export function versionLt(a: string, b: string): boolean {
  if (!/^[0-9]/.test(a)) return true;
  const as = a.split(".");
  const bs = b.split(".");
  for (let i = 0; i < 3; i++) {
    const av = as[i] ?? "";
    const bv = bs[i] ?? "";
    const x = av === "" ? 0 : /^-?[0-9]+$/.test(av) ? Number(av) : NaN;
    const y = bv === "" ? 0 : /^-?[0-9]+$/.test(bv) ? Number(bv) : NaN;
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    if (x < y) return true;
    if (x > y) return false;
  }
  return false;
}

/** `jig_declared_version <dir>`: the one `JIG_VERSION="..."` line of the checkout's version.sh, without blanks in it. */
function strictDeclared(dir: string): string | undefined {
  const t = fsi.readText(`${dir}/scripts/lib/version.sh`);
  if (t === undefined) return undefined;
  const found: string[] = [];
  for (const l of t.split("\n")) {
    const m = /^JIG_VERSION="([^" ]+)"[ \t\n\v\f\r]*$/.exec(l);
    if (m?.[1] !== undefined) found.push(m[1]);
  }
  return found.length === 1 ? found[0] : undefined;
}

// --- small readers -------------------------------------------------------------------------------------------------

function cfgBool(ctx: JigCtx, key: string, fallback: string): boolean {
  return ["true", "yes", "1", "on"].includes(cfg(ctx, ctx.keys, key, fallback));
}

/** `_upgrade_same_dir <a> <b>`: the same directory, compared physically; a path that cannot be entered is its text. */
function sameDir(a: string, b: string): boolean {
  if (a === "" || b === "") return false;
  return (fsi.physicalDir(a) ?? a) === (fsi.physicalDir(b) ?? b);
}

/** `manifest_header_get <key>`, "" when absent. */
function header(ctx: JigCtx, key: string): string {
  return manifestHeader(ctx, key) ?? "";
}

/** `manifest_source`: the recorded source, `.` read as the project and `global` as the global framework; "" for none. */
function manifestSource(ctx: JigCtx): string {
  const src = header(ctx, "jig.source");
  if (src === ".") return ctx.root;
  if (src === "global") return globalSource(ctx.env) ?? "";
  return src;
}

/** `_upgrade_source_version <source>`: the version the source declares, else the running jig's. */
function declaredOrRunning(ctx: JigCtx, source: string): string {
  const v = sourceDeclared(source);
  return v !== "" ? v : fallbackVersion(ctx);
}

/** `_upgrade_csv`: words joined as "a, b, c". */
function csv(ws: readonly string[]): string {
  return ws.join(", ");
}

/** The lines of a command's output, a last line without its LF included, empty lines dropped. */
function nonEmptyLines(t: string): string[] {
  return t.split("\n").filter((l) => l !== "");
}

/** `_upgrade_own_branch <branch> <to>`: `jig/upgrade-<to>` or `jig/upgrade-<to>-<n>`. */
function ownBranch(branch: string, to: string): boolean {
  const name = `${BRANCH_PREFIX}${to}`;
  if (branch === name) return true;
  if (!branch.startsWith(`${name}-`)) return false;
  return /^[0-9]+$/.test(branch.slice(name.length + 1));
}

/** `adapters_dir <root> <name>`: the adapter's directory; a name that could leave the root is refused. */
function adapterDir(root: string, name: string): string {
  if (!validName(name)) throw die(`invalid adapter name: ${name}`);
  return `${root}/${name}`;
}

/** `_upgrade_deletable <rel> <roots>`: a relative path without `..` under one of the roots. */
function deletable(rel: string, roots: readonly string[]): boolean {
  if (rel === "" || rel.startsWith("/") || rel === ".." || rel.startsWith("../") || rel.endsWith("/..") || rel.includes("/../")) return false;
  return roots.some((r) => rel.startsWith(`${r}/`));
}

// --- the data of `--json` ------------------------------------------------------------------------------------------

interface Data {
  mode: string;
  dry: boolean;
  from: string;
  to: string;
  outcome: string;
  counts: [number, number, number, number] | undefined;
  level: string;
  levelKey: string;
  mergeBy: string;
  commit: string;
  steps: string[];
  stops: string[];
}

function jq(s: string): string {
  return JSON.stringify(s);
}

function jqOrNull(s: string): string {
  return s === "" ? "null" : jq(s);
}

/** `_upgrade_json_data`: the run's data object (schemas/json.md, `jig upgrade`). */
function jsonData(d: Data, branch: string): string {
  let o = `{"mode":${jq(d.mode)},"dry_run":${d.dry ? "true" : "false"},"from":${jqOrNull(d.from)},"to":${jqOrNull(d.to)},"outcome":${jqOrNull(d.outcome)}`;
  o += d.counts === undefined ? `,"files":null` : `,"files":{"placed":${d.counts[0]},"kept":${d.counts[1]},"removed":${d.counts[2]},"conflicts":${d.counts[3]}}`;
  if (d.commit !== "" || d.outcome === "staged") {
    o += `,"git":{"level":${jq(d.level)},"branch":${jqOrNull(branch)},"commit":${jqOrNull(d.commit)},"pushed":false,"pull_request":null,"merged":false`;
    o += `,"level_key":${jqOrNull(d.levelKey)},"path":"checkout","ignored":[],"fell_back":null,"merge_by":${jqOrNull(d.mergeBy)},"not_merged":null,"base":null,"superseded":[]}`;
  } else {
    o += `,"git":null`;
  }
  o += `,"manual_steps":[${d.steps.map((s) => jq(s.startsWith("- ") ? s.slice(2) : s)).join(",")}]`;
  o += `,"would_stop":[${d.stops.map(jq).join(",")}]}`;
  return o;
}

// --- the run -------------------------------------------------------------------------------------------------------

interface Tally {
  placed: number;
  kept: number;
  removed: number;
  conflict: number;
  reconciled: number;
}

class Upgrade {
  readonly ctx: JigCtx;
  readonly io: UpgradeIo;
  readonly quiet: boolean;
  readonly unreleased: boolean;
  /** Skip the checks of a real run (`upgradePending`, which asks on every `status` and `verify`). */
  readonly skipPreflight: boolean;
  readonly prof: Profiles;
  readonly deadline: NetDeadline = { at: undefined };
  deleteRoots: string[] = [];
  /** The branch the run works on (empty for none), the one it started on, and whether it cut the branch. */
  branch = "";
  prev = "";
  created = false;
  section: { action: string; record: string } = { action: "", record: "" };
  readonly d: Data = { mode: "", dry: false, from: "", to: "", outcome: "", counts: undefined, level: "", levelKey: "", mergeBy: "", commit: "", steps: [], stops: [] };

  constructor(ctx: JigCtx, io: UpgradeIo, f: { quiet: boolean; unreleased: boolean; skipPreflight: boolean }) {
    this.ctx = ctx;
    this.io = io;
    this.quiet = f.quiet;
    this.unreleased = f.unreleased;
    this.skipPreflight = f.skipPreflight;
    this.prof = new Profiles(ctx, (m) => io.err(`jig: warning: ${m}\n`));
  }

  // --- the report (the plain form) ---

  /** `_upgrade_out`. */
  say(line: string): void {
    if (!this.quiet) this.io.out(`${line}\n`);
  }

  /** `_upgrade_line <level> <verb> <rel>`. */
  line(verb: string, rel: string): void {
    this.say(`${verb} ${rel}`);
  }

  /** `_upgrade_line_note`. */
  lineNote(t: string): void {
    this.say(`  ${t}`);
  }

  /** `_upgrade_note <level> <text> [<hint>]`. */
  note(t: string, hint = ""): void {
    this.say(t);
    if (hint !== "") this.say(`hint: ${hint}`);
  }

  warn(msg: string): void {
    this.io.err(`jig: warning: ${msg}\n`);
  }

  summaryText(t: Tally, state: string): string {
    let l = `jig upgrade: ${t.placed} placed, ${t.kept} kept`;
    if (t.removed !== 0) l += `, ${t.removed} removed`;
    return `${l}, ${t.conflict} conflict(s); manifest ${state}`;
  }

  summary(t: Tally, state: string): void {
    this.say(this.summaryText(t, state));
  }

  async git(args: readonly string[], opts?: Parameters<typeof git>[3]): Promise<{ code: number; out: string }> {
    const r = await git(this.ctx, this.ctx.root, args, opts);
    return { code: r.code, out: text(r.stdout) };
  }

  async currentBranch(): Promise<string> {
    const r = await this.git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return r.code === 0 ? r.out.replace(/\n$/, "") : "";
  }

  async hasHead(): Promise<boolean> {
    return (await this.git(["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
  }

  async hasOrigin(): Promise<boolean> {
    return (await this.git(["remote", "get-url", "origin"])).code === 0;
  }

  /** `_upgrade_stack_v`: `profiles:` closed over `extends`, a stock profile's read from the source; a refusal otherwise. */
  stack(source: string, then: string): string[] {
    const s = this.prof.stack(["generic", ...cfgWords(this.ctx, "profiles", "generic")], `${source}/profiles`);
    if ("error" in s) throw die(`upgrade: the profiles do not resolve: ${s.error}. ${then}`);
    return s.names;
  }

  adapters(): string[] {
    return cfgWords(this.ctx, "adapters", "claude codex");
  }

  // --- the source ---

  /** `_upgrade_global_usable`: false only when both versions are releases and the global one is the older. */
  globalUsable(global: string): boolean {
    const g = strictDeclared(global);
    if (g === undefined) return true;
    const p = manifestHeader(this.ctx, "jig.version");
    if (p === undefined) return true;
    return !versionNewer(p, g);
  }

  /**
   * `upgrade_source`: the checkout this jig runs from (`selfRoot`, or JIG_SOURCE), else the recorded source when it is a
   * framework checkout here, else the global framework; a global framework older than this install is none.
   */
  plainSource(selfRoot: string | undefined): string | undefined {
    let src = "";
    if (selfRoot !== undefined && isSourceRoot(selfRoot)) src = selfRoot;
    else {
      const pinned = this.ctx.env["JIG_SOURCE"] ?? "";
      if (pinned !== "" && isSourceRoot(pinned)) src = pinned;
    }
    if (src === "") {
      src = manifestSource(this.ctx);
      if (src !== "" && !isSourceRoot(src)) src = "";
      const global = globalSource(this.ctx.env) ?? "";
      if (src === "") src = global;
      if (src !== "" && sameDir(src, global) && !this.globalUsable(src)) src = "";
    }
    return src === "" ? undefined : src;
  }

  /** `_upgrade_no_source_message`. */
  noSourceMessage(): string {
    const global = globalSource(this.ctx.env) ?? "";
    if (global !== "") {
      return `upgrade: cannot determine the framework source root: the global jig (${strictDeclared(global) ?? "?"}) is older than this project (${header(this.ctx, "jig.version")}); run \`jig self-update\`, or pass --from <dir>`;
    }
    return "upgrade: cannot determine the framework source root: this jig is not a framework checkout, no global jig is on PATH, and the source the manifest records is not on this machine; install Jig or pass --from <dir>";
  }

  /** `_upgrade_records_source <source> <applied>`: whether the header may name `source`. */
  async recordsSource(source: string, applied: number): Promise<boolean> {
    if (applied !== 0) return true;
    if (header(this.ctx, "jig.version").includes("+") && (await sourceReleased(this.ctx, source))) return true;
    return sameDir(source, manifestSource(this.ctx));
  }

  /** `_upgrade_kept_source_note <source> <mode>`. */
  keptSourceNote(source: string, mode: "copy" | "link"): void {
    const recorded = manifestSource(this.ctx);
    if (recorded === "" || !fsi.isDir(recorded)) return;
    this.note(
      `nothing was placed from ${source}, so this project stays installed from ${recorded}`,
      `to install it from that checkout instead, run \`jig init${mode === "link" ? " --link" : ""} --from ${source}\``,
    );
  }

  /** `_upgrade_config_note <dry-run>`: the keys of this version the project's config.yaml does not mention. */
  configNote(dry: boolean): void {
    if (dry) return;
    const t = fsi.readText(`${this.ctx.root}/.ai/config.yaml`);
    if (t === undefined || !fsi.isFile(`${this.ctx.root}/.ai/config.yaml`)) return;
    const keys = KEY_ROWS.map((r) => r.key).filter((k) => !isLocalOnlyKey(k) && !mentionsKey(t, k));
    if (keys.length === 0) return;
    this.note(
      `.ai/config.yaml does not mention ${keys.length} key(s) this version reads, each on its default: ${keys.join(", ")}`,
      "`jig config keys` lists them; that file is yours to change or leave as it is",
    );
  }

  /**
   * `_upgrade_self_check <dry-run>`: after a real run, the dry run of the install that now exists, as the project's own
   * jig would run it (no `--from`); 0 complete, 1 something is still not installed, 2 the check could not answer. Bash
   * starts the project's installed dispatcher for it; the port runs the same dry run in this process.
   */
  async selfCheck(dry: boolean): Promise<number> {
    if (dry) return 0;
    if (!fsi.isFile(`${this.ctx.root}/.ai/scripts/jig`)) return 0;
    const words = ["upgrade", "--dry-run", ...(this.unreleased ? ["--unreleased"] : [])];
    let captured = "";
    const io: UpgradeIo = { out: (t) => (captured += t), err: () => undefined };
    try {
      await recordCheckout(this.ctx, words);
      const child = new Upgrade(this.ctx, io, { quiet: false, unreleased: this.unreleased, skipPreflight: false });
      await child.run({ from: undefined, dryRun: true, unreleased: this.unreleased, quiet: false }, this.ctx.root, undefined);
    } catch {
      this.note("could not confirm this install is complete; run `jig doctor`");
      return 2;
    }
    const pending = nonEmptyLines(captured).filter((l) => /^(install|link|replace) /.test(l));
    if (pending.length === 0) return 0;
    this.note(`${pending.length} item(s) still not installed; run \`jig upgrade\` again`);
    this.say(pending.map((l) => `  ${l}`).join("\n"));
    return 1;
  }

  // --- the checks before a real run ---

  /** `jig_checkout_occupants`: the started tasks whose branch is checked out here, each with a live record of this checkout. */
  async occupants(head: string): Promise<string[]> {
    if (!fsi.isFile(`${this.ctx.root}/.ai/config.yaml`)) return [];
    if (head === "") return [];
    const working = `${this.ctx.root}/.ai/runtime/working`;
    if (!fsi.isDir(working)) return [];
    const ttl = busySeconds(this.ctx);
    const self = checkoutSession(this.ctx);
    const now = Math.floor(Date.now() / 1000); // real clock: against a file mtime
    const list = (await this.git(["worktree", "list", "--porcelain"])).out;
    const stateOf = (id: string): string => `${this.ctx.root}/.ai/workspace/tasks/${id}/state`;
    const out: string[] = [];
    const names = (fsi.readDir(working) ?? []).filter((n) => !n.startsWith(".")).sort(byteCompare);
    for (const name of names) {
      const f = `${working}/${name}`;
      if (!fsi.isFile(f)) continue;
      const mtime = mtimeSeconds(f);
      if (mtime === undefined) continue;
      if (!validTaskId(name)) continue;
      if (self !== "" && name === self) continue;
      // _jig_checkout_task_elsewhere
      const b = fsi.isFile(stateOf(name)) ? recordValue(stateOf(name), "branch") : undefined;
      if (b !== undefined && b !== "" && list !== "" && b !== head && list.split("\n").includes(`branch refs/heads/${b}`)) continue;
      const age = now < mtime ? 0 : now - mtime;
      if (age > ttl) continue;
      if (recordValue(f, "ended") !== undefined) continue;
      // jig_checkout_occupants
      if (!fsi.isFile(stateOf(name))) continue;
      const status = recordValue(stateOf(name), "status") ?? "";
      if (["consolidated", "abandoned", "archived"].includes(status)) continue;
      const branch = recordValue(stateOf(name), "branch");
      if (branch === undefined || branch !== head) continue;
      out.push(name);
    }
    return out;
  }

  /** `_upgrade_verify_here`: a `jig verify` running in this very checkout, as `<age> <checkout>`. */
  verifyHere(): string | undefined {
    const ttl = busyTtl(cfg(this.ctx, this.ctx.keys, "verify.busy_ttl", "30m"));
    if (ttl <= 0) return undefined;
    const dir = `${cloneRoot(this.ctx.root)}/.ai/runtime/verify`;
    const holder = busyHolder(dir, ttl);
    if (holder === undefined) return undefined;
    const checkout = holder.slice(holder.indexOf(" ") + 1);
    return sameDir(checkout, this.ctx.root) ? holder : undefined;
  }

  /** `_upgrade_stop_reasons <source> <path>`: why a real run must not start here, one reason each. */
  async stopReasons(source: string, where: "tree" | "checkout"): Promise<string[]> {
    const to = declaredOrRunning(this.ctx, source);
    const reasons: string[] = [];
    const cur = await this.currentBranch();
    if (where !== "tree" && !ownBranch(cur, to)) {
      const st = await this.git(["status", "--porcelain"]);
      if (nonEmptyLines(st.out).some((l) => !l.startsWith("??"))) {
        reasons.push("the working tree has uncommitted changes; commit them, stash them (`git stash`), or finish the task they belong to, then run `jig upgrade` again");
      }
    }
    const crlf = await this.git(["config", "--bool", "--get", "core.autocrlf"]);
    if (crlf.out.replace(/\n$/, "") === "true") {
      const attr = await this.git(["check-attr", "eol", "--", ".ai/manifest"]);
      const eol = attr.out.replace(/\n$/, "").replace(/.*: eol: /, "");
      if (eol !== "lf") {
        const tpl = fsi.readText(`${source}/templates/gitattributes`) ?? "";
        const lines = tpl
          .split("\n")
          .filter((l, i, all) => !(i === all.length - 1 && l === ""))
          .filter((l) => !l.startsWith("#") && l !== "");
        reasons.push(
          `core.autocrlf is true here and Jig's files are not pinned to LF, so they would be checked out with CRLF; add these lines to .gitattributes, commit, and run again: ${lines.join("; ")}`,
        );
      }
    }
    if (where !== "tree" && cfgBool(this.ctx, "git.branch_per_task", "true")) {
      for (const name of await this.occupants(cur)) {
        const hint =
          cloneRoot(this.ctx.root) !== this.ctx.root
            ? "this is a worktree of its own, so run `jig upgrade` in the main checkout instead"
            : `if that work is yours or its session has ended, give it a worktree of its own with \`jig task start ${name} --worktree\` (this checkout goes back to its base branch), then run \`jig upgrade\` again; if another session is still working on it, run the upgrade when it has finished`;
        reasons.push(`task ${name} is started and its branch ${cur} is checked out here (record .ai/runtime/working/${name}); the upgrade would take this checkout off it; ${hint}`);
      }
    }
    if (where !== "tree") {
      const holder = this.verifyHere();
      if (holder !== undefined) reasons.push(`\`jig verify\` is running in this checkout (for ${checkoutAgo(Number(holder.split(" ")[0]))}); run the upgrade when it has finished`);
    }
    return reasons;
  }

  /** `_upgrade_preflight <source> <dry-run> <path>`: refuse a real run for every reason at once; a dry run only notes them. */
  async preflight(source: string, dry: boolean, where: "tree" | "checkout"): Promise<void> {
    const reasons = await this.stopReasons(source, where);
    if (reasons.length === 0) return;
    if (dry) {
      for (const r of reasons) {
        this.say(`note: a real upgrade would stop: ${r}`);
        this.d.stops.push(r);
      }
      return;
    }
    throw new JigError("upgrade-blocked", `upgrade: nothing was changed:\n${reasons.map((r) => `  - ${r}`).join("\n")}`);
  }

  /** `_upgrade_effective`: the level the steps ship at, the key it came from, and who merges. */
  effective(): { level: string; key: string; by: string } {
    const lvl = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
    const level = ["none", "commit", "push", "pr", "merge"].includes(lvl) ? lvl : "none";
    const raw = cfg(this.ctx, this.ctx.keys, "upgrade.merge", "agent");
    const by = raw === "agent" || raw === "human" ? raw : "human";
    this.d.mergeBy = by;
    return by === "agent" ? { level: "merge", key: "upgrade.merge", by } : { level, key: "agent.git", by };
  }

  /** `_upgrade_use_tree`: a real run here is built in Jig's own tree. */
  async useTree(): Promise<boolean> {
    const eff = this.effective();
    if (!cfgBool(this.ctx, "git.branch_per_task", "true")) return false;
    if (!(await this.hasHead())) return false;
    if (!(await this.hasOrigin())) return false;
    return ["push", "pr", "merge"].includes(eff.level);
  }

  // --- the branch in the checkout ---

  /** `jig_fresh_base_ref <base> upgrade`. */
  async freshBaseRef(base: string): Promise<string> {
    const local = `refs/heads/${base}`;
    const remote = `refs/remotes/origin/${base}`;
    const has = async (r: string): Promise<boolean> => (await this.git(["rev-parse", "--verify", "--quiet", r])).code === 0;
    const anc = async (a: string, b: string): Promise<boolean> => (await this.git(["merge-base", "--is-ancestor", a, b])).code === 0;
    const hl = await has(local);
    const hr = await has(remote);
    if (hl && hr) {
      if (await anc(local, remote)) {
        if (!(await anc(remote, local))) {
          if ((this.ctx.env["JIG_QUIET"] ?? "") === "") this.io.err(`jig: upgrade: local ${base} is behind origin/${base}; branching from origin/${base}\n`);
          return remote;
        }
        return local;
      }
      if (await anc(remote, local)) return local;
      throw die(`upgrade: ${base} and origin/${base} have diverged; reconcile them first`);
    }
    if (hl) return local;
    if (hr) return remote;
    return "HEAD";
  }

  /** `_upgrade_open_branch <to> <label>`: put the run on a branch of its own, cut from the base. */
  async openBranch(to: string, label: string): Promise<void> {
    this.prev = await this.currentBranch();
    if (this.prev === "") this.prev = (await this.git(["rev-parse", "--short", "HEAD"])).out.replace(/\n$/, "");
    if (ownBranch(this.prev, to)) {
      this.branch = this.prev;
      return;
    }
    if (!cfgBool(this.ctx, "git.branch_per_task", "true")) return;
    if (!(await this.hasHead())) return;
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    await new Forge(this.ctx, this.deadline, (t) => this.io.err(t)).fetchBranches("upgrade", [base]);
    const start = await this.freshBaseRef(base);
    if (start === "HEAD") throw die(`upgrade: no branch ${base} here or on origin to cut the upgrade from; set git.base_branch to your main branch. Nothing was changed`);
    const shown = await this.git(["show", `${start}:.ai/manifest`]);
    let based = "";
    if (shown.code === 0) {
      for (const l of shown.out.split("\n")) {
        const m = /^jig\.version:[ \t\n\v\f\r]*(.*)$/.exec(l);
        if (m !== null) {
          based = m[1] as string;
          break;
        }
      }
    }
    let name = `${BRANCH_PREFIX}${to}`;
    let n = 2;
    while ((await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code === 0) {
      if (based !== label && (await this.git(["merge-base", "--is-ancestor", `refs/heads/${name}`, start])).code !== 0) {
        await this.refuseUnmerged(to, name, base);
      }
      name = `${BRANCH_PREFIX}${to}-${n}`;
      n++;
    }
    const co = await git(this.ctx, this.ctx.root, ["checkout", "-q", "-b", name, start]);
    if (co.stderr.length > 0) this.io.err(text(co.stderr));
    if (co.code !== 0) throw die(`upgrade: could not create branch ${name} from ${base}; nothing was changed`);
    this.branch = name;
    this.created = true;
    this.say(`upgrade: working on branch ${name}, cut from ${base}`);
  }

  /** `_upgrade_refuse_unmerged`: without a forge to ask, the refusal it always was. */
  async refuseUnmerged(to: string, name: string, base: string): Promise<never> {
    const kind = await new Forge(this.ctx, this.deadline, () => undefined).forgeKind().catch(() => "none" as const);
    if (kind !== "none") throw notPorted("asking the forge about an unmerged upgrade branch");
    throw die(
      `upgrade: the upgrade to ${to} is already on branch ${name}, which has not been merged into ${base} yet. Merge it, or \`git checkout ${name}\` and run \`jig upgrade\` there to carry it on. Nothing was changed`,
    );
  }

  // --- the install ---

  /** `_upgrade_build_staged` and `_upgrade_stage_union`: the tree the source installs, and its paths with the manifest's. */
  stageUnion(source: string, stage: string, profiles: readonly string[], adapters: readonly string[]): string[] {
    const copyTree = (src: string, dst: string): void => {
      fsi.makeDirs(dst);
      for (const f of fsi.filesInFindOrder(src)) {
        const dest = `${dst}/${f}`;
        fsi.makeDirs(dest.slice(0, dest.lastIndexOf("/")));
        fsi.copyFile(`${src}/${f}`, dest, true);
      }
    };
    for (const d of ["scripts", "profiles", "templates/knowledge", "templates/scheduler", "templates/spec"]) fsi.makeDirs(`${stage}/.ai/${d}`);
    copyTree(`${source}/scripts`, `${stage}/.ai/scripts`);
    copyTree(`${source}/templates/knowledge`, `${stage}/.ai/templates/knowledge`);
    copyTree(`${source}/templates/scheduler`, `${stage}/.ai/templates/scheduler`);
    copyTree(`${source}/templates/spec`, `${stage}/.ai/templates/spec`);
    fsi.copyFile(`${source}/templates/AGENTS.md`, `${stage}/.ai/templates/AGENTS.md`, true);
    for (const p of profiles) {
      const src = this.prof.dir(`${source}/profiles`, p);
      if (!fsi.isDir(src)) continue;
      copyTree(src, this.prof.dir(`${stage}/.ai/profiles`, p));
    }
    for (const a of adapters) {
      const adir = adapterDir(`${source}/adapters`, a);
      if (!fsi.isFile(`${adir}/adapter.sh`)) continue;
      const adapter = adapterNamed(a);
      if (adapter === undefined) throw die(`upgrade: adapter '${a}' is not available in this version of jig`);
      for (const sk of fsi.subdirs(`${source}/skills`)) {
        for (const s of adapter.stageSkill(`${source}/skills/${sk}`)) {
          const dest = `${stage}/${s.rel}`;
          fsi.makeDirs(dest.slice(0, dest.lastIndexOf("/")));
          if (s.bytes !== undefined) fsi.writeFile(dest, s.bytes);
          else fsi.copyFile(s.copyOf as string, dest, true);
        }
      }
    }
    const all = new Set([...fsi.filesInFindOrder(stage), ...manifestPaths(this.ctx.root)]);
    return [...all].sort(byteCompare);
  }

  /** `_upgrade_hash_table`: per path, its manifest, installed and staged hashes ("" for absent). */
  async hashTable(union: readonly string[], stage: string): Promise<Array<{ rel: string; m: string; l: string; s: string }>> {
    const local = union.filter((r) => r !== "" && fsi.isFile(`${this.ctx.root}/${r}`));
    const staged = union.filter((r) => r !== "" && fsi.isFile(`${stage}/${r}`));
    let lh: string[];
    let sh: string[];
    try {
      lh = await hashList(this.ctx, this.ctx.root, local);
    } catch {
      throw die("upgrade: could not hash the installed files");
    }
    try {
      sh = await hashList(this.ctx, stage, staged);
    } catch {
      throw die("upgrade: could not hash the staged files");
    }
    const m = new Map<string, string>();
    for (const e of manifestEntries(this.ctx.root)) {
      const parts = e.split(" ");
      const p = e.slice(e.indexOf(" ") + 1);
      if (e.includes(" ")) m.set(p, parts[0] as string);
    }
    const l = new Map(local.map((p, i) => [p, lh[i] ?? ""]));
    const s = new Map(staged.map((p, i) => [p, sh[i] ?? ""]));
    return union.filter((p) => p !== "").map((p) => ({ rel: p, m: m.get(p) ?? "", l: l.get(p) ?? "", s: s.get(p) ?? "" }));
  }

  /** `_upgrade_place`: a staged file copied beside the destination and renamed over it (a new inode). */
  place(stagedAbs: string, localAbs: string): void {
    const tmp = `${localAbs}.tmp.${ownPid()}`;
    try {
      fsi.makeDirs(localAbs.slice(0, localAbs.lastIndexOf("/")));
      fsi.copyFile(stagedAbs, tmp, true);
      fsi.rename(tmp, localAbs);
    } catch {
      fsi.removeForce(tmp);
      throw die(`upgrade: could not write ${localAbs}`);
    }
  }

  /** `_upgrade_process_path`: one row of the decision table; the manifest line it leaves, if any. */
  processPath(row: { rel: string; m: string; l: string; s: string }, stage: string, dry: boolean, t: Tally): string | undefined {
    const { rel, m, l, s } = row;
    const localAbs = `${this.ctx.root}/${rel}`;
    let action: string;
    if (s !== "" && l !== "" && l === s) action = "already-placed";
    else if (s !== "" && m !== "") action = l === "" ? "install" : l === m ? "replace" : "keep-modified";
    else if (s !== "" && m === "") action = l === "" ? "install" : "keep-conflict";
    else if (s === "" && m !== "") action = l === "" || l === m ? "delete" : "keep-orphaned-modified";
    else return undefined;
    switch (action) {
      case "already-placed":
        if (m !== s) {
          this.line("already-placed", rel);
          t.reconciled++;
        }
        t.kept++;
        return `${s} ${rel}`;
      case "replace":
      case "install":
        if (!dry) this.place(`${stage}/${rel}`, localAbs);
        this.line(action, rel);
        t.placed++;
        return `${s} ${rel}`;
      case "keep-modified":
      case "keep-orphaned-modified":
        this.line(action, rel);
        t.kept++;
        return `${m} ${rel}`;
      case "keep-conflict":
        this.line("keep-conflict", rel);
        t.conflict++;
        return undefined;
      default:
        if (!deletable(rel, this.deleteRoots)) {
          this.line("keep-outside", rel);
          t.kept++;
          return `${m} ${rel}`;
        }
        if (!dry) fsi.removeForce(localAbs);
        this.line("delete", rel);
        t.removed++;
        return undefined;
    }
  }

  /** `_upgrade_section <source> <dry-run>`: the decision table applied to the marked section of AGENTS.md. */
  async doSection(source: string, dry: boolean): Promise<void> {
    const file = `${this.ctx.root}/AGENTS.md`;
    const template = `${source}/templates/AGENTS.md`;
    const recorded = header(this.ctx, "instructions.section");
    this.section = { action: "", record: recorded };
    const recHash = recorded.split(" ")[0] as string;
    if (!fsi.isFile(file) || !fsi.isFile(template)) return;
    const state = sectionState(file);
    const set = (action: string): void => {
      this.section.action = action;
    };
    const malformed = (): void => {
      set("keep-malformed");
      this.line("keep-malformed", "AGENTS.md (Jig section)");
      this.lineNote(`expected one ${BEGIN_MARK} and one ${END_MARK}, in that order`);
    };
    if (recorded === "") {
      if (state === "absent") {
        set("keep-unmarked");
        this.line("keep-unmarked", "AGENTS.md");
        this.lineNote("its Jig section is not marked, so upgrades cannot reach it; the jig-init skill adds the markers");
      } else if (state === "malformed") malformed();
      else {
        set("keep-conflict");
        this.line("keep-conflict", "AGENTS.md (Jig section)");
        this.lineNote("jig did not write this section, so it does not update it; run `jig init` to adopt it");
      }
      return;
    }
    if (state === "malformed") return malformed();
    if (state === "absent") {
      set("keep-modified");
      this.line("keep-modified", "AGENTS.md (Jig section)");
      return;
    }
    const cur = await sectionHash(this.ctx, file);
    const next = await sectionHash(this.ctx, template);
    if (cur === next) {
      if (cur !== recHash) {
        set("already-placed");
        this.section.record = `${next} AGENTS.md`;
        this.line("already-placed", "AGENTS.md (Jig section)");
      }
      return;
    }
    if (cur !== recHash) {
      set("keep-modified");
      this.line("keep-modified", "AGENTS.md (Jig section)");
      return;
    }
    if (!dry) {
      let ok: boolean;
      try {
        ok = sectionWrite(file, sectionRead(template));
      } catch {
        ok = false;
      }
      if (!ok) throw die("upgrade: could not replace the Jig section of AGENTS.md");
    }
    set("replace");
    this.section.record = `${next} AGENTS.md`;
    this.line("replace", "AGENTS.md (Jig section)");
  }

  /** The section's outcome counted in a tally; `placedOn` is the counter a replacement goes to. */
  countSection(t: Tally): void {
    switch (this.section.action) {
      case "replace":
        t.placed++;
        break;
      case "already-placed":
        t.kept++;
        t.reconciled++;
        break;
      case "keep-modified":
      case "keep-malformed":
      case "keep-unmarked":
        t.kept++;
        break;
      case "keep-conflict":
        t.conflict++;
        break;
    }
  }

  // --- link mode ---

  /** `_upgrade_link`: every framework-owned item of the current config linked as `jig init --link` links it. */
  async link(source: string, profiles: readonly string[], adapters: readonly string[], dry: boolean): Promise<void> {
    const ins = new Installer(this.ctx);
    const t: Tally = { placed: 0, kept: 0, removed: 0, conflict: 0, reconciled: 0 };
    const one = (target: string, link: string): void => {
      const c = ins.t.created;
      const k = ins.t.conflict;
      ins.placeSymlink(target, link, dry);
      const rel = relpath(link, this.ctx.root);
      if (ins.t.created !== c) this.line("link", rel);
      else if (ins.t.conflict !== k) this.line("keep-conflict", rel);
    };
    const root = this.ctx.root;
    one(`${source}/scripts`, `${root}/.ai/scripts`);
    one(`${source}/templates/knowledge`, `${root}/.ai/templates/knowledge`);
    one(`${source}/templates/scheduler`, `${root}/.ai/templates/scheduler`);
    one(`${source}/templates/spec`, `${root}/.ai/templates/spec`);
    one(`${source}/templates/AGENTS.md`, `${root}/.ai/templates/AGENTS.md`);
    for (const p of profiles) {
      const pdir = this.prof.dir(`${source}/profiles`, p);
      if (!fsi.isDir(pdir)) continue;
      one(pdir, this.prof.dir(`${root}/.ai/profiles`, p));
    }
    for (const a of adapters) {
      const adir = adapterDir(`${source}/adapters`, a);
      if (!fsi.isFile(`${adir}/adapter.sh`)) continue;
      const adapter = adapterNamed(a);
      if (adapter === undefined) throw die(`upgrade: adapter '${a}' is not available in this version of jig`);
      for (const sk of fsi.subdirs(`${source}/skills`)) one(`${source}/skills/${sk}`, `${root}/${adapter.skillsDir}/${sk}`);
    }
    t.placed = ins.t.created;
    t.kept = ins.t.kept;
    t.conflict = ins.t.conflict;

    await this.doSection(source, dry);
    this.countSection(t);

    if (dry) {
      this.summary(t, "unchanged (dry run)");
      return;
    }
    let recordSource = "";
    if (await this.recordsSource(source, t.placed)) recordSource = source;
    else if (t.reconciled !== 0) {
      recordSource = manifestSource(this.ctx);
      if (recordSource === "") recordSource = header(this.ctx, "jig.source");
    }
    if (recordSource !== "") {
      writeManifest(this.ctx, { version: declaredOrRunning(this.ctx, recordSource), source: recordSource, adapters: csv(adapters), mode: "link", section: this.section.record }, []);
      this.summary(t, "updated");
      if (recordSource !== source) this.keptSourceNote(source, "link");
    } else {
      this.summary(t, "unchanged");
      this.keptSourceNote(source, "link");
    }
  }

  // --- copy mode ---

  /** `_upgrade_custom_profiles`: the profiles of the stack the plain source does not ship. */
  customProfiles(): string[] {
    const source = this.plainSource(this.selfRoot);
    if (source === undefined) return [];
    const s = this.prof.stack(["generic", ...cfgWords(this.ctx, "profiles", "generic")], `${source}/profiles`);
    if ("error" in s) return [];
    return s.names.filter((p) => p !== "generic" && !fsi.isFile(`${source}/profiles/${p}/profile.yaml`));
  }

  selfRoot: string | undefined = undefined;
  /** The run carries on as the newer code of its source (`_upgrade_handoff`). */
  handedOff = false;

  /** `_upgrade_manual_steps <from> <to>`: the steps a person still takes by hand, one `- ` line each. */
  async manualSteps(from: string): Promise<string[]> {
    if (!versionLt(from.split("+")[0] as string, "0.16.0")) return [];
    const steps: string[] = [];
    const recorded = header(this.ctx, "instructions.section");
    const agents = `${this.ctx.root}/AGENTS.md`;
    let state = "unmarked";
    if (sectionState(agents) === "ok" && recorded !== "") state = (await sectionHash(this.ctx, agents)) === recorded.split(" ")[0] ? "current" : "modified";
    if (state === "unmarked") {
      steps.push(
        "- Run the jig-init skill, so upgrades can reach your AGENTS.md. It adds the markers and records Jig's claim to that section, with your consent; without that claim `jig upgrade` reports `keep-unmarked AGENTS.md` and never touches it, however well-formed the markers are.",
      );
    }
    steps.push(
      "- Install the tools your project's checks need. `jig verify` now refuses (exit 3, nothing was checked) when a profile for your stack is active and its tools are missing; `jig verify --list` shows which profiles are installed.",
    );
    const custom = this.customProfiles();
    if (custom.length > 0) {
      steps.push(
        `- If ${custom.join(" ")} checks nothing by design, add \`verifies: nothing\` to its profile.yaml. Absence means the profile claims it verifies something, and it will refuse once its checks all skip.`,
      );
    }
    return steps;
  }

  /** `_upgrade_install` in the checkout: stage, place every path, the section, the manifest, the summary and the finish. */
  async install(source: string, dry: boolean, toVersion: string, toLabel: string, inTree: boolean): Promise<void> {
    const profiles = this.stack(source, "No framework file was placed");
    const adapters = this.adapters();
    const from = header(this.ctx, "jig.version");
    this.d.mode = "copy";
    this.d.dry = dry;
    this.d.from = from;
    this.d.to = toLabel;

    const tmp = this.ctx.env["TMPDIR"] || "/tmp";
    const stage = fsi.makeTempDir(`${tmp.replace(/\/$/, "")}/jig-upgrade-stage.`);
    if (stage === undefined) throw die("upgrade: cannot create a temporary directory");
    const entries: string[] = [];
    const t: Tally = { placed: 0, kept: 0, removed: 0, conflict: 0, reconciled: 0 };
    try {
      const union = this.stageUnion(source, stage, profiles, adapters);
      if (inTree && dry) {
        // The tree cannot carry a path the project ignores: a real run would work in the checkout instead.
        const ig = await this.git(["check-ignore", "--stdin"], { input: union.map((p) => `${p}\n`).join("") });
        if (nonEmptyLines(ig.out).length > 0) {
          this.d.stops = [];
          this.say("note: a real upgrade would work in your checkout, not in Jig's tree: this project's .gitignore ignores framework files it places");
          if (!this.skipPreflight) await this.preflight(source, true, "checkout");
        }
      }
      for (const row of await this.hashTable(union, stage)) {
        const e = this.processPath(row, stage, dry, t);
        if (e !== undefined) entries.push(e);
      }
    } finally {
      fsi.removeTree(stage);
    }

    await this.doSection(source, dry);
    this.countSection(t);

    this.d.counts = [t.placed, t.kept, t.removed, t.conflict];
    if (dry) {
      this.d.outcome = "planned";
      this.d.steps = await this.manualSteps(from);
      this.summary(t, "unchanged (dry run)");
      return;
    }
    let state = "unchanged";
    if (await this.recordsSource(source, t.placed + t.removed + t.reconciled)) {
      const version = (await sourceTakenVersion(this.ctx, source)) ?? declaredOrRunning(this.ctx, source);
      writeManifest(this.ctx, { version, source, adapters: csv(adapters), mode: "copy", section: this.section.record }, entries);
      state = "updated";
    }
    this.summary(t, state);
    if (state !== "updated") this.keptSourceNote(source, "copy");
    await this.finish(from, toLabel, this.summaryText(t, state));
  }

  /** `_upgrade_stage_change`: what this run changed and nothing else. */
  async stageChange(): Promise<void> {
    if ((await this.git(["add", "-u"])).code !== 0) throw die("upgrade: git add failed");
    const ours = new Set([...manifestPaths(this.ctx.root), ".ai/manifest", "AGENTS.md"].filter((p) => p !== ""));
    const untracked = nonEmptyLines((await this.git(["ls-files", "--others", "--exclude-standard"])).out).filter((p) => ours.has(p));
    for (const p of untracked) {
      if ((await this.git(["add", "--", p])).code !== 0) throw die(`upgrade: git add failed: ${p}`);
    }
  }

  async staged(): Promise<string[]> {
    return nonEmptyLines((await this.git(["diff", "--cached", "--name-only"])).out);
  }

  /** `_upgrade_next`: where the person stands now, and the way back. */
  next(): void {
    if (this.branch === "") return;
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    this.say(`next: this upgrade is on branch ${this.branch}; once it is merged into ${base}, merge that into the branches still in progress`);
    if (this.prev !== "" && this.prev !== this.branch) this.say(`next: to go back to what you were doing: \`git checkout ${this.prev}\``);
  }

  /** `_upgrade_finish <from> <to> <summary>`: the self-check, then one commit as far as `agent.git` allows. */
  async finish(from: string, to: string, summary: string): Promise<void> {
    const raw = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
    const level = ["none", "commit", "push", "pr", "merge"].includes(raw) ? raw : "none";
    const rc = await this.selfCheck(false);
    this.configNote(false);
    this.d.level = level;
    this.d.levelKey = "agent.git";
    if (rc !== 0) {
      this.d.outcome = "incomplete";
      this.say(`upgrade: not committed, because the install is not complete; run \`jig upgrade\` again${this.branch !== "" ? ` on ${this.branch}` : ""}`);
      return;
    }
    if (!(await this.hasHead())) {
      this.d.outcome = "staged";
      this.say("upgrade: this repository has no commit yet; the change is left for you to commit");
      return;
    }
    await this.stageChange();
    if ((await this.staged()).length === 0) {
      this.d.outcome = "nothing-to-do";
      if (this.created) {
        if ((await this.git(["checkout", "-q", this.prev])).code === 0) {
          await this.git(["branch", "-q", "-d", this.branch]);
          this.say(`upgrade: nothing changed; back on ${this.prev}`);
          const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
          if (this.prev !== base) this.say(`next: ${base} already has this version; if ${this.prev} still asks for an upgrade, bring it in with \`git merge ${base}\``);
        } else {
          this.say(`upgrade: nothing changed; you are on ${this.branch}`);
        }
      } else {
        this.say("upgrade: nothing changed");
      }
      return;
    }

    const rel = ".ai/runtime/upgrade/message";
    const msg = `${this.ctx.root}/${rel}`;
    try {
      fsi.makeDirs(`${this.ctx.root}/.ai/runtime/upgrade`);
    } catch {
      throw die(`upgrade: cannot create ${this.ctx.root}/.ai/runtime/upgrade`);
    }
    const steps = await this.manualSteps(from);
    fsi.writeFile(
      msg,
      `Upgrade Jig ${from === "" ? "unknown" : from} -> ${to}\n\n${summary}\n\nManual steps:\n${steps.map((s) => `${s}\n`).join("")}\nUpgrading: https://jig.fapost.in/upgrading\n`,
    );
    this.d.steps = steps;
    if (level === "none") {
      this.d.outcome = "staged";
      this.say(`upgrade: the change is staged; commit it with \`git commit -F ${rel}\``);
      this.next();
      return;
    }
    const bad = (await this.staged()).filter((p) => p.startsWith(".ai/workspace/") || p.startsWith(".ai/runtime/"));
    if (bad.length > 0) throw die(`upgrade: staged changes under .ai/workspace/ or .ai/runtime/ are not shippable:\n${bad.join("\n")}`);
    if ((await this.git(["commit", "-F", msg])).code !== 0) throw die("upgrade: git commit failed");
    this.io.out(`committed ${(await this.git(["rev-parse", "--short", "HEAD"])).out.replace(/\n$/, "")}\n`);
    const leftOut = [
      ...nonEmptyLines((await this.git(["diff", "--name-only", "--", ".", ":(exclude).ai/workspace", ":(exclude).ai/runtime"])).out),
      ...nonEmptyLines((await this.git(["ls-files", "--others", "--exclude-standard"])).out).filter(
        (p) => !(p === ".ai/workspace" || p.startsWith(".ai/workspace/") || p === ".ai/runtime" || p.startsWith(".ai/runtime/")),
      ),
    ];
    if (leftOut.length > 0) this.warn(`upgrade: these changes are not part of this commit; stage them and ship again if they belong to it:\n${leftOut.join("\n")}`);
    this.d.outcome = "upgraded";
    this.d.commit = (await this.git(["rev-parse", "HEAD"])).out.replace(/\n$/, "");
    if (this.branch === "" || level === "commit") {
      this.next();
      return;
    }
    if (!(await this.hasOrigin())) {
      this.say("upgrade: no remote named origin, so nothing is pushed");
      this.next();
      return;
    }
    throw notPorted(`pushing the upgrade (agent.git: ${level})`);
  }

  // --- the run ---

  /** `_upgrade_run` after its arguments: the source, then link or copy mode. `selfRoot` is the checkout this jig runs from. */
  async run(f: Flags, cwd: string, selfRoot: string | undefined): Promise<void> {
    this.selfRoot = selfRoot;
    let source: string;
    if (f.from !== undefined) {
      const d = fsi.logicalDir(cwd, f.from);
      if (d === undefined) throw die(`upgrade: --from directory does not exist: ${f.from}`);
      source = d;
    } else {
      const s = this.plainSource(selfRoot);
      if (s === undefined) throw die(this.noSourceMessage());
      source = s;
    }
    if (!isSourceRoot(source)) throw die(`upgrade: not a framework source root (missing skills/, templates/ or scripts/jig): ${source}`);

    // Every adapter the source knows, active or not: a deactivated adapter's skills are still the framework's to delete.
    const roots: string[] = [];
    for (const a of fsi.subdirs(`${source}/adapters`)) {
      if (!fsi.isFile(`${source}/adapters/${a}/adapter.sh`)) continue;
      const known = adapterNamed(a);
      if (known !== undefined) roots.push(known.skillsDir);
    }
    this.deleteRoots = [".ai", ...roots];

    const profiles = this.stack(source, "Nothing was changed");
    const adapters = this.adapters();

    if (header(this.ctx, "jig.mode") === "link") {
      if (!fsi.symlinksWork(this.ctx.env["TMPDIR"] || "/tmp")) {
        throw die("upgrade: this project is installed in link mode, which needs symbolic links, and they cannot be made here");
      }
      this.d.mode = "link";
      this.d.dry = f.dryRun;
      this.d.from = header(this.ctx, "jig.version");
      this.d.to = declaredOrRunning(this.ctx, source);
      await this.link(source, profiles, adapters, f.dryRun);
      this.d.outcome = (await this.selfCheck(f.dryRun)) === 0 ? "linked" : "incomplete";
      if (f.dryRun) this.d.outcome = "planned";
      this.configNote(f.dryRun);
      return;
    }

    await requireReleasedSource(this.ctx, "upgrade", source, f.unreleased);
    const running = fallbackVersion(this.ctx);
    if (!f.dryRun) {
      const to = declaredOrRunning(this.ctx, source);
      if (versionNewer(to, running)) {
        if ((this.ctx.env["JIG_UPGRADE_HANDED_OFF"] ?? "") !== "") {
          throw die(`upgrade: this jig is ${running} and ${source} holds ${to}; nothing was changed. Run \`jig self-update\`, then \`jig upgrade\``);
        }
        // Bash gives the whole run to the source's own bash dispatcher, which a port that runs no bash cannot. The port
        // carries the run on itself, as that newer code: its version, and the source as the checkout it runs from.
        // Running the source's own port waits for the installed launcher (Phase 6).
        this.say(`upgrade: this jig is ${running}; handing the upgrade to ${to} from ${source}`);
        this.selfRoot = source;
        this.handedOff = true;
      }
      const lvl = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
      if (!["none", "commit", "push", "pr", "merge"].includes(lvl)) throw die(`upgrade: invalid agent.git: ${lvl} (expected none|commit|push|pr|merge); nothing was changed`);
    }
    const inTree = await this.useTree();
    if (!this.skipPreflight) await this.preflight(source, f.dryRun, inTree ? "tree" : "checkout");
    const toVersion = declaredOrRunning(this.ctx, source);
    const toLabel = (await sourceTakenVersion(this.ctx, source)) ?? toVersion;
    if (!f.dryRun) {
      if (inTree) throw notPorted("an upgrade built in Jig's own tree (a project with an origin, at a level that pushes)");
      await this.openBranch(toVersion, toLabel);
    }
    await this.install(source, f.dryRun, toVersion, toLabel, inTree);
  }
}

/** The checkout the running jig belongs to: two levels above its `scripts/lib`, as `jig_source_root` reads it. */
function selfRootOf(ctx: JigCtx): string | undefined {
  return ctx.lib === undefined ? undefined : paths.resolve(ctx.lib, "..", "..");
}

/**
 * `jig upgrade <args>` (`--json` taken off): the run, its text through `io`. Returns the data object of `--json` (one
 * line, no newline). A refusal is thrown.
 */
export async function cmdUpgrade(opts: UpgradeOpts, f: Flags): Promise<string> {
  const u = new Upgrade(opts.ctx, opts.io, { quiet: f.quiet, unreleased: f.unreleased, skipPreflight: false });
  await u.run(f, opts.cwd, selfRootOf(opts.ctx));
  return jsonData(u.d, u.branch);
}

/** What `upgradePending` answers: the pending lines, or why they are unknown (3; 4 for an unreleased source). */
export interface Pending {
  readonly code: 0 | 3 | 4;
  readonly lines: readonly string[];
}

/**
 * `upgrade_pending`: the `install`, `link` and `replace` lines `jig upgrade` would print right now, from a dry run that
 * skips the checks of a real run; never a failure of its own.
 */
export async function upgradePending(ctx: JigCtx): Promise<Pending> {
  let captured = "";
  const io: UpgradeIo = { out: (t) => (captured += t), err: () => undefined };
  const u = new Upgrade(ctx, io, { quiet: false, unreleased: false, skipPreflight: true });
  try {
    await u.run({ from: undefined, dryRun: true, unreleased: false, quiet: false }, ctx.root, selfRootOf(ctx));
  } catch (e) {
    return { code: e instanceof JigError && e.code === "unreleased-source" ? 4 : 3, lines: [] };
  }
  return { code: 0, lines: nonEmptyLines(captured).filter((l) => /^(install|link|replace) /.test(l)) };
}


/** `upgrade_source`: the framework source a plain `jig upgrade` would read from, as its dry run finds it; undefined for none. */
export function upgradeSource(ctx: JigCtx): string | undefined {
  const u = new Upgrade(ctx, { out: () => undefined, err: () => undefined }, { quiet: true, unreleased: false, skipPreflight: true });
  return u.plainSource(selfRootOf(ctx));
}
