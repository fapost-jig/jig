// `jig upgrade` (cmd_upgrade in scripts/lib/upgrade.sh): update the framework-owned files of an installed project from a
// framework source without touching a file somebody changed (domains/install decision table, ADR-0003), keep the marked
// section of AGENTS.md current, and, in copy mode, carry the change as a unit of work on a branch of its own
// (adr-20260930-an-upgrade-is-a-unit-of-work).
//
// Ported here: both modes, dry and real; the source a plain upgrade reads from; the checks a real run makes before it
// starts; the branch it cuts in the checkout; the run built in Jig's own tree (a project with an origin whose level
// pushes) with its fall-backs to the checkout (a gitignored framework path, a refusing pre-commit hook) and its repeat
// of an upgrade still waiting on its branch; the self-check; the commit, push, pull request and merge as far as
// `agent.git` and `upgrade.merge` allow; the forge's answer about an unmerged upgrade branch; the report in both forms,
// plain and the grouped one a terminal gets; `--json`; and `upgradePending`, the question `jig status`, `jig verify`
// and `jig doctor` ask. `--land` is upgrade-land.ts. A real run whose code is older than its source hands the whole run
// to the source's own port (core/install/handoff.ts); a source without one is refused, since the port runs no bash.
//
// The command is cut in phases for its tests (convention-test-layers): `Upgrade`'s methods are the phases — `treeBegin` (the
// clone's lock, a fresh base, the name the branch takes), `judgeBranch`, `unmerged`, `judgeTips` and `refuseCommits` (an upgrade already waiting on a branch),
// `finishTree` (the commit in Jig's tree), `shipBranch` (push, pull request, merge), `moveBase` and `superseded` (what the base
// and the older branches become), `treeNext` (the words), `fallBack` (the checkout instead of the tree), `finish` and
// `shipFromCheckout` (the same in the checkout), `stopReasons` and `preflight` (the checks before a run) and `run` (the join).
// What a phase decides from data it has already read is a function of this file with plain inputs: `effectiveOf`,
// `notMergedReason`, `unmergedRefusal`, `treeNextWords`, `supersededNote`, `nextWords`, `hookRefused`, `handoffPlan` and
// `jsonData`.

import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import { Forge, firstLine } from "../forge/forge.ts";
import { Out } from "../output.ts";
import { baseFastForward } from "../git/fastforward.ts";
import type { FastForward } from "../git/fastforward.ts";
import { baseRef as gitBaseRef, showPath } from "../git/refs.ts";
import { branchVersion, versionAt } from "../housekeeping/branches.ts";
import { OwnTree } from "../owntree/owntree.ts";
import { worktreeOf } from "../checkout/leave.ts";
import { branchLeave, shipLeave } from "../task/shipsteps.ts";
import { recordChanged } from "../task/written.ts";
import { branchPr, branchPrState, forgeCacheRecord } from "./upgrade-forge.ts";
import { alteredJigFiles, branchCommits, canPutBack, changedOnBase, clean, commitList, retryCommand, shellWord, syncWords } from "./upgrade-accept.ts";
import type { Altered, BranchCommits, Tips } from "./upgrade-accept.ts";
import type { NetDeadline } from "../forge/net.ts";
import { freshBaseRef } from "../git/fresh.ts";
import { hashList } from "../git/hash.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { busyHolder } from "../owntree/lock.ts";
import { checkoutAgo } from "../checkout/taken.ts";
import { checkoutOccupants } from "../checkout/occupants.ts";
import { recordCheckout } from "../checkout/record.ts";
import { KEY_ROWS, isLocalOnlyKey } from "../config/registry.ts";
import { mentionsKey } from "../config/text.ts";
import { globalSource, manifestHeader } from "../storage/adapters.ts";
import { byteCompare } from "../storage/bytes.ts";
import { cfg } from "../storage/config.ts";
import { isSourceRoot } from "../storage/framework.ts";
import * as fsi from "../storage/install.ts";
import { cloneRoot } from "../storage/revision.ts";
import { requireReleasedSource, sourceReleased, sourceTakenVersion, versionCore, versionNewer } from "../version.ts";

// Kept here too for the modules that import them from the upgrade.
export { versionCore, versionNewer } from "../version.ts";
import { busyTtl } from "../verify/busy.ts";
import { Profiles, cfgWords, validName } from "../verify/profiles.ts";
import { adapterNamed } from "./adapters.ts";
import { behindBranches } from "./upgrade-branches.ts";
import type { Behind } from "./upgrade-branches.ts";
import { requireBundledSource } from "./bundled-source.ts";
import { handOver, handedOff, portLauncher } from "./handoff.ts";
import { versionToRecord, Installer, fallbackVersion, relpath, sourceDeclared } from "./init.ts";
import { CODEX_APPROVAL_STEP, applyHooks, connectedLine, hookLine, hookNote, hookRecords, mergeRecords, hiddenHooks, hooksStepAt, pasteStep, planHooks, writtenFiles } from "./hooks.ts";
import type { Hidden, HookOutcome } from "./hooks.ts";
import { manifestEntries, manifestPaths, writeManifest } from "./manifest.ts";
import { LINE_HINT, lineNotes, lineSteps, missingProjectLines } from "./project-lines.ts";
import type { MissingLines } from "./project-lines.ts";
import { sectionHash, sectionRead, sectionState, sectionWrite } from "./section.ts";
import { manifestSource, plainSource, sameDir, strictDeclared } from "./source.ts";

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
  /** Whether the report's reader is a terminal (`[ -t 1 ]`), for its terminal form; JIG_TERMINAL decides first. */
  readonly terminal?: boolean | undefined;
}

interface Flags {
  from: string | undefined;
  dryRun: boolean;
  unreleased: boolean;
  quiet: boolean;
  /** `--accept-commits <sha>`: the tip of the upgrade's branch whose commits a person accepted; set only when given. */
  accept?: string;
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
      case "--accept-commits": {
        const sha = args[++i] ?? "";
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new JigError("usage", "upgrade: --accept-commits requires the full commit id of the branch's tip, as the refusal prints it");
        f.accept = sha;
        break;
      }
      default:
        throw new JigError("usage", `upgrade: unknown argument: ${a}`);
    }
  }
  if (f.accept !== undefined && f.dryRun) throw new JigError("usage", "upgrade: --accept-commits cannot be combined with --dry-run, which looks at no branch");
  return f;
}

// --- versions ------------------------------------------------------------------------------------------------------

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

// --- small readers -------------------------------------------------------------------------------------------------

function cfgBool(ctx: JigCtx, key: string, fallback: string): boolean {
  return ["true", "yes", "1", "on"].includes(cfg(ctx, ctx.keys, key, fallback));
}

/** `manifest_header_get <key>`, "" when absent. */
function header(ctx: JigCtx, key: string): string {
  return manifestHeader(ctx, key) ?? "";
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

/** The bundle a copy-mode project runs (core/install/bundled-source.ts), 3 MB of JavaScript a whole-tree linter reaches. */
const BUNDLE = ".ai/scripts/jig.mjs";

/** Each linter or formatter whose configuration the project has, with the files and `package.json` key that configure it. */
const LINT_TOOLS: readonly { tool: string; files: readonly string[]; key?: string; where: string; why: string }[] = [
  {
    tool: "ESLint",
    files: [
      ...["js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `eslint.config.${e}`),
      ...["", ".js", ".cjs", ".json", ".yaml", ".yml"].map((e) => `.eslintrc${e}`),
    ],
    key: "eslintConfig",
    where: "`globalIgnores` or `ignores` in eslint.config, `ignorePatterns` in .eslintrc",
    why: "the bundle turns ESLint's rules off for itself, but a whole-tree `eslint .` still parses it",
  },
  {
    tool: "Prettier",
    files: [
      ...["", ".json", ".json5", ".yaml", ".yml", ".toml", ".js", ".cjs", ".mjs", ".ts", ".mts", ".cts"].map((e) => `.prettierrc${e}`),
      ...["js", "cjs", "mjs", "ts", "mts", "cts"].map((e) => `prettier.config.${e}`),
    ],
    key: "prettier",
    where: ".prettierignore",
    why: "Prettier has no in-file ignore for a whole file, and `prettier --check .` reports the bundle",
  },
  {
    tool: "Biome",
    files: ["biome.json", "biome.jsonc"],
    where: '`"!.ai/scripts/**"` in `files.includes` from Biome 2, `files.ignore` in Biome 1',
    why: "Biome skips a file over 1 MiB with a warning, which fails `--error-on-warnings`",
  },
];

/**
 * The steps for a project that gets the bundle for the first time: one per linter or formatter configured there, naming the
 * ignore to add (issue #903). Jig never edits a project's linter configuration.
 */
export function lintIgnoreSteps(root: string): string[] {
  let pkg: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fsi.readText(`${root}/package.json`) ?? "{}");
    if (parsed !== null && typeof parsed === "object") pkg = parsed as Record<string, unknown>;
  } catch {
    // An unreadable package.json configures nothing.
  }
  return LINT_TOOLS.filter((l) => l.files.some((f) => fsi.isFile(`${root}/${f}`)) || (l.key !== undefined && l.key in pkg)).map(
    (l) => `- Add \`.ai/scripts/**\` to ${l.tool}'s ignores (${l.where}). This upgrade places ${BUNDLE}, Jig's 3 MB bundle, and ${l.why}.`,
  );
}

/** `_upgrade_message`: the commit message of an upgrade. */
export function messageText(from: string, to: string, summary: string, steps: readonly string[], hooks: readonly string[] = []): string {
  const connected = hooks.length === 0 ? "" : `Hooks connected:\n${hooks.map((h) => `${h}\n`).join("")}To turn one off, remove its entry from that file; jig upgrade does not add it back.\n\n`;
  return `Upgrade Jig ${from === "" ? "unknown" : from} -> ${to}\n\n${summary}\n\n${connected}Manual steps:\n${steps.map((s) => `${s}\n`).join("")}\nUpgrading: https://jig.fapost.in/upgrading\n`;
}

/** The `Manual steps:` of a message `messageText` wrote, one `- ` step each, a step's further lines with it; none where it has none. */
export function messageSteps(message: string): string[] {
  const head = "\nManual steps:\n";
  const at = message.indexOf(head);
  if (at < 0) return [];
  const rest = message.slice(at + head.length);
  const end = rest.lastIndexOf("\nUpgrading: ");
  const steps: string[] = [];
  for (const line of (end < 0 ? "" : rest.slice(0, end)).split("\n")) {
    if (line.startsWith("- ")) steps.push(line);
    else if (steps.length > 0) steps[steps.length - 1] += `\n${line}`;
  }
  return steps.map((s) => s.replace(/\n+$/, ""));
}

/** The first `jig.version:` value of a manifest's text, "" for none. */
function manifestVersion(t: string): string {
  for (const l of t.split("\n")) {
    const m = /^jig\.version:[ \t\n\v\f\r]*(.*)$/.exec(l);
    if (m !== null) return m[1] as string;
  }
  return "";
}

/** `_upgrade_own_branch <branch> <label>`: `jig/upgrade-<label>` or `jig/upgrade-<label>-<n>`; the label is the version taken, its build included. */
function ownBranch(branch: string, label: string): boolean {
  const name = `${BRANCH_PREFIX}${label}`;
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

export interface Data {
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
  pushed: boolean;
  /** JIG_SHIP_URL: the pull request the run opened or found open. */
  url: string;
  merged: boolean;
  /** Where the run worked (tree|checkout), the framework paths the project ignores, and why it fell back. */
  path: string;
  ignored: string[];
  fellBack: string;
  notMergedCode: string;
  notMergedReason: string;
  /** What became of the base here after a merge (jig_base_fast_forward's outcome). */
  base: string;
  superseded: string[];
  /** Branches of open tasks still on an older Jig than `to`. */
  branches: Behind[];
  /** The hooks the run connected, kept or refused: every one it acted on (schemas/json.md, `jig upgrade`). */
  hooks: Array<{ runtime: string; hook: string; file: string; action: string }>;
}

function jq(s: string): string {
  return JSON.stringify(s);
}

function jqOrNull(s: string): string {
  return s === "" ? "null" : jq(s);
}

/** `_upgrade_json_data`: the run's data object (schemas/json.md, `jig upgrade`). */
export function jsonData(d: Data, branch: string): string {
  let o = `{"mode":${jq(d.mode)},"dry_run":${d.dry ? "true" : "false"},"from":${jqOrNull(d.from)},"to":${jqOrNull(d.to)},"outcome":${jqOrNull(d.outcome)}`;
  o += d.counts === undefined ? `,"files":null` : `,"files":{"placed":${d.counts[0]},"kept":${d.counts[1]},"removed":${d.counts[2]},"conflicts":${d.counts[3]}}`;
  if (d.commit !== "" || d.outcome === "staged") {
    o += `,"git":{"level":${jq(d.level)},"branch":${jqOrNull(branch)},"commit":${jqOrNull(d.commit)},"pushed":${d.pushed ? "true" : "false"},"pull_request":${jqOrNull(d.url)},"merged":${d.merged ? "true" : "false"}`;
    o += `,"level_key":${jqOrNull(d.levelKey)},"path":${jq(d.path)},"ignored":[${d.ignored.map(jq).join(",")}],"fell_back":${jqOrNull(d.fellBack)},"merge_by":${jqOrNull(d.mergeBy)}`;
    o += d.notMergedCode !== "" ? `,"not_merged":{"code":${jq(d.notMergedCode)},"reason":${jq(d.notMergedReason)}}` : `,"not_merged":null`;
    o += `,"base":${jqOrNull(d.base)},"superseded":[${d.superseded.map(jq).join(",")}]}`;
  } else {
    o += `,"git":null`;
  }
  o += `,"manual_steps":[${d.steps.map((s) => jq(s.startsWith("- ") ? s.slice(2) : s)).join(",")}]`;
  o += `,"would_stop":[${d.stops.map(jq).join(",")}]`;
  o += `,"hooks":[${d.hooks.map((h) => `{"runtime":${jq(h.runtime)},"hook":${jq(h.hook)},"file":${jq(h.file)},"action":${jq(h.action)}}`).join(",")}]`;
  const rows = d.branches.map(
    (b) =>
      `{"branch":${jq(b.branch)},"base":${jq(b.base)},"version":${jq(b.version)},"worktree":${b.worktree === null ? "null" : jq(b.worktree)},"conflicts":${b.conflicts === null ? "null" : `[${b.conflicts.map(jq).join(",")}]`}}`,
  );
  o += `,"branches":[${rows.join(",")}]}`;
  return o;
}

// --- what the phases decide from what they have read ----------------------------------------------------------------

/**
 * `_upgrade_effective`'s answer from the two settings: `agent.git` (an invalid value is `none`) and `upgrade.merge` (anything
 * but `agent` or `human` is `human`: a value Jig does not know merges nothing). Under `agent` the steps ship at `merge`
 * whatever `agent.git` says; under `human` they ship at `agent.git`, and the person merges.
 */
export function effectiveOf(agentGit: string, upgradeMerge: string): { level: string; key: string; by: string } {
  const level = ["none", "commit", "push", "pr", "merge"].includes(agentGit) ? agentGit : "none";
  const by = upgradeMerge === "agent" || upgradeMerge === "human" ? upgradeMerge : "human";
  return by === "agent" ? { level: "merge", key: "upgrade.merge", by } : { level, key: "agent.git", by };
}

/** The last `not merged: <why>` of what `shipMerge` said, "" when it said none. */
export function notMergedReason(said: string): string {
  const reasons = said
    .split("\n")
    .filter((l) => l.startsWith("not merged: "))
    .map((l) => l.slice("not merged: ".length));
  return reasons.length > 0 ? (reasons[reasons.length - 1] as string) : "";
}

/**
 * `_upgrade_refuse_unmerged`'s refusal for a second branch of an upgrade still waiting on `name`, from what the forge said of
 * that branch's pull request (`pr`): an open one is the upgrade done and waiting for its merge (`not-merged`, with its URL); a
 * merged or a closed one is named with its state; without an answer the refusal is the one it always was.
 */
export function unmergedRefusal(to: string, name: string, base: string, pr: { state: string; url: string } | undefined): JigError {
  const head = `upgrade: the upgrade to ${to} is already on branch ${name}, which has not been merged into ${base} yet`;
  if (pr?.state === "open") {
    return new JigError(
      "not-merged",
      `${head}; its pull request is open and waits for a merge: ${pr.url}. Merge it, then run \`jig upgrade --land\` to bring it here; or \`git checkout ${name}\` and run \`jig upgrade\` there to carry it on. Nothing was changed`,
    );
  }
  if (pr?.state === "merged") {
    return die(
      `upgrade: the upgrade to ${to} is already on branch ${name}, and the forge has merged its pull request (${pr.url}), but it has not been brought into ${base} here yet: run \`jig upgrade --land\`. Nothing was changed`,
    );
  }
  if (pr?.state === "closed") {
    return die(`${head}; its pull request was closed without a merge: ${pr.url}. Reopen and merge it, or \`git checkout ${name}\` and run \`jig upgrade\` there to carry it on. Nothing was changed`);
  }
  return die(`${head}. Merge it, or \`git checkout ${name}\` and run \`jig upgrade\` there to carry it on. Nothing was changed`);
}

/** What `_upgrade_tree_next` knows when it speaks: the outcome of the ship, and what the run and the checkout found. */
export interface TreeNextFacts {
  readonly state: "merged" | "not-merged" | "pushed";
  readonly base: string;
  /** The upgrade's branch and the pull request's URL ("" for none). */
  readonly branch: string;
  readonly url: string;
  /** Why the merge was not made ("" when `shipMerge` gave none), and what became of the base here (`Data.base`). */
  readonly notMergedReason: string;
  readonly baseOutcome: string;
  /** What `baseFastForward` did, when it ran. */
  readonly ff: FastForward | undefined;
  /** The checkout's branch ("" detached), the version it carries and the one the base carries: read only for a task branch. */
  readonly cur: string;
  readonly have: string | undefined;
  readonly now: string | undefined;
  readonly to: string;
  /** The command a repeat of this run takes, when it was given `--accept-commits`. */
  readonly retry?: string;
  /** The worktree that has the upgrade's branch checked out, this checkout included. */
  readonly openAt?: string;
}

/**
 * `_upgrade_tree_next`'s words: `before` what `superseded` says about the older branches, `after` the line about the branch the
 * checkout stands on. A merged run says where the base went and what the checkout stands on; any other, where the upgrade waits.
 */
export function treeNextWords(o: TreeNextFacts): { before: string[]; after: string[] } {
  const { base } = o;
  if (o.state === "merged") {
    const ff = o.ff;
    const before: string[] = [];
    switch (o.baseOutcome) {
      case "fast-forwarded":
        before.push(`upgrade: ${base} here moved to ${(ff?.to ?? "").slice(0, 12)}`);
        break;
      case "up-to-date":
        before.push(`upgrade: ${base} here is up to date`);
        break;
      case "blocked-by-changes":
        before.push(`next: your uncommitted changes stand in the way of moving ${base} here; commit or set them aside, then run \`jig refresh\``);
        break;
      case "verify-running":
        before.push(`next: ${base} here has not moved, because ${ff?.message ?? ""}; run \`jig refresh\` or \`jig upgrade --land\` when it has finished`);
        break;
      default:
        before.push(`next: ${base} here has not moved: ${ff !== undefined && ff.message !== "" ? ff.message : o.baseOutcome}; \`jig refresh\` or \`jig upgrade --land\` brings it`);
    }
    const after: string[] = [];
    const openAt = o.openAt ?? "";
    if (openAt !== "") {
      // `branchLeave` leaves a checked-out branch where it is, here and on origin.
      const where = o.cur === o.branch ? `this checkout stands on ${o.branch}, which is merged into ${base},` : `${o.branch} is merged into ${base} and is checked out in ${openAt},`;
      const first = o.cur === o.branch ? `\`git checkout ${base}\`` : "once that worktree has left it";
      after.push(`next: ${where} so Jig kept it, here and on origin; to remove it: ${first}, \`git branch -d ${o.branch}\`, \`git push origin --delete ${o.branch}\``);
    }
    if (o.cur !== "" && o.cur !== base && !(openAt !== "" && o.cur === o.branch)) {
      if (o.cur.startsWith(BRANCH_PREFIX)) {
        after.push(`next: ${o.cur} is an older upgrade branch and is no longer needed; \`git checkout ${base}\` when you are ready (nothing was switched for you)`);
      } else {
        const have = o.have ?? "";
        const now = o.now ?? "";
        if (have !== now) {
          after.push(`next: ${o.cur} is still on Jig ${have !== "" ? have : "unknown"}; it takes Jig ${now !== "" ? now : o.to} when you next merge ${base} into it (\`git merge ${base}\`)`);
        }
      }
    }
    return { before, after };
  }
  const url = o.url !== "" ? ` (${o.url})` : "";
  if (o.state === "not-merged") {
    if (o.notMergedReason !== "") {
      return {
        before: [
          `next: ${o.branch} is on origin and its pull request is open${url}; Jig did not merge it (${o.notMergedReason}). Run \`${o.retry ?? "jig upgrade"}\` again to carry it on, or merge it yourself and run \`jig upgrade --land\``,
        ],
        after: [],
      };
    }
    return { before: [`next: this upgrade is on branch ${o.branch}${url}; once it is merged into ${base}, run \`jig upgrade --land\` to bring it here`], after: [] };
  }
  return { before: [`next: this upgrade is pushed on branch ${o.branch}; the pull request is yours; once it is merged into ${base}, run \`jig upgrade --land\``], after: [] };
}

/**
 * `_upgrade_superseded`'s note for one upgrade branch `b` of an older version, found `where` ("here", "origin" or "here,
 * origin"): the base now has `to`, so the branch is named and never deleted or closed here.
 */
export function supersededNote(b: string, where: string, base: string, to: string): string {
  return `note: ${b} (${where}) is superseded: ${base} now has Jig ${to}, which carries what it had; it is no longer needed; housekeeping deletes it, and closes its pull request at agent.git pr or above, when only Jig's commits are on it, and otherwise leaves it to you`;
}

/** What `_upgrade_next` knows in the checkout: the branch, whether it merged, where the checkout went back to, where it started. */
export interface NextFacts {
  readonly branch: string;
  readonly base: string;
  readonly merged: boolean;
  /** Where this checkout went back to after a merge it made (`JIG_SHIP_BACK_ON`) and after the push (`_UPGRADE_BACK_ON`). */
  readonly shipBackOn: string;
  readonly backOn: string;
  /** The branch the run started on. */
  readonly prev: string;
}

/** `_upgrade_next`'s words: where the person stands now, and the way back. None for a run that made no branch. */
export function nextWords(o: NextFacts): string[] {
  if (o.branch === "") return [];
  const words: string[] = [];
  if (o.merged) {
    if (o.shipBackOn !== "") {
      if (o.prev !== "" && o.prev !== o.shipBackOn && o.prev !== o.branch) {
        words.push(`next: to go back to what you were doing: \`git checkout ${o.prev}\`, then \`git merge ${o.base}\` to bring the upgrade into it`);
      }
      return words;
    }
    words.push(`next: this upgrade is merged into ${o.base}; merge that into the branches still in progress`);
  } else {
    words.push(`next: this upgrade is on branch ${o.branch}; once it is merged into ${o.base}, merge that into the branches still in progress`);
    if (o.backOn !== "") {
      words.push(`next: to change the upgrade before it is merged: \`git checkout ${o.branch}\``);
      return words;
    }
  }
  if (o.prev !== "" && o.prev !== o.branch) words.push(`next: to go back to what you were doing: \`git checkout ${o.prev}\``);
  return words;
}

/**
 * Whether a refused commit in Jig's tree is the project's pre-commit hook (`core.hooksPath` set, or a
 * `hooks/pre-commit` git can start), which usually needs what the project installed and the tree has none of: the run is then
 * redone in the checkout. Otherwise git's own refusal stands (`commit-refused`).
 */
export function hookRefused(hooksPath: string, hookRuns: boolean): boolean {
  return hooksPath !== "" || hookRuns;
}

/** What `run()` knows when it asks whether to give the run to the source's own jig. */
export interface HandoffFacts {
  /** The version this jig is, the one the source declares, and the source's directory. */
  readonly running: string;
  readonly to: string;
  readonly source: string;
  /** Whether another jig handed this run over already (`JIG_UPGRADE_HANDED_OFF`). */
  readonly handed: boolean;
  /** The source's launcher, undefined for a source without the port. */
  readonly launcher: string | undefined;
  readonly quiet: boolean;
  readonly unreleased: boolean;
  readonly json: boolean;
  /** The sha of `--accept-commits`. */
  readonly accept?: string;
}

/**
 * `_upgrade_handoff`: a run whose code is older than its source gives the whole run to the source's own port, the arguments in
 * the order bash passes them (`upgrade --from <source> [--quiet] [--unreleased] [--json]`); one already handed over is refused,
 * and so is a source without a port (a Jig 0.51.2, bash only), since carrying the run on in the older code is what the
 * hand-off exists to prevent. A source that is not newer is not handed anything.
 */
export function handoffPlan(o: HandoffFacts): { kind: "none" } | { kind: "refuse"; message: string } | { kind: "hand"; line: string; args: string[]; launcher: string } {
  if (!versionNewer(o.to, o.running)) return { kind: "none" };
  if (o.handed) {
    return { kind: "refuse", message: `upgrade: this jig is ${o.running} and ${o.source} holds ${o.to}; nothing was changed. Run \`jig self-update\`, then \`jig upgrade\`` };
  }
  if (o.launcher === undefined) {
    return {
      kind: "refuse",
      message: `upgrade: this jig is ${o.running} and ${o.source} holds ${o.to}, which has no TypeScript port to hand the upgrade to; nothing was changed. Run that source's own jig: \`bash ${o.source}/scripts/jig upgrade --from ${o.source}\``,
    };
  }
  const args = ["upgrade", "--from", o.source];
  if (o.quiet) args.push("--quiet");
  if (o.unreleased) args.push("--unreleased");
  if (o.accept !== undefined) args.push("--accept-commits", o.accept);
  if (o.json) args.push("--json");
  return { kind: "hand", line: `upgrade: this jig is ${o.running}; handing the upgrade to ${o.to} from ${o.source}`, args, launcher: o.launcher };
}

// --- the run -------------------------------------------------------------------------------------------------------

interface Tally {
  placed: number;
  kept: number;
  removed: number;
  conflict: number;
  reconciled: number;
}

export class Upgrade {
  /** The project the run reads and writes: the checkout, or Jig's tree while the run works there (`_upgrade_swap_project`). */
  ctx: JigCtx;
  readonly io: UpgradeIo;
  readonly quiet: boolean;
  readonly unreleased: boolean;
  /** `--accept-commits`: the tip a person accepted, and the `--from` the run was started with (its repeats name it). */
  readonly accept: string | undefined;
  from: string | undefined;
  /** Skip the checks of a real run (`upgradePending`, which asks on every `status` and `verify`). */
  readonly skipPreflight: boolean;
  prof: Profiles;
  readonly deadline: NetDeadline = { at: undefined };
  deleteRoots: string[] = [];
  /** The branch the run works on (empty for none), the one it started on, and whether it cut the branch. */
  branch = "";
  prev = "";
  created = false;
  section: { action: string; record: string } = { action: "", record: "" };
  /** What the hooks step decided (`doHooks`): the outcomes, the manifest's records after them, the files written, and which need the person. */
  hooks: { outcomes: HookOutcome[]; records: Map<string, string>; files: string[]; malformed: HookOutcome[]; connected: HookOutcome[] } = {
    outcomes: [],
    records: new Map(),
    files: [],
    malformed: [],
    connected: [],
  };

  // A run in Jig's own tree (`_UPGRADE_MAIN`, `_UPGRADE_TREE`, ...): the checkout it was started in, the tree and what
  // holds it, whether the run ended before the install (a repeat carried on), whether the commit in the tree was refused
  // by the project's pre-commit hook and the install is redone in the checkout, and the branch name the commit cuts.
  main = "";
  tree = "";
  ot: OwnTree | undefined = undefined;
  done = false;
  redo = false;
  name = "";
  /** The level every step that leaves the machine ships at (`_UPGRADE_EFF_LEVEL`). */
  effLevel = "";
  /** `_UPGRADE_BACK_ON`: where this checkout went back to after the push; `JIG_SHIP_BACK_ON`: after a merge it made. */
  backOn = "";
  shipBackOn = "";
  /** What `jig_base_fast_forward` did to the base after a merge. */
  ff: FastForward | undefined = undefined;
  readonly d: Data = {
    mode: "",
    dry: false,
    from: "",
    to: "",
    outcome: "",
    counts: undefined,
    level: "",
    levelKey: "",
    mergeBy: "",
    commit: "",
    steps: [],
    stops: [],
    pushed: false,
    url: "",
    merged: false,
    path: "checkout",
    ignored: [],
    fellBack: "",
    notMergedCode: "",
    notMergedReason: "",
    base: "",
    superseded: [],
    branches: [],
    hooks: [],
  };

  /** The report's two forms (output.sh): `out.terminal` groups the replacements and gives each line its level word. */
  readonly out: Out;
  /** At a terminal, the "<verb> <rel>" lines of replace and already-placed, said once, grouped, before the summary. */
  private grouped: string[] = [];
  /** `--json`: a run handed to the source's own jig asks it for the envelope too. */
  readonly json: boolean;

  constructor(
    ctx: JigCtx,
    io: UpgradeIo,
    f: {
      quiet: boolean;
      unreleased: boolean;
      skipPreflight: boolean;
      terminal?: boolean | undefined;
      json?: boolean | undefined;
      accept?: string | undefined;
      from?: string | undefined;
    },
  ) {
    this.ctx = ctx;
    this.io = io;
    this.json = f.json === true;
    // A reader that filters the plain lines (upgradePending, the self-check) gets the plain form whatever was asked.
    this.out = new Out(f.terminal === undefined ? { ...ctx.env, JIG_TERMINAL: "0" } : ctx.env, f.terminal === true);
    this.quiet = f.quiet;
    this.unreleased = f.unreleased;
    this.accept = f.accept;
    this.from = f.from;
    this.skipPreflight = f.skipPreflight;
    this.prof = new Profiles(ctx, (m) => io.err(`jig: warning: ${m}\n`));
  }

  /** `_upgrade_swap_project <dir>`: the run's project is <dir> from here, and what was read of the other is forgotten. */
  swap(root: string): void {
    this.ctx = { ...this.ctx, root };
    this.lacked = undefined;
    this.prof = new Profiles(this.ctx, (m) => this.io.err(`jig: warning: ${m}\n`));
  }

  /** The tree and the lock of a run in Jig's tree, given back; safe to call again (`ot_close`). */
  async closeTree(): Promise<void> {
    if (this.ot !== undefined) await this.ot.close();
  }

  // --- the report (the plain form) ---

  /** `_upgrade_out`. */
  say(line: string): void {
    if (!this.quiet) this.io.out(`${line}\n`);
  }

  /**
   * `_upgrade_line <level> <verb> <rel>`: one per-path line. Plain: "<verb> <rel>". Terminal: replace and already-placed
   * are kept for the grouped line; any other verb is a status line, `warn` for what was kept, `ok` for the rest.
   */
  line(verb: string, rel: string): void {
    if (this.quiet) return;
    if (!this.out.terminal) {
      this.say(`${verb} ${rel}`);
      return;
    }
    if (verb === "replace" || verb === "already-placed") this.grouped.push(`${verb} ${rel}`);
    else this.io.out(this.out.status(verb.startsWith("keep-") ? "warn" : "ok", `${verb} ${rel}`));
  }

  /** `_upgrade_line_note`: the explanation under the line above it. Plain: indented by two. Terminal: a `note:` detail. */
  lineNote(t: string): void {
    if (this.quiet) return;
    if (this.out.terminal) this.io.out(this.out.detail("note", t));
    else this.say(`  ${t}`);
  }

  /** `_upgrade_note <level> <text> [<hint>]`: a remark about the whole run, and its hint. */
  note(t: string, hint = "", level = "warn"): void {
    if (this.quiet) return;
    if (this.out.terminal) {
      this.io.out(this.out.status(level, t));
      if (hint !== "") this.io.out(this.out.detail("hint", hint));
      return;
    }
    this.say(t);
    if (hint !== "") this.say(`hint: ${hint}`);
  }

  /**
   * `_upgrade_flush`: at a terminal, the kept replacements and reconciliations, one line per verb, each path counted
   * under its first two directories (or its one, or itself), the count left out where it is one.
   */
  flush(): void {
    if (this.grouped.length === 0) return;
    for (const verb of ["replace", "already-placed"]) {
      const order: string[] = [];
      const count = new Map<string, number>();
      let total = 0;
      for (const l of this.grouped) {
        const sp = l.indexOf(" ");
        if (l.slice(0, sp) !== verb) continue;
        const rel = l.slice(sp + 1);
        const part = rel.split("/");
        const a = part.length > 2 ? `${part[0]}/${part[1]}` : part.length === 2 ? (part[0] as string) : rel;
        if (!count.has(a)) order.push(a);
        count.set(a, (count.get(a) ?? 0) + 1);
        total++;
      }
      if (total === 0) continue;
      const areas = order.map((a) => ((count.get(a) as number) > 1 ? `${a} (${count.get(a)})` : a));
      this.io.out(this.out.group("ok", `${verb} ${total} file(s)`, areas));
    }
    this.grouped = [];
  }

  warn(msg: string): void {
    this.io.err(`jig: warning: ${msg}\n`);
  }

  summaryText(t: Tally, state: string): string {
    let l = `jig upgrade: ${t.placed} placed, ${t.kept} kept`;
    if (t.removed !== 0) l += `, ${t.removed} removed`;
    return `${l}, ${t.conflict} conflict(s); manifest ${state}`;
  }

  /** `_upgrade_summary`: the summary line; at a terminal the grouped replacements first. */
  summary(t: Tally, state: string): void {
    if (this.quiet) return;
    if (this.out.terminal) {
      this.flush();
      this.io.out(this.out.summary(this.summaryText(t, state)));
      return;
    }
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

  /** `upgrade_source`, as core/install/source.ts finds it for this project. */
  plainSource(selfRoot: string | undefined): string | undefined {
    return plainSource(this.ctx, selfRoot);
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
   * starts the project's installed dispatcher for it; the port runs the same dry run in this process, as that dispatcher
   * would find itself: through its links, physically. In link mode `.ai/scripts` leads to the checkout the project is
   * linked to, which is then the source a plain `jig upgrade` reads, whatever the manifest records; in copy mode it is
   * the project's own `.ai`, no source root, and the source is the recorded one.
   */
  async selfCheck(dry: boolean): Promise<number> {
    if (dry) return 0;
    const dispatcher = `${this.ctx.root}/.ai/scripts/jig`;
    if (!fsi.isFile(dispatcher)) return 0;
    let selfRoot: string | undefined;
    try {
      selfRoot = paths.resolve(fsi.realPath(dispatcher), "..", "..");
    } catch {
      selfRoot = undefined;
    }
    const words = ["upgrade", "--dry-run", ...(this.unreleased ? ["--unreleased"] : [])];
    let captured = "";
    const io: UpgradeIo = { out: (t) => (captured += t), err: () => undefined };
    try {
      await recordCheckout(this.ctx, words);
      const child = new Upgrade(this.ctx, io, { quiet: false, unreleased: this.unreleased, skipPreflight: false });
      await child.run({ from: undefined, dryRun: true, unreleased: this.unreleased, quiet: false }, this.ctx.root, selfRoot);
    } catch {
      this.note("could not confirm this install is complete; run `jig doctor`");
      return 2;
    }
    const pending = nonEmptyLines(captured).filter((l) => /^(install|link|replace) /.test(l));
    if (pending.length === 0) return 0;
    this.note(`${pending.length} item(s) still not installed; run \`jig upgrade\` again`, "", "fail");
    // Indented as every note under a report line is; at a terminal, under the `fail` line's text.
    const indent = this.out.terminal ? "      " : "  ";
    this.say(pending.map((l) => `${indent}${l}`).join("\n"));
    return 1;
  }

  // --- the checks before a real run ---

  /**
   * The open branches still on an older Jig than this run's `to`, named after the run; none is changed (`jig upgrade
   * --branches` does that). Conflicts are looked for against the base when it already carries `to`, else against the commit
   * this run made, and not at all in a dry run that made none. Read in the checkout (`ctx`), never in Jig's tree the run
   * may have worked in and removed: the task records and the worktrees are the checkout's.
   */
  async branchesBehind(ctx: JigCtx): Promise<void> {
    const to = this.d.to;
    if (to === "") return;
    const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
    const bref = await gitBaseRef(ctx, base);
    const bv = bref === "" ? "" : await versionAt(ctx, bref);
    const carries = bv !== "" && !versionNewer(versionCore(to), versionCore(bv));
    const against = carries ? bref : this.d.commit;
    const list = await behindBranches(ctx, to, against);
    this.d.branches = list;
    if (list.length === 0) return;
    this.say(`branches on an older Jig than ${to}: ${list.length}`);
    for (const b of list) {
      const wt = b.worktree === null ? "" : ` worktree ${b.worktree}`;
      const may = b.conflicts !== null && b.conflicts.length > 0 ? ` may conflict: ${b.conflicts.join(", ")}` : "";
      this.say(`  ${b.branch} ${b.version}${wt}${may}`);
    }
    this.say(
      carries
        ? `next: \`jig upgrade --branches\` merges ${base} into each of them (one commit each, nothing pushed)`
        : `next: once ${base} carries Jig ${to}, \`jig upgrade --branches\` merges it into each of them (one commit each, nothing pushed)`,
    );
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
    if (where !== "tree" && !ownBranch(cur, (await sourceTakenVersion(this.ctx, source)) ?? to)) {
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
      // A task parked at the staging branch is counted too: the upgrade would take the checkout off its branch all the same.
      for (const { name } of await checkoutOccupants(this.ctx, "", new Set())) {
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
    const eff = effectiveOf(cfg(this.ctx, this.ctx.keys, "agent.git", "none"), cfg(this.ctx, this.ctx.keys, "upgrade.merge", "agent"));
    this.d.mergeBy = eff.by;
    this.effLevel = eff.level;
    this.d.levelKey = eff.key;
    return eff;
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
    return freshBaseRef(this.ctx, base, "upgrade", (t) => this.io.err(t));
  }

  /**
   * The upgrade branches here, and the names given as `remote`, of the release <to> that are not of <label>'s family: another
   * build of the same release, whose pull request may still wait.
   */
  async otherBuilds(to: string, label: string, remote: readonly string[]): Promise<string[]> {
    const core = versionCore(to);
    const refs = nonEmptyLines((await this.git(["for-each-ref", "--format=%(refname:short)", "refs/heads/jig/upgrade-*"])).out);
    const out: string[] = [];
    for (const b of [...refs, ...remote]) {
      if (out.includes(b) || b === `${BRANCH_PREFIX}${label}` || ownBranch(b, label)) continue;
      if (branchVersion(b) === core) out.push(b);
    }
    return out;
  }

  /** `_upgrade_open_branch <to> <label>`: put the run on a branch of its own, cut from the base. */
  async openBranch(to: string, label: string): Promise<void> {
    this.prev = await this.currentBranch();
    if (this.prev === "") this.prev = (await this.git(["rev-parse", "--short", "HEAD"])).out.replace(/\n$/, "");
    if (ownBranch(this.prev, label)) {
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
    const based = shown.code === 0 ? manifestVersion(shown.out) : "";
    let name = `${BRANCH_PREFIX}${label}`;
    let n = 2;
    while ((await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code === 0) {
      if (based !== label && (await this.git(["merge-base", "--is-ancestor", `refs/heads/${name}`, start])).code !== 0) {
        await this.refuseUnmerged(to, name, base);
      }
      name = `${BRANCH_PREFIX}${label}-${n}`;
      n++;
    }
    // One upgrade waits per release: another build's branch of the same release, unmerged, is the same refusal as a repeat's.
    if (based !== label) {
      for (const other of await this.otherBuilds(to, label, [])) {
        if ((await this.git(["merge-base", "--is-ancestor", `refs/heads/${other}`, start])).code !== 0) await this.refuseUnmerged(to, other, base);
      }
    }
    const co = await git(this.ctx, this.ctx.root, ["checkout", "-q", "-b", name, start]);
    if (co.stderr.length > 0) this.io.err(text(co.stderr));
    if (co.code !== 0) throw die(`upgrade: could not create branch ${name} from ${base}; nothing was changed`);
    this.branch = name;
    this.created = true;
    this.say(`upgrade: working on branch ${name}, cut from ${base}`);
  }

  /**
   * `_upgrade_refuse_unmerged <to> <branch> <base>`: refuse a second branch for an upgrade still waiting on <branch>. The
   * forge is asked here, once; what it said decides the words (`unmergedRefusal`).
   */
  async refuseUnmerged(to: string, name: string, base: string): Promise<never> {
    throw unmergedRefusal(to, name, base, await branchPr(this.ctx, base, name));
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
      for (const s of adapter.stageAgents(adir)) {
        const dest = `${stage}/${s.rel}`;
        fsi.makeDirs(dest.slice(0, dest.lastIndexOf("/")));
        fsi.copyFile(s.copyOf as string, dest, true);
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

  /** The settings files git hides: asked of the run's tree, judged in the checkout the command was run in. Never written. */
  hiddenHooks(): Promise<Hidden> {
    return hiddenHooks(this.ctx, this.adapters(), { sessionHook: false, records: hookRecords(this.ctx), connect: false, root: this.tree === "" ? this.ctx.root : this.main });
  }

  /**
   * The hooks of the runtimes (adr-20261221-jig-connects-its-hooks-into-the-runtime-config): check-on-edit connected into each
   * runtime's own file unless it is there, was removed by the person (the manifest's record), or is the person's. A dry run
   * says the same and writes nothing; a file Jig cannot edit is a refusal named in the output and the manual steps, never a failure.
   * `changes`: the run leaves something to merge, and with it the command a hidden hook's line names; null: it never commits.
   * `coming`: the version a dry run would place, so that its line speaks of the code after the run.
   */
  doHooks(dry: boolean, hidden?: Hidden, changes: boolean | null = false, coming?: string): void {
    const prior = hookRecords(this.ctx);
    const planned = planHooks(this.ctx.root, this.adapters(), { sessionHook: false, records: prior, hidden });
    const outcomes = dry ? planned : applyHooks(this.ctx.root, planned);
    this.hooks = {
      outcomes,
      records: dry ? new Map(prior) : mergeRecords(prior, outcomes),
      files: dry ? [] : writtenFiles(outcomes),
      // A hidden file is one copy's business: nothing of it goes into a commit everybody reads.
      malformed: outcomes.filter((o) => o.action === "keep-malformed" && o.hidden !== true),
      connected: outcomes.filter((o) => o.action === "install" || o.action === "replace"),
    };
    const way = hooksStepAt(this.ctx.root, header(this.ctx, "jig.mode") === "link", fallbackVersion(this.ctx), coming);
    for (const o of outcomes) {
      const line = hookLine(o);
      if (line === undefined) continue;
      this.line(o.action, line.slice(o.action.length + 1));
      const note = hookNote(o, { merged: changes !== null && (changes || this.hooks.connected.length > 0), step: true, way });
      if (note !== undefined && note !== "") this.lineNote(note);
    }
    this.d.hooks = outcomes.filter((o) => o.action !== "nothing").map((o) => ({ runtime: o.entry.runtime, hook: o.entry.hook, file: o.entry.file, action: o.action }));
  }

  /** The hooks' outcomes counted in a tally, as the section's are. */
  countHooks(t: Tally): void {
    for (const o of this.hooks.outcomes) {
      switch (o.action) {
        case "install":
        case "replace":
          t.placed++;
          break;
        case "already-placed":
          t.kept++;
          t.reconciled++;
          break;
        case "keep-modified":
        case "keep-removed":
        case "keep-ignored":
        case "keep-malformed":
          t.kept++;
          break;
        case "keep-conflict":
          t.conflict++;
          break;
      }
    }
  }

  // --- link mode ---

  /** `_upgrade_link`: every framework-owned item of the current config linked as `jig init --link` links it. */
  async link(source: string, profiles: readonly string[], adapters: readonly string[], dry: boolean): Promise<void> {
    const ins = new Installer(this.ctx);
    const t: Tally = { placed: 0, kept: 0, removed: 0, conflict: 0, reconciled: 0 };
    /** `.ai/scripts` is what the project runs: while it leads elsewhere, the source's version is not the project's. */
    let scriptsElsewhere = false;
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
    scriptsElsewhere = ins.t.conflict > 0;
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
      for (const s of adapter.stageAgents(adir)) one(s.copyOf as string, `${root}/${s.rel}`);
    }
    t.placed = ins.t.created;
    t.kept = ins.t.kept;
    t.conflict = ins.t.conflict;

    await this.doSection(source, dry);
    this.countSection(t);
    this.doHooks(dry, await this.hiddenHooks(), null, dry ? declaredOrRunning(this.ctx, source) : undefined);
    this.countHooks(t);

    let recordSource = "";
    if (await this.recordsSource(source, t.placed)) recordSource = source;
    else if (t.reconciled !== 0) {
      recordSource = manifestSource(this.ctx);
      if (recordSource === "") recordSource = header(this.ctx, "jig.source");
    }
    const declared = recordSource === "" ? "" : declaredOrRunning(this.ctx, recordSource);
    // Only where the offered source is recorded: a header rewritten for the recorded one keeps following that checkout.
    const version = recordSource === source ? versionToRecord(header(this.ctx, "jig.version"), declared, scriptsElsewhere ? 1 : 0) : declared;
    const kept = version !== declared;
    // `to` is what the manifest holds after the run, which records nothing where nothing came from the source.
    this.d.to = (recordSource === "" ? header(this.ctx, "jig.version") : version) || this.d.to;
    const keptLine = (): void => {
      if (!kept) return;
      const again = retryCommand("", this.from, false);
      this.say(`version: the manifest still says ${version}: .ai/scripts is not a link into ${source}; move it away and run \`${again}\` again`);
    };

    if (dry) {
      this.summary(t, "unchanged (dry run)");
      keptLine();
      return;
    }
    if (recordSource !== "") {
      writeManifest(this.ctx, { version, source: recordSource, adapters: csv(adapters), mode: "link", section: this.section.record, hooks: [...this.hooks.records] }, []);
      this.summary(t, "updated");
      if (recordSource !== source) this.keptSourceNote(source, "link");
    } else {
      this.summary(t, "unchanged");
      this.keptSourceNote(source, "link");
    }
    keptLine();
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
  /** This run places the bundle into a project that had none (a project before 1.0.0): set by `install` before it places anything. */
  bundleArrives = false;
  /** The exit status of the source's own jig, when the run was handed to it (`_upgrade_handoff`); undefined otherwise. */
  handedOffStatus: number | undefined = undefined;

  private lacked: MissingLines | undefined = undefined;

  /**
   * The template lines the project lacks, asked of git once per project root. None in the dry run `upgradePending` counts,
   * which asks git nothing about them.
   */
  async lackedLines(): Promise<MissingLines> {
    if (this.skipPreflight) return { ignore: [], attributes: [] };
    this.lacked ??= await missingProjectLines(this.ctx, { adapters: this.adapters(), link: this.d.mode === "link" });
    return this.lacked;
  }

  /** At the end of a real run: the lines the project lacks, and one hint for them all. */
  async linesNote(dry: boolean): Promise<void> {
    if (dry) return;
    const notes = lineNotes(await this.lackedLines());
    for (const [i, n] of notes.entries()) this.note(n, i === notes.length - 1 ? LINE_HINT : "");
  }

  /** `_upgrade_manual_steps <from> <to>`: the steps a person still takes by hand, one `- ` line each. */
  async manualSteps(from: string): Promise<string[]> {
    // A Codex hook runs only once the person approves it; a file Jig did not edit is theirs to change.
    const hookSteps = [...(this.hooks.connected.some((o) => o.entry.runtime === "codex") ? [CODEX_APPROVAL_STEP] : []), ...this.hooks.malformed.map(pasteStep)];
    const lint = [...(this.bundleArrives ? lintIgnoreSteps(this.ctx.root) : []), ...hookSteps, ...lineSteps(await this.lackedLines())];
    if (!versionLt(from.split("+")[0] as string, "0.16.0")) return lint;
    const steps: string[] = [...lint];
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
  async install(source: string, dry: boolean, toVersion: string, toLabel: string, inTree0: boolean): Promise<void> {
    let inTree = inTree0;
    let profiles = this.stack(source, "No framework file was placed");
    let adapters = this.adapters();
    let from = header(this.ctx, "jig.version");
    this.d.mode = "copy";
    this.d.dry = dry;
    this.d.from = from;
    this.d.to = toLabel;

    const tmp = bashTempDir(this.ctx.env);
    const newStage = (): string => {
      const d = fsi.makeTempDir(`${tmp.replace(/\/$/, "")}/jig-upgrade-stage.`);
      if (d === undefined) throw die("upgrade: cannot create a temporary directory");
      return d;
    };
    let stage = newStage();
    const entries: string[] = [];
    const t: Tally = { placed: 0, kept: 0, removed: 0, conflict: 0, reconciled: 0 };
    try {
      let union = this.stageUnion(source, stage, profiles, adapters);
      if (inTree) {
        // A path the project gitignores could not travel in a commit made in Jig's tree: such a run works in the checkout.
        // The settings file a hook would be connected into is as much a part of the commit as a framework file.
        const hookFiles = writtenFiles(planHooks(this.ctx.root, this.adapters(), { sessionHook: false, records: hookRecords(this.ctx), hidden: await this.hiddenHooks() }));
        const ig = await this.git(["check-ignore", "--stdin"], { input: [...union, ...hookFiles].map((p) => `${p}\n`).join("") });
        const ignored = nonEmptyLines(ig.out);
        if (ignored.length > 0 && dry) {
          inTree = false;
          this.d.stops = [];
          this.say("note: a real upgrade would work in your checkout, not in Jig's tree: this project's .gitignore ignores framework files it places");
          if (!this.skipPreflight) await this.preflight(source, true, "checkout");
        } else if (ignored.length > 0) {
          await this.fallBack(source, toVersion, toLabel, "gitignored", ignored);
          inTree = false;
          profiles = this.stack(source, "No framework file was placed");
          adapters = this.adapters();
          from = header(this.ctx, "jig.version");
          this.d.from = from;
          fsi.removeTree(stage);
          stage = newStage();
          union = this.stageUnion(source, stage, profiles, adapters);
        }
      }
      this.bundleArrives = union.includes(BUNDLE) && !fsi.exists(`${this.ctx.root}/${BUNDLE}`);
      for (const row of await this.hashTable(union, stage)) {
        const e = this.processPath(row, stage, dry, t);
        if (e !== undefined) entries.push(e);
      }
    } finally {
      fsi.removeTree(stage);
    }

    await this.doSection(source, dry);
    this.countSection(t);
    this.doHooks(dry, await this.hiddenHooks(), from !== toLabel || t.placed + t.removed + t.reconciled > 0, dry ? declaredOrRunning(this.ctx, source) : undefined);
    this.countHooks(t);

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
      writeManifest(this.ctx, { version, source, adapters: csv(adapters), mode: "copy", section: this.section.record, hooks: [...this.hooks.records] }, entries);
      state = "updated";
    }
    this.summary(t, state);
    if (state !== "updated") this.keptSourceNote(source, "copy");
    if (inTree) {
      await this.finishTree(from, toLabel, this.summaryText(t, state));
      return;
    }
    await this.finish(from, toLabel, this.summaryText(t, state));
  }

  /** `_upgrade_stage_change`: what this run changed and nothing else. */
  async stageChange(): Promise<void> {
    if ((await this.git(["add", "-u"])).code !== 0) throw die("upgrade: git add failed");
    const ours = new Set([...manifestPaths(this.ctx.root), ".ai/manifest", "AGENTS.md", ...this.hooks.files].filter((p) => p !== ""));
    const untracked = nonEmptyLines((await this.git(["ls-files", "--others", "--exclude-standard"])).out).filter((p) => ours.has(p));
    if (untracked.length === 0) return;
    // One git for them all (a process each was most of an install's time on Windows); when it refuses, one at a time,
    // so the refusal names the path.
    if ((await this.git(["add", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: `${untracked.join("\0")}\0` })).code === 0) return;
    for (const p of untracked) {
      if ((await this.git(["add", "--", p])).code !== 0) throw die(`upgrade: git add failed: ${p}`);
    }
  }

  async staged(): Promise<string[]> {
    return nonEmptyLines((await this.git(["diff", "--cached", "--name-only"])).out);
  }

  /** `_upgrade_next`: where the person stands now, and the way back, in words. */
  next(): void {
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    for (const l of nextWords({ branch: this.branch, base, merged: this.d.merged, shipBackOn: this.shipBackOn, backOn: this.backOn, prev: this.prev })) this.say(l);
  }

  /** A Forge for the steps that leave the machine; one per run, so what a ship checked carries to its push and merge. */
  private shipForgeOf: Forge | undefined = undefined;
  shipForge(): Forge {
    if (this.shipForgeOf === undefined) this.shipForgeOf = new Forge(this.ctx, this.deadline, (t) => this.io.err(t));
    return this.shipForgeOf;
  }

  /** What a ship step prints goes to stdout as bash's printf does, whatever `--quiet` says. */
  private readonly shipOut = (t: string): void => this.io.out(t);

  /**
   * `jig_ship_pr`'s title and body from a message file: its first line, and the rest in a temporary file
   * (`jig-ship-body.XXXXXX`) the caller removes.
   */
  prTitleBody(msg: string): { title: string; body: string } {
    const t = fsi.readText(msg) ?? "";
    const nl = t.indexOf("\n");
    const title = nl < 0 ? t : t.slice(0, nl);
    const tmp = bashTempDir(this.ctx.env);
    const body = fsi.makeTempFile(`${tmp.replace(/\/$/, "")}/jig-ship-body.`);
    if (body === undefined) throw die("upgrade: cannot create a temporary file");
    fsi.writeFile(body, nl < 0 ? "" : t.slice(nl + 1));
    return { title, body };
  }

  /** `_upgrade_record_pr <base>`: the pull request this run opened, or found open, into the forge cache as open. */
  async recordPr(base: string, sha = ""): Promise<void> {
    let url = this.d.url;
    if (url === "") return;
    if (!url.includes("/pull/") && !url.includes("/merge_requests/")) url = "";
    const r = sha !== "" ? { code: 0, out: sha } : await this.git(["rev-parse", "--verify", "--quiet", `refs/heads/${this.branch}`]);
    await forgeCacheRecord(this.ctx, this.branch, base, "open", r.code === 0 ? r.out.replace(/\n$/, "") : "", url);
  }

  /**
   * `_upgrade_step_back <base>`: once the upgrade's branch is on origin and Jig did not merge it, put this checkout back
   * where the run started (the base, when it started on the upgrade's own branch). A linked worktree is never moved.
   */
  async stepBack(base: string): Promise<void> {
    if (this.branch === "") return;
    if ((await this.currentBranch()) !== this.branch) return;
    if (!paths.same(cloneRoot(this.ctx.root), this.ctx.root)) return;
    let to = this.prev;
    if (to === "" || to === this.branch) to = base;
    if ((await this.git(["checkout", "-q", to])).code === 0) {
      this.backOn = to;
      this.say(`upgrade: back on ${to}; the upgrade waits on branch ${this.branch}`);
    } else {
      this.say(`upgrade: could not switch back to ${to}; you are on ${this.branch}`);
    }
  }

  /** The push, pull request and merge of `_upgrade_finish` in the checkout, at <level>. */
  async shipFromCheckout(level: string, msg: string): Promise<void> {
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    const forge = this.shipForge();
    await forge.shipRequireCommits("upgrade", this.branch, base, (n) => gitBaseRef(this.ctx, n));
    await forge.shipAccount("upgrade", level);
    await forge.shipPush("upgrade", this.branch, this.shipOut);
    this.d.pushed = true;
    if (level === "push") {
      await this.stepBack(base);
      this.next();
      return;
    }
    const tb = this.prTitleBody(msg);
    try {
      this.d.url = await forge.shipPr("upgrade", this.branch, base, tb.title, tb.body, this.shipOut);
    } finally {
      fsi.removeForce(tb.body);
    }
    // `upgrade.merge: human` never merges, on any path.
    if (level === "merge" && this.d.url !== "" && this.d.mergeBy !== "human") {
      const sha = (await this.git(["rev-parse", "HEAD"])).out.replace(/\n$/, "");
      const a = await forge.shipMerge("upgrade", this.d.url, sha, "any", this.shipOut);
      this.d.merged = a.merged;
      // A merged upgrade leaves no branch behind (adr-20261007-a-merged-branch-leaves-with-its-work).
      if (a.merged) this.shipBackOn = await shipLeave(this.ctx, forge, "upgrade", this.branch, base, sha, this.shipOut);
    }
    if (!this.d.merged) {
      await this.recordPr(base);
      await this.stepBack(base);
    }
    this.next();
  }

  /** `_upgrade_finish <from> <to> <summary>`: the self-check, then one commit as far as `agent.git` allows. */
  async finish(from: string, to: string, summary: string): Promise<void> {
    const raw = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
    const level = ["none", "commit", "push", "pr", "merge"].includes(raw) ? raw : "none";
    const rc = await this.selfCheck(false);
    this.configNote(false);
    await this.linesNote(false);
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
    fsi.writeFile(msg, messageText(from, to, summary, steps, this.hooks.connected.map(connectedLine)));
    this.d.steps = steps;
    if (level === "none") {
      this.d.outcome = "staged";
      this.say(`upgrade: the change is staged; commit it with \`git commit -F ${rel}\``);
      this.next();
      return;
    }
    const bad = (await this.staged()).filter((p) => p.startsWith(".ai/workspace/") || p.startsWith(".ai/runtime/"));
    if (bad.length > 0) throw die(`upgrade: staged changes under .ai/workspace/ or .ai/runtime/ are not shippable:\n${bad.join("\n")}`);
    // `git commit -F <msg> >/dev/null`: what a hook or git says on stderr reaches the reader.
    const committed = await git(this.ctx, this.ctx.root, ["commit", "-F", msg]);
    if (committed.stderr.length > 0) this.io.err(text(committed.stderr));
    if (committed.code !== 0) throw die("upgrade: git commit failed");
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
    await this.shipFromCheckout(level, msg);
  }

  // --- the upgrade in Jig's own tree ---
  //
  // Where the project has a first commit, works on a branch per task, has an origin, and the upgrade is to be pushed,
  // the run builds the upgrade in Jig's own tree (`<git-common-dir>/jig/tree`, the one a write uses) and never touches
  // the person's checkout. It takes the clone's lock and the tree, leaves no write record and claims no revision; the
  // branch is cut only at the commit; the tree and the lock go before the wait for CI.

  /** `jig_agent_git`, read raw (an invalid value is what it is). */
  private agentGitRaw(): string {
    return cfg(this.ctx, this.ctx.keys, "agent.git", "none");
  }

  /** `_upgrade_tree_fall_back` and `_upgrade_hook_fall_back`: give the tree and the lock back, say why, go on in the checkout. */
  async fallBack(source: string, to: string, label: string, why: "gitignored" | "pre-commit-hook", ignored: readonly string[]): Promise<void> {
    await this.closeTree();
    this.swap(this.main);
    this.tree = "";
    this.d.path = "checkout";
    this.d.ignored = [...ignored];
    this.d.fellBack = why;
    if (why === "gitignored") {
      this.say(
        `note: this project's .gitignore ignores framework files the upgrade places (${ignored.join(" ").split(" ").join(", ")}), so a commit made in Jig's tree could not carry them; the upgrade works in your checkout instead`,
      );
    } else {
      this.say(
        "note: the project's pre-commit hook refused the commit in Jig's tree, which has none of the project's installed dependencies; the upgrade works in your checkout instead, where it has them",
      );
    }
    await this.preflight(source, false, "checkout");
    await this.openBranch(to, label);
  }

  /**
   * `_upgrade_tree_begin <to> <label>`: the clone's lock, a fresh base, the branch name this version takes, and the tree
   * standing detached at the base, the run's project from here. A repeat of an upgrade already on a branch of its own
   * ends here (`done`).
   */
  async treeBegin(to: string, label: string): Promise<void> {
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    this.main = this.ctx.root;
    this.prev = await this.currentBranch();
    if (this.prev === "") {
      const r = await this.git(["rev-parse", "--short", "HEAD"]);
      this.prev = r.code === 0 ? r.out.replace(/\n$/, "") : "";
    }
    const ot = new OwnTree(this.ctx, (t) => this.io.err(t));
    this.ot = ot;
    await ot.lockAndSweep("upgrade");

    await ot.forge.fetchBranches("upgrade", [base]);
    let start: string;
    if ((await this.git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}^{commit}`])).code === 0) start = `refs/remotes/origin/${base}`;
    else if ((await this.git(["rev-parse", "--verify", "--quiet", `refs/heads/${base}^{commit}`])).code === 0) start = `refs/heads/${base}`;
    else throw die(`upgrade: no branch ${base} here or on origin to cut the upgrade from; set git.base_branch to your main branch. Nothing was changed`);
    const based = manifestVersion((await showPath(this.ctx, start, ".ai/manifest")) ?? "");
    // Merged already, its branch perhaps gone: a repeat of the command is answered before any branch is looked for.
    if (this.accept !== undefined && based === label) {
      Object.assign(this.d, { mode: "copy", from: based, to: label, outcome: "nothing-to-do" });
      this.done = true;
      this.say(`upgrade: ${base} already has Jig ${label}; there is nothing to accept`);
      return;
    }

    // What origin holds under this version's names decides the free name too: a second clone upgrading while the
    // first one's pull request waits must not cut the same name. Without an answer, the refs this clone has.
    await ot.forge.originAccount("upgrade", "read");
    const ls = await ot.forge.gitOrigin(["ls-remote", "--heads", "origin", `refs/heads/${BRANCH_PREFIX}${versionCore(to)}*`]);
    const headsKnown = ls.code === 0;
    if (this.accept !== undefined && !headsKnown) {
      throw die("upgrade: origin did not answer, so what it holds of the upgrade's branch cannot be compared with what was accepted; nothing was changed");
    }
    const shas = new Map(
      (headsKnown ? ls.stdout.split("\n") : [])
        .map((l) => /^([0-9a-f]*)[ \t\n\v\f\r]*refs\/heads\/(.*)$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[2] as string, m[1] as string]),
    );
    const heads = [...shas.keys()];
    const origin = headsKnown ? shas : undefined;
    // One upgrade waits per release: another build's branch of the same release, here or on origin, is judged as a same-name one.
    for (const other of await this.otherBuilds(to, label, heads)) {
      const here = (await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${other}`])).code === 0;
      if (await this.judgeBranch(to, label, other, here, base, based, start, ot, origin)) return;
    }
    let name = `${BRANCH_PREFIX}${label}`;
    let n = 2;
    for (;;) {
      const here = (await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code === 0;
      const there = headsKnown ? heads.includes(name) : (await this.git(["show-ref", "--verify", "--quiet", `refs/remotes/origin/${name}`])).code === 0;
      if (!here && !there) break;
      if (await this.judgeBranch(to, label, name, here, base, based, start, ot, origin)) return;
      name = `${BRANCH_PREFIX}${label}-${n}`;
      n++;
    }
    this.name = name;
    if (this.accept !== undefined) throw die(`upgrade: no upgrade branch of ${label} waits to be merged, so there is nothing to accept; run \`jig upgrade\` without --accept-commits. Nothing was changed`);

    await ot.treeAdd(start, "");
    this.tree = ot.tree;
    if (!fsi.isFile(`${this.tree}/.ai/manifest`)) throw die(`upgrade: ${base} holds no Jig install (.ai/manifest), so there is nothing to upgrade there; nothing was changed`);
    this.swap(this.tree);
    this.d.path = "tree";
  }

  /**
   * Judge an upgrade branch of this release found here (`here`) or only on origin: read it in when only origin has it,
   * and when it is not in the base yet hand it to `unmerged()`. True when the run was answered there.
   */
  async judgeBranch(
    to: string,
    label: string,
    name: string,
    here: boolean,
    base: string,
    based: string,
    start: string,
    ot: OwnTree,
    origin: ReadonlyMap<string, string> | undefined,
  ): Promise<boolean> {
    let ref = `refs/heads/${name}`;
    if (!here) {
      const f = await ot.forge.gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`]);
      if (f.code !== 0) {
        throw die(`upgrade: origin holds ${name} and it could not be fetched, so whether it is this upgrade's cannot be told; check the remote, then run \`jig upgrade\` again. Nothing was changed`);
      }
      ref = `refs/remotes/origin/${name}`;
    }
    if (based === label || (await this.git(["merge-base", "--is-ancestor", ref, start])).code === 0) return false;
    await this.unmerged(to, label, name, base, based, ref, origin === undefined ? undefined : (origin.get(name) ?? ""));
    return true;
  }

  /**
   * `_upgrade_unmerged <to> <label> <branch> <base> <based> <ref>`: an upgrade to this version already waits on <branch>,
   * unmerged. Under `upgrade.merge: human` the refusal it always was; under `agent` the run carries it on — push, pull
   * request, CI and merge — the commit `judgeTips` lets through.
   */
  async unmerged(to: string, label: string, name: string, base: string, based: string, ref: string, originTip: string | undefined): Promise<void> {
    if (this.d.mergeBy !== "agent") await this.refuseUnmerged(to, name, base);
    this.d.path = "tree";
    this.d.ignored = [];
    this.d.fellBack = "";
    this.done = true;
    this.d.mode = "copy";
    this.d.dry = false;
    this.d.from = based;
    this.d.to = label;
    this.d.level = this.effLevel;
    const tip = await this.judgeTips(name, base, label, ref, originTip);
    if ((await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code !== 0) {
      if ((await this.git(["branch", "-q", name, ref])).code !== 0) throw die(`upgrade: could not make ${name} here from origin's; nothing was changed`);
    }
    this.say(`upgrade: the upgrade to ${to} is already on branch ${name}; carrying it on`);
    this.branch = name;
    this.d.outcome = "upgraded";
    this.d.commit = tip.sha;
    const dir = `${this.ctx.root}/.ai/runtime/upgrade`;
    const msg = `${dir}/message`;
    try {
      fsi.makeDirs(dir);
    } catch {
      throw die(`upgrade: cannot create ${dir}`);
    }
    // The pull request is the upgrade's: its words are Jig's commit's, not those of what was added after it.
    const log = await this.git(["log", "-1", "--format=%B", tip.jig !== "" ? tip.jig : tip.sha]);
    try {
      fsi.writeFile(msg, log.out);
    } catch {
      throw die(`upgrade: cannot write ${msg}`);
    }
    if (log.code !== 0) throw die(`upgrade: cannot write ${msg}`);
    // The steps the first run listed, the hooks' among them, are in Jig's commit: none are worked out again here.
    this.d.steps = tip.jig === "" ? [] : messageSteps(log.out);
    // Nothing here needs the tree, so nothing is held while CI is waited for.
    await this.closeTree();
    await this.shipBranch(base, msg, tip.sha);
  }

  /**
   * The commit of <name> this run may send, judged before anything is written: the tips here and on origin are the same (or
   * there is no branch here), and what Jig did not write on it goes only as far as the person's own `agent.git: merge` or
   * their `--accept-commits <tip>` says. `originTip` is what origin's `ls-remote` said: "" for no branch, undefined for no answer.
   */
  async judgeTips(name: string, base: string, label: string, ref: string, originTip: string | undefined): Promise<{ sha: string; jig: string }> {
    const bref = await gitBaseRef(this.ctx, base);
    const local = ref === `refs/heads/${name}`;
    const here = await this.commitAt(ref);
    let tips: Tips | undefined;
    let theirs = "";
    if (local && originTip !== undefined && originTip !== here) {
      if (originTip === "") {
        // Jig's own commit whose push failed is only here, and goes on as it did; so does a branch `agent.git: merge` covers.
        if (this.accept !== undefined) tips = "local-only";
      } else {
        const f = await (this.ot?.forge ?? this.shipForge()).gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`]);
        if (f.code !== 0) throw die(`upgrade: origin's ${name} could not be fetched, so it cannot be compared with the one here; nothing was changed`);
        theirs = originTip;
        const ancestor = async (x: string, y: string): Promise<boolean> => (await this.git(["merge-base", "--is-ancestor", x, y])).code === 0;
        tips = (await ancestor(here, theirs)) ? "behind" : (await ancestor(theirs, here)) ? "ahead" : "diverged";
      }
    }
    const commits = await branchCommits(this.ctx, bref, theirs === "" ? [here] : [here, theirs], label);
    const ours = commits.foreign.length === 0 && commits.jig !== "";
    const refuse = async (why: string, o: { sha?: string; check?: readonly string[]; sync?: string; code?: "branch-has-other-commits" | "branch-diverged" }): Promise<never> =>
      this.refuseCommits(name, base, commits, why, o);
    if (tips !== undefined) {
      const wanted = tips === "behind" ? theirs : tips === "diverged" ? "" : here;
      return refuse("", {
        sha: wanted,
        // Joining two tips that hold Jig's files differently ends in a refusal: then no command to join them is named.
        check: tips === "diverged" ? [here, theirs] : [wanted],
        sync: syncWords(tips, name, await worktreeOf(this.ctx, name)),
        code: ours ? "branch-diverged" : "branch-has-other-commits",
      });
    }
    // Nobody said which of two disagreeing commits of Jig's is to be merged, at any `agent.git` and with nothing shown.
    if (this.accept === undefined && commits.jigs.length > 1 && (await alteredJigFiles(this.ctx, commits.jigs, here)) !== undefined) return refuse("", { sha: here });
    if (this.accept === undefined) {
      if (!ours && this.agentGitRaw() !== "merge") {
        const sync = local && originTip === "" ? syncWords("local-only", name, await worktreeOf(this.ctx, name)) : "";
        return refuse("", { sha: here, sync });
      }
    } else {
      if (this.accept !== here) return refuse(`${name} is at ${here}, not at ${this.accept} which you accepted`, { sha: here });
      if (commits.jig === "" || (await alteredJigFiles(this.ctx, commits.jigs, here)) !== undefined) return refuse("", { sha: here });
      const pr = await branchPrState(this.ctx, base, name);
      if (pr === undefined) {
        throw new JigError("forge-unavailable", `upgrade: the forge could not say whether the pull request of ${name} is closed or merged, so nothing was sent; run the command again once it answers`);
      }
      if (pr?.state === "closed") throw die(`upgrade: the pull request of ${name} was closed without a merge: ${pr.url}; reopening it is yours to decide. Nothing was sent`);
      if (pr?.state === "merged") throw die(`upgrade: the pull request of ${name} is already merged: ${pr.url}; run \`jig upgrade --land\` to bring it here. Nothing was sent`);
      if (commits.foreign.length > 0) this.say(`upgrade: carrying ${commits.foreign.length} commit(s) Jig did not write, as accepted:\n${commitList(commits.foreign)}`);
    }
    if (commits.again.length > 0) this.say(`upgrade: the branch also carries a later run of Jig:\n${commitList(commits.again)}`);
    return { sha: here, jig: commits.jig };
  }

  /** The commit <ref> names. A run that cannot read it stops: an empty id in a push would delete the branch. */
  async commitAt(ref: string): Promise<string> {
    const r = await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const sha = r.out.replace(/\n$/, "");
    if (r.code !== 0 || sha === "") throw die(`upgrade: git could not read ${ref}; nothing was sent`);
    return sha;
  }

  /**
   * The refusal of a branch that carries what Jig did not write, or whose tips differ: every such commit, what the person has
   * to do first, and the command that accepts them — none where Jig's own files are changed (`check`: the commits asked).
   */
  async refuseCommits(
    name: string,
    base: string,
    commits: BranchCommits,
    why: string,
    o: { sha?: string; check?: readonly string[]; sync?: string; code?: "branch-has-other-commits" | "branch-diverged" },
  ): Promise<never> {
    const code = o.code ?? "branch-has-other-commits";
    const sha = o.sha ?? "";
    // Of tips that parted (`check`: here, then origin's), each is held to the commits of Jig's it contains before the other's.
    let altered: Altered | undefined;
    let tip = "";
    const check = o.check ?? (sha === "" ? [] : [sha]);
    for (const at of check) {
      if (at === "" || commits.jig === "") continue;
      const found = await alteredJigFiles(this.ctx, commits.jigs, at);
      if (found === undefined || (altered !== undefined && found.absent)) continue;
      altered = found;
      tip = at;
      if (!found.absent) break;
    }
    const repeat = retryCommand("", this.from, this.unreleased);
    // A sha that is not the tip, on a branch with nothing to accept: the flag does not apply.
    if (why !== "" && commits.foreign.length === 0 && altered === undefined && commits.jig !== "") {
      throw new JigError("usage", `upgrade: ${why}; nothing on it needs accepting, so run \`${repeat}\`. Nothing was sent`);
    }
    const url = (await branchPr(this.ctx, base, name))?.url ?? "";
    const headline =
      code === "branch-diverged"
        ? `upgrade: ${name} here and on origin differ, so nothing was sent`
        : `upgrade: ${name} carries commits Jig did not write, so Jig does not push or merge it for you; nothing was sent`;
    const lines = [url === "" ? headline : `${headline}; its pull request: ${url}`];
    if (why !== "") lines.push(why);
    if (commits.foreign.length > 0) lines.push(commitList(commits.foreign));
    if (commits.again.length > 0) lines.push(`Later runs of Jig on it:\n${commitList(commits.again)}`);
    // No command to join the tips where the joined branch would be refused.
    if (o.sync !== undefined && o.sync !== "" && !(sha === "" && altered !== undefined)) lines.push(`${o.sync}.`);
    if (commits.jig === "") lines.push("It holds no commit of Jig's upgrade to this version, so what it changed of Jig's files cannot be told: review and merge it yourself.");
    else if (altered?.absent === true) {
      const where = tip === check[0] ? "on origin" : "here";
      const { commit, files } = altered;
      lines.push(`Jig's commit ${commit.sha.slice(0, 12)} "${commit.subject}" is only ${where} and holds ${files.map(clean).join(", ")} otherwise, so the two cannot be joined: keep one of them, and review and merge it yourself.`);
    } else if (altered !== undefined) lines.push(await this.alteredWords(name, base, commits, altered, tip, check.length > 1));
    else if (code === "branch-diverged") lines.push(`Then run \`${repeat}\` again.`);
    else if (sha === "") lines.push(`Then run \`${repeat}\` again: it lists the commits and the command that accepts them.`);
    else {
      const again = retryCommand(sha, this.from, this.unreleased);
      lines.push(`Whether they go in is a person's decision. To accept exactly these (${name} at ${sha.slice(0, 12)}):\n  ${again}\nOtherwise review and merge the branch yourself, or move those commits to another branch and run \`${repeat}\` again.`);
    }
    throw new JigError(code, lines.join("\n"));
  }

  /** What a person can do about Jig's files that the branch holds otherwise than a commit of Jig's. */
  async alteredWords(name: string, base: string, commits: BranchCommits, altered: Altered, tip: string, parted: boolean): Promise<string> {
    const { commit, files } = altered;
    const bref = await gitBaseRef(this.ctx, base);
    const theirs = await changedOnBase(this.ctx, bref, commit.sha, tip, files);
    const rest = files.filter((f) => !theirs.includes(f));
    const list = (l: readonly string[]): string => l.map(clean).join(", ");
    const words = [`It changes Jig's own files, which cannot be accepted: ${list(files)}.`];
    if (theirs.length > 0) words.push(`${base} changed ${list(theirs)} after Jig cut its commit, and the branch took that in: keep it, and review and merge the branch or its pull request yourself.`);
    if (rest.length === 0) return words.join(" ");
    const short = commit.sha.slice(0, 12);
    const them = rest.length === 1 ? "it" : "them";
    const back = !parted && theirs.length === 0 && (await canPutBack(this.ctx, bref, commits.jig, commits.jigs, altered));
    if (commits.jigs.length === 1) {
      words.push(back ? `Put them back as ${short} has them, or review and merge the branch yourself.` : "Review and merge the branch yourself.");
    } else {
      const command = `put ${them} back with \`git checkout ${short} -- ${rest.map((f) => shellWord(clean(f))).join(" ")}\` on ${name}, commit and push, or `;
      words.push(`Jig's commit ${short} "${commit.subject}" holds ${list(rest)} otherwise than the branch does: ${back ? command : ""}review and merge the branch yourself.`);
    }
    return words.join(" ");
  }

  /**
   * `_upgrade_finish_tree <from> <to> <summary>`: the self-check, one commit on a branch cut for it, and the ship. When
   * the project's pre-commit hook refused the commit it sets `redo`: the caller redoes the run in the checkout.
   */
  async finishTree(from: string, to: string, summary: string): Promise<void> {
    const base = cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
    const rc = await this.selfCheck(false);
    // Said by the run that ends, before it leaves the tree: a run redone in the checkout says them there.
    const notes = async (): Promise<void> => {
      this.configNote(false);
      await this.linesNote(false);
    };
    this.d.level = this.effLevel;
    if (rc !== 0) {
      await notes();
      this.d.outcome = "incomplete";
      this.say("upgrade: not committed, because the install is not complete; run `jig upgrade` again");
      return;
    }
    await this.stageChange();
    if ((await this.staged()).length === 0) {
      await notes();
      this.d.outcome = "nothing-to-do";
      this.say("upgrade: nothing changed");
      this.swap(this.main);
      if (this.prev !== "" && this.prev !== base) {
        this.say(`next: ${base} already has this version; if ${this.prev} still asks for an upgrade, bring it in with \`git merge ${base}\``);
      }
      return;
    }

    const dir = `${this.main}/.ai/runtime/upgrade`;
    const msg = `${dir}/message`;
    try {
      fsi.makeDirs(dir);
    } catch {
      throw die(`upgrade: cannot create ${dir}`);
    }
    const steps = await this.manualSteps(from);
    fsi.writeFile(msg, messageText(from, to, summary, steps, this.hooks.connected.map(connectedLine)));
    this.d.steps = steps;
    const bad = (await this.staged()).filter((p) => p.startsWith(".ai/workspace/") || p.startsWith(".ai/runtime/"));
    if (bad.length > 0) throw die(`upgrade: staged changes under .ai/workspace/ or .ai/runtime/ are not shippable:\n${bad.join("\n")}`);

    const name = this.name;
    // The commit is made detached, and the branch is cut at it: a refusal leaves no branch to take back.
    const c = await git(this.ctx, this.ctx.root, ["commit", "-q", "-F", msg]);
    if (c.code !== 0) {
      // A pre-commit hook usually needs what the project installed, and Jig's tree has none of it: the checkout has.
      const hooksPath = (await this.git(["config", "--get", "core.hooksPath"])).out.replace(/\n$/, "");
      const hook = (await this.git(["rev-parse", "--git-path", "hooks/pre-commit"])).out.replace(/\n$/, "");
      const hookAbs = hook === "" ? "" : paths.isAbsolute(hook) ? hook : paths.join(this.ctx.root, hook);
      if (hookRefused(hooksPath, hookAbs !== "" && fsi.gitRunsHook(hookAbs))) {
        this.redo = true;
        return;
      }
      await notes();
      this.d.outcome = "incomplete";
      throw new JigError(
        "commit-refused",
        `upgrade: not committed: git refused the commit in Jig's tree: ${firstLine(text(c.stdout) + text(c.stderr))}; nothing was left behind, and the checkout was not touched`,
      );
    }
    const b = await git(this.ctx, this.ctx.root, ["branch", name, "HEAD"]);
    if (b.code !== 0) throw die(`upgrade: committed, but could not cut branch ${name} at the commit: ${(text(b.stdout) + text(b.stderr)).replace(/\n+$/, "")}`);
    this.say(`upgrade: working on branch ${name}, cut from ${base}`);
    this.branch = name;
    this.created = true;
    this.d.outcome = "upgraded";
    this.d.commit = (await this.git(["rev-parse", "HEAD"])).out.replace(/\n$/, "");
    this.io.out(`committed ${(await this.git(["rev-parse", "--short", "HEAD"])).out.replace(/\n$/, "")}\n`);
    await notes();
    this.swap(this.main);
    await this.shipBranch(base, msg);
  }

  /**
   * `_upgrade_ship_branch <base> <message-file>`: push the upgrade's branch, open its pull request, give the tree and the
   * lock back, and — when this run merges — wait for CI and merge. Run in the checkout: refs are shared, and a forge CLI
   * finds its repository from there.
   */
  async shipBranch(base: string, msg: string, judged?: string): Promise<void> {
    const level = this.effLevel;
    // The commit that was judged is what is pushed, checked and merged: the branch may gain one while the run goes on.
    const sha = judged ?? (await this.commitAt(`refs/heads/${this.branch}`));
    this.say(`upgrade: shipping at ${level} (${this.d.levelKey})`);
    const forge = this.shipForge();
    await forge.shipRequireCommits("upgrade", this.branch, base, (n) => gitBaseRef(this.ctx, n));
    await forge.shipAccount("upgrade", level);
    await forge.shipPush("upgrade", this.branch, this.shipOut, sha);
    this.d.pushed = true;
    if (level === "push") {
      await this.closeTree();
      await this.treeNext("pushed", base);
      return;
    }
    const tb = this.prTitleBody(msg);
    try {
      this.d.url = await forge.shipPr("upgrade", this.branch, base, tb.title, tb.body, this.shipOut);
    } finally {
      fsi.removeForce(tb.body);
    }
    const url = this.d.url;
    await this.recordPr(base, sha);
    // The tree and the lock go now, not after the wait for CI.
    await this.closeTree();
    if (this.d.mergeBy === "agent" && url !== "") {
      let said = "";
      const a = await forge.shipMerge("upgrade", url, sha, "any", (t) => {
        said += t;
      });
      this.io.out(said);
      this.d.merged = a.merged;
      if (!a.merged) {
        this.d.notMergedCode = a.code;
        this.d.notMergedReason = notMergedReason(said);
      }
    }
    if (this.d.merged) {
      await this.recordMerged(base, sha, url);
      await branchLeave(this.ctx, forge, "upgrade", this.branch, sha, this.shipOut);
      await this.moveBase(base, forge);
      // The branch went and the base moved: what a program caches on the clone's revision is read again.
      recordChanged(this.ctx, (t) => this.io.err(t));
      await this.treeNext("merged", base);
    } else {
      await this.treeNext("not-merged", base);
    }
  }

  /** `_upgrade_record_merged <base> <sha> <url>`: the merge this run made, into the forge cache. */
  async recordMerged(base: string, sha: string, url0: string): Promise<void> {
    const url = url0.includes("/pull/") || url0.includes("/merge_requests/") ? url0 : "";
    await forgeCacheRecord(this.ctx, this.branch, base, "merged", sha, url);
  }

  /**
   * `_upgrade_move_base <base>`: bring the base here up to origin's (jig_base_fast_forward), never under a `jig verify`
   * running in a checkout that stands on it.
   */
  async moveBase(base: string, forge: Forge): Promise<void> {
    await forge.fetchBranches("upgrade", [base]);
    const cur = await this.currentBranch();
    if (cur === base && this.verifyHere() !== undefined) {
      this.ff = { outcome: "verify-running", from: "", to: "", message: `\`jig verify\` is running in this checkout, which stands on ${base}`, where: "" };
    } else {
      this.ff = await baseFastForward(this.ctx, base);
    }
    this.d.base = this.ff.outcome;
  }

  /**
   * `_upgrade_superseded <to> <base>`: the upgrade branches of an older version that the merge of <to> overtook, here or
   * on origin. Named, never deleted or closed.
   */
  async superseded(to: string, base: string): Promise<void> {
    const baseRef = await gitBaseRef(this.ctx, base);
    const refs = nonEmptyLines((await this.git(["for-each-ref", "--format=%(refname)", "refs/heads/jig/upgrade-*", "refs/remotes/origin/jig/upgrade-*"])).out);
    const seen: Array<{ b: string; where: string }> = [];
    for (const ref of refs) {
      let b: string;
      let where: string;
      if (ref.startsWith("refs/heads/")) {
        b = ref.slice("refs/heads/".length);
        where = "here";
      } else if (ref.startsWith("refs/remotes/origin/")) {
        b = ref.slice("refs/remotes/origin/".length);
        where = "origin";
      } else continue;
      if (b === this.branch) continue;
      const v = branchVersion(b);
      if (v === "") continue;
      if (!versionLt(versionCore(v), versionCore(to))) continue;
      // Merged is history, not superseded.
      if (baseRef !== "" && (await this.git(["merge-base", "--is-ancestor", ref, baseRef])).code === 0) continue;
      const had = seen.find((x) => x.b === b);
      if (had !== undefined) had.where = `${had.where}, ${where}`;
      else seen.push({ b, where });
    }
    this.d.superseded = [];
    for (const { b, where } of seen) {
      this.d.superseded.push(b);
      this.say(supersededNote(b, where, base, to));
    }
  }

  /** `_upgrade_tree_next <merged|not-merged|pushed> <base>`: where things stand after a run in the tree, in words. */
  async treeNext(state: "merged" | "not-merged" | "pushed", base: string): Promise<void> {
    const cur = await this.currentBranch();
    // The versions are read only for a task branch the checkout stands on after a merge.
    const reads = state === "merged" && cur !== "" && cur !== base && !cur.startsWith(BRANCH_PREFIX);
    const have = reads ? await versionAt(this.ctx, "HEAD") : undefined;
    const now = reads ? await versionAt(this.ctx, `refs/heads/${base}`) : undefined;
    const words = treeNextWords({
      state,
      base,
      branch: this.branch,
      url: this.d.url,
      notMergedReason: this.d.notMergedReason,
      baseOutcome: this.d.base,
      ff: this.ff,
      cur,
      have,
      now,
      to: this.d.to,
      ...(this.accept === undefined ? {} : { retry: retryCommand(this.accept, this.from, this.unreleased) }),
      ...(state === "merged" ? { openAt: await worktreeOf(this.ctx, this.branch) } : {}),
    });
    for (const l of words.before) this.say(l);
    if (state === "merged") await this.superseded(versionCore(this.d.to), base);
    for (const l of words.after) this.say(l);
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
      this.from = d;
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
      if (known !== undefined) roots.push(known.skillsDir, known.agentsDir);
    }
    this.deleteRoots = [".ai", ...roots];

    const profiles = this.stack(source, "Nothing was changed");
    const adapters = this.adapters();

    if (header(this.ctx, "jig.mode") === "link") {
      if (this.accept !== undefined) throw new JigError("usage", "upgrade: --accept-commits does not apply in link mode, where an upgrade is on no branch. Nothing was changed");
      if (!fsi.symlinksWork(bashTempDir(this.ctx.env))) {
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
      await this.linesNote(f.dryRun);
      return;
    }

    requireBundledSource("upgrade", source);
    await requireReleasedSource(this.ctx, "upgrade", source, f.unreleased);
    const running = fallbackVersion(this.ctx);
    if (!f.dryRun) {
      const to = declaredOrRunning(this.ctx, source);
      // The whole run goes to the source's own port (core/install/handoff.ts). A source without one is a Jig 0.51.2,
      // bash only: carrying the run on here, as the older code, is what the hand-off exists to prevent.
      const launcher = portLauncher(source);
      const plan = handoffPlan({
        running,
        to,
        source,
        handed: handedOff(this.ctx.env),
        launcher,
        quiet: f.quiet,
        unreleased: f.unreleased,
        json: this.json,
        ...(this.accept === undefined ? {} : { accept: this.accept }),
      });
      if (plan.kind === "refuse") throw die(plan.message);
      if (plan.kind === "hand") {
        this.say(plan.line);
        this.handedOffStatus = await handOver(plan.launcher, plan.args, this.ctx.root, this.ctx.env, running);
        return;
      }
      const lvl = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
      if (!["none", "commit", "push", "pr", "merge"].includes(lvl)) throw die(`upgrade: invalid agent.git: ${lvl} (expected none|commit|push|pr|merge); nothing was changed`);
    }
    const inTree = await this.useTree();
    // A flag that does not apply is refused, never dropped: the run without it would build another upgrade.
    if (this.accept !== undefined && this.d.mergeBy !== "agent") {
      throw new JigError("usage", "upgrade: --accept-commits does not apply under upgrade.merge: human, where Jig merges nothing: merge the pull request yourself. Nothing was changed");
    }
    if (this.accept !== undefined && !inTree) {
      throw new JigError(
        "usage",
        "upgrade: --accept-commits applies to an upgrade branch carried from Jig's own tree, and this run works in this checkout (no origin, no first commit, or git.branch_per_task: false). Nothing was changed",
      );
    }
    if (!this.skipPreflight) await this.preflight(source, f.dryRun, inTree ? "tree" : "checkout");
    const toVersion = declaredOrRunning(this.ctx, source);
    const toLabel = (await sourceTakenVersion(this.ctx, source)) ?? toVersion;
    if (!f.dryRun) {
      if (inTree) {
        this.d.to = toLabel;
        await this.treeBegin(toVersion, toLabel);
        if (this.done) return;
      } else {
        await this.openBranch(toVersion, toLabel);
      }
    }
    await this.install(source, f.dryRun, toVersion, toLabel, inTree);
    if (this.redo) {
      // Not an error: the commit could not be made in Jig's tree, and the checkout is where the project's dependencies are.
      await this.fallBack(source, toVersion, toLabel, "pre-commit-hook", []);
      this.redo = false;
      await this.install(source, f.dryRun, toVersion, toLabel, false);
    }
  }
}

/** The checkout the running jig belongs to: two levels above its `scripts/lib`, as `jig_source_root` reads it. */
function selfRootOf(ctx: JigCtx): string | undefined {
  return ctx.lib === undefined ? undefined : paths.resolve(ctx.lib, "..", "..");
}

/**
 * `jig upgrade <args>` (`--json` taken off): the run, its text through `io`. Returns the data object of `--json` (one
 * line, no newline), or, when the run was handed to the source's own jig, that jig's exit status: it has said everything,
 * the envelope of `--json` included. A refusal is thrown.
 */
export async function cmdUpgrade(opts: UpgradeOpts, f: Flags): Promise<string | { readonly handedOff: number }> {
  const u = new Upgrade(opts.ctx, opts.io, { quiet: f.quiet, unreleased: f.unreleased, skipPreflight: false, terminal: opts.terminal === true, json: opts.json, accept: f.accept });
  try {
    await u.run(f, opts.cwd, selfRootOf(opts.ctx));
  } finally {
    await u.closeTree();
  }
  if (u.handedOffStatus !== undefined) return { handedOff: u.handedOffStatus };
  await u.branchesBehind(opts.ctx);
  return jsonData(u.d, u.branch);
}

/** What `upgradePending` answers: the pending lines, or why they are unknown (3; 4 for an unreleased source; 5 for a source without the bundle). */
export interface Pending {
  readonly code: 0 | 3 | 4 | 5;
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
    const code = e instanceof JigError && e.code === "unreleased-source" ? 4 : e instanceof JigError && e.code === "source-without-bundle" ? 5 : 3;
    return { code, lines: [] };
  }
  // A missing reader agent is not pending: a project installed by the bash side never holds one. A changed one is
  // (`replace`): the project then runs on reader instructions its framework no longer ships.
  const agentDirs = ["claude", "codex"].map((n) => adapterNamed(n)?.agentsDir).filter((d): d is string => d !== undefined);
  const isAgentLine = (l: string): boolean => /^(install|link) /.test(l) && agentDirs.some((d) => l.slice(l.indexOf(" ") + 1).startsWith(`${d}/`));
  return { code: 0, lines: nonEmptyLines(captured).filter((l) => /^(install|link|replace) /.test(l) && !isAgentLine(l)) };
}


/** `upgrade_source`: the framework source a plain `jig upgrade` would read from, as its dry run finds it; undefined for none. */
export function upgradeSource(ctx: JigCtx): string | undefined {
  const u = new Upgrade(ctx, { out: () => undefined, err: () => undefined }, { quiet: true, unreleased: false, skipPreflight: true });
  return u.plainSource(selfRootOf(ctx));
}
