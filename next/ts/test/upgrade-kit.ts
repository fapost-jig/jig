// What the tests of `jig upgrade` of the new kind share (convention-test-layers; upgrade-*.test.ts, land-*.test.ts of upgrade): a tiny
// project built once per file, the phases of core/install/upgrade.ts and upgrade-land.ts run over a copy of it, the fake `gh` that
// opens, checks and merges what an upgrade ships, and the small helpers on git and the worktrees the old files of the upgrade used
// (they re-export them from here). It imports only kit.ts, helpers.ts, promote-kit.ts, land-kit.ts and src/core/, so a test file that
// imports it stays out of the dispatcher.
//
// The tiny project is what a phase needs of an installed project and nothing more: a manifest (copy mode, `jig.version` 0.50.0), a
// config naming the forge and the base, a `.gitignore`, one commit on `main`, and a bare origin inside the directory (`origin.git`,
// ignored). It has no `.ai/scripts/jig`, so the self-check of a finished install (a dry run of the install that now exists) starts
// nothing; a test of a phase stands where the install would have changed the tree (`touchTree`), not where it is made. The whole
// command (`wholeOnce`) is the one thing here that installs: `cmdInit` of the core from this checkout's framework, no dispatcher.
//
// The upgrade branches a test needs are made by `branchOn`, in one `git fast-import` and pushed, as a run of Jig makes them: the
// commit `Upgrade Jig 0.50.0 -> 9.9.9` on top of `main`, with the manifest that records 9.9.9.

import fs from "node:fs";
import path from "node:path";
import { Upgrade, cmdUpgrade, parseUpgradeFlags } from "../src/core/install/upgrade.ts";
import type { UpgradeIo } from "../src/core/install/upgrade.ts";
import { cmdInit } from "../src/core/install/init.ts";
import { cmdUpgradeLand } from "../src/core/install/upgrade-land.ts";
import { JigError } from "../src/core/errors.ts";
import { Hist, configSet, localSet, refusal } from "./promote-kit.ts";
import { programsEnv } from "./land-kit.ts";
import { commitAll, copyFramework, copyProject, coreCtx, forge, git, prototype, releaseSource, repoOnce, writeBundlePlaceholder, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, Forge, ForgeAnswer, ForgeRule, TestCtx } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

export { programsEnv, refusal };

// --- names -----------------------------------------------------------------------------------------------------------

/** The version the running code (this checkout) declares. */
export const RUNNING: string = (() => {
  const v = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
  if (v === "") throw new Error("scripts/VERSION declares no version");
  return v;
})();

/** The version of the upgrades a phase test makes: its label, its branch, and what the tiny project is back-dated from. */
export const LABEL = "9.9.9";
export const FROM = "0.50.0";
export const BRANCH = `jig/upgrade-${LABEL}`;

export const PR = "https://github.com/example/example/pull/7";
export const LAND_PR = "https://github.com/example/example/pull/12";
export const LAND_MR = "https://gitlab.com/example/example/-/merge_requests/12";

/** A literal as a regular expression. */
export const esc = (s: string): string => s.replace(/[.\\/+()*?[\]{}^$|]/g, "\\$&");

// --- small readers ---------------------------------------------------------------------------------------------------

/** The current branch of a repository. */
export const branchOf = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();

/** Whether `ref` exists in the repository. */
export function hasRef(dir: string, ref: string): boolean {
  try {
    git(dir, "show-ref", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
}

/** The branches of a repository that match `pattern` (`git branch --list`), trimmed. */
export const listed = (dir: string, pattern: string): string => git(dir, "branch", "--list", pattern).trim();

/** The text of a project's file. */
export const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
export const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** `_tree_gone`: Jig's tree and the clone's write lock are not left behind. */
export function treeGone(dir: string): { tree: boolean; lock: boolean } {
  const common = path.resolve(dir, git(dir, "rev-parse", "--git-common-dir").trim());
  return { tree: fs.existsSync(path.join(common, "jig", "tree")), lock: fs.existsSync(path.join(dir, ".ai/runtime/writes/lock/busy/run")) };
}

/** The forge cache's text. */
export const cache = (dir: string): string => read(dir, ".ai/runtime/forge-cache");

/** Rewrite `jig.version` of a project's manifest. */
export function bumpManifest(dir: string, version: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
}

/** `_unit_project_from <version>`: the manifest on main records `version`, so the upgrade that follows comes from it. */
export function backdate(dir: string, version: string): void {
  bumpManifest(dir, version);
  git(dir, "commit", "-q", "-am", `back-date to ${version}`);
}

/** A pre-commit hook (a POSIX shell script git runs itself) with `body`. */
export function preCommitHook(dir: string, body: string): void {
  const hook = path.join(dir, ".git", "hooks", "pre-commit");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(hook, 0o755);
}

/** A hook that refuses where the project's installed dependencies (`node_modules/ok`) are missing: in Jig's tree, never in the checkout. */
export function needsDependencies(dir: string): void {
  fs.appendFileSync(path.join(dir, ".git/info/exclude"), "node_modules/\n");
  writeFile(dir, "node_modules/ok", "");
  preCommitHook(dir, '[ -f node_modules/ok ] || { echo "lint needs the project dependencies" >&2; exit 1; }');
}

/** A worktree of `branch` in a directory of the test's own (`git worktree add`), removed when the test ends. */
export function addWorktree(t: TestCtx, dir: string, branch: string): string {
  const wt = tmpDir(t);
  fs.rmSync(wt, { recursive: true, force: true });
  git(dir, "worktree", "add", "-q", wt, branch);
  t.after(() => {
    try {
      git(dir, "worktree", "remove", "--force", wt);
    } catch {
      // the repository is gone first
    }
  });
  return fs.realpathSync.native(wt);
}

/**
 * A linked worktree on `main` whose rebase stopped on a conflict, so git protects `main` while no worktree has it checked out (the
 * bash tests stop one with `rebase -i` and an `edit` step; a conflict stops one the same way and needs no editor). Returns the
 * worktree; the rebase is aborted and the worktree removed when the test ends.
 */
export function rebasingMain(t: TestCtx, dir: string): string {
  const root = git(dir, "rev-list", "--max-parents=0", "main").trim().split("\n")[0] as string;
  const other = addWorktree(t, dir, "main");
  // A branch from the first commit that adds the manifest differently: replaying the install on it conflicts.
  const side = tmpDir(t);
  fs.rmSync(side, { recursive: true, force: true });
  git(dir, "worktree", "add", "-q", "-b", "rebase-side", side, root);
  writeFile(side, ".ai/manifest", "# another manifest\n");
  git(side, "add", "-A");
  git(side, "commit", "-q", "-m", "a manifest of its own");
  git(dir, "worktree", "remove", "--force", side);
  try {
    git(other, "rebase", "rebase-side");
  } catch {
    // The conflict stops it: that is the state this makes.
  }
  if (!fs.existsSync(path.join(path.resolve(other, git(other, "rev-parse", "--git-dir").trim()), "rebase-merge"))) throw new Error("the fixture is not rebasing");
  t.after(() => {
    try {
      git(other, "rebase", "--abort");
    } catch {
      // already gone
    }
  });
  return other;
}

// --- a fake `gh` that merges what is shipped -------------------------------------------------------------------------

/** A fake `gh` that opens, checks and merges what an upgrade ships (`_upgrade_merge_project`'s stub), and what it was asked. */
export interface MergingGh {
  readonly forge: Forge;
  /** What `pr checks` answers: pass, fail, pending, or empty for "no checks at all". Change it between runs. */
  checks: string;
  /** The arguments of each `pr merge` call that was made, joined by spaces. */
  readonly merges: string[];
  /** The pull request of the branch before the run: none, open, closed or merged; "down" is a forge that does not answer. */
  pr: "" | "open" | "closed" | "merged" | "down";
  /** What `repo view` says of the merge methods: merge commit, squash, rebase. */
  methods: string;
  /** Run when `pr create` is asked: what happens on origin between the push and the merge. */
  onCreate: (() => void) | undefined;
}

/**
 * The fake `gh` of `_upgrade_merge_project`, as far as origin goes: `pr view` answers with the head origin holds of the branch
 * the last `pr create` named (before any, of the newest upgrade branch), `pr merge` refuses a `--match-head-commit` that is not
 * that head, as `gh` does, and moves the remote's main (to the commit, or to a squash of it).
 */
export function mergingGh(dir: string, remote: string, checks = "pass\n"): MergingGh {
  const state: MergingGh = { forge: undefined as unknown as Forge, checks, merges: [], pr: "", methods: "true true true", onCreate: undefined };
  let created = "";
  const head = (branch: string): string =>
    branch !== ""
      ? git(remote, "rev-parse", `refs/heads/${branch}`).trim()
      : git(remote, "for-each-ref", "--sort=-committerdate", "--count=1", "--format=%(objectname)", "refs/heads/jig/upgrade-*").trim();
  const answer = (args: readonly string[]): ForgeAnswer => {
    switch (`${args[0] ?? ""} ${args[1] ?? ""}`) {
      case "auth status":
        return { code: 0 };
      case "pr list": {
        if (state.pr === "down") return { code: 1, stderr: "gh: could not reach github.com\n" };
        if (args.includes("all")) {
          const b = args[args.indexOf("--head") + 1] as string;
          return { stdout: state.pr === "" ? "" : `${b}\t${state.pr.toUpperCase()}\t${head(b)}\t${PR}\n` };
        }
        return { stdout: state.pr === "open" ? `${PR}\n` : "null\n" };
      }
      case "pr create": {
        const at = args.indexOf("--head");
        if (at >= 0) created = args[at + 1] ?? "";
        state.onCreate?.();
        return { stdout: `${PR}\n` };
      }
      case "pr view":
        return { stdout: `false ${head(created)}\n` };
      case "repo view":
        return { stdout: `${state.methods}\n` };
      case "pr checks":
        return { stdout: state.checks };
      case "pr merge": {
        const sha = args[4] as string;
        if (sha !== head(created)) return { code: 1, stderr: "Head branch was modified. Review and try the merge again.\n" };
        state.merges.push(args.join(" "));
        const made = args.includes("--squash") ? git(remote, "commit-tree", `${sha}^{tree}`, "-p", "refs/heads/main", "-m", "squashed (#7)").trim() : sha;
        git(remote, "update-ref", "refs/heads/main", made);
        return { code: 0 };
      }
      default:
        return { code: 1, stderr: `unexpected gh call: ${args.join(" ")}\n` };
    }
  };
  (state as { forge: Forge }).forge = forge([{ cmd: "gh", match: /^/, answer }]);
  return state;
}

/**
 * The fake `glab` of the same: it opens a merge request, answers its pipeline as green at the commit it was opened at, and
 * merges only the commit origin's branch is at.
 */
export function mergingGlab(remote: string): { forge: Forge; merges: string[]; onCreate: (() => void) | undefined } {
  const state = { forge: undefined as unknown as Forge, merges: [] as string[], onCreate: undefined as (() => void) | undefined };
  let created = "";
  let pipeline = "";
  const head = (): string => git(remote, "rev-parse", `refs/heads/${created}`).trim();
  const answer = (args: readonly string[]): ForgeAnswer => {
    switch (`${args[0] ?? ""} ${args[1] ?? ""}`) {
      case "auth status":
        return { code: 0 };
      case "mr list":
        return { stdout: "[]\n" };
      case "mr create":
        created = args[args.indexOf("--source-branch") + 1] as string;
        pipeline = head();
        state.onCreate?.();
        return { stdout: `${LAND_MR}\n` };
      case "mr view":
        return { stdout: JSON.stringify({ draft: false, head_pipeline: { status: "success", sha: pipeline } }) };
      case "api projects/:id":
        return { stdout: JSON.stringify({ merge_method: "merge", squash_option: "never" }) };
      case "mr merge": {
        const sha = args[args.indexOf("--sha") + 1] as string;
        if (sha !== head()) return { code: 1, stderr: "SHA does not match HEAD of source branch\n" };
        state.merges.push(args.join(" "));
        git(remote, "update-ref", "refs/heads/main", sha);
        return { code: 0 };
      }
      default:
        return { code: 1, stderr: `unexpected glab call: ${args.join(" ")}\n` };
    }
  };
  (state as { forge: Forge }).forge = forge([{ cmd: "glab", match: /^/, answer }]);
  return state;
}

// --- the tiny project ------------------------------------------------------------------------------------------------

/** A manifest of copy mode that records `version`, with the lines `entries` (`<hash> <path>`) listed. */
export const manifestText = (version: string, mode = "copy", entries: readonly string[] = []): string =>
  `# jig manifest. Do not edit by hand; maintained by \`jig init\` and \`jig upgrade\`.\njig.version: ${version}\njig.source: .\njig.mode: ${mode}\ninstalled_at: 2026-12-01\nadapters: [claude]\n---\n${entries.map((e) => `${e}\n`).join("")}`;

/** The forge a tiny project names: GitHub's `gh` or GitLab's `glab`. */
export type Kind = "github" | "gitlab";

/**
 * The tiny project of `kind`, built once per file by the first test that asks and copied for each test: a repository on `main`
 * with the manifest of 0.50.0, the forge named in its config, a bare origin inside it holding `main` (the copy's remote is
 * pointed at its own), and in this clone's settings `agent.git: pr` and `agent.ci_timeout: 0`. The checkout is on `main`.
 */
export function tiny(kind: Kind = "github"): (t: TestCtx) => string {
  return repoOnce(`upgrade-tiny-${kind}`, (bt) => {
    const dir = tmpDir(bt, "jig-upgrade-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, ".gitignore", ".ai/runtime/\n.ai/config.local.yaml\norigin.git/\n");
    writeFile(dir, "README.md", "# a project\n");
    commitAll(dir, "fixture: a project");
    // The install is a commit of its own, as a real project's is (a rebase of it onto another manifest conflicts).
    writeFile(dir, ".ai/manifest", manifestText(FROM));
    writeFile(dir, ".ai/config.yaml", `git.base_branch: main\nforge: ${kind}\n`);
    commitAll(dir, "fixture: Jig is installed");
    git(dir, "clone", "-q", "--bare", ".", path.join(dir, "origin.git"));
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "fetch", "-q", "origin");
    git(dir, "branch", "-q", "--set-upstream-to=origin/main", "main");
    writeFile(dir, ".ai/config.local.yaml", "agent.git: pr\nagent.ci_timeout: 0\n");
    return dir;
  });
}

/** The upgrade commit of a run of Jig: its subject, and the manifest that records `version` and lists a file, as a real one does. */
export const upgradeCommit = (version = LABEL): { message: string; files: Record<string, string> } => ({
  message: `Upgrade Jig ${FROM} -> ${version}`,
  files: { ".ai/manifest": manifestText(version, "copy", ["abc .ai/scripts/jig"]) },
});

/**
 * `branch` made by one `git fast-import` on top of `main` (or `o.from`): Jig's own commit of the upgrade by default, or `message` and
 * `files` as the test says (a person's commit); pushed to origin unless `o.local`. No checkout is touched.
 */
export function branchOn(dir: string, branch: string, o: { message?: string; files?: Record<string, string>; from?: string; local?: boolean } = {}): void {
  const up = upgradeCommit(branch.replace(/^jig\/upgrade-/, ""));
  const h = new Hist("none").exists("main").commit(branch, o.message ?? up.message, o.files ?? up.files, { from: o.from ?? "main" });
  if (o.local === true) h.unpushed(branch);
  h.apply(dir);
}

/**
 * A commit of a person on top of `branch`, and its sha. `where` says who has it: "both" (committed here and pushed), "local"
 * (committed here, not pushed) or "origin" (made in origin itself, as the forge's editor does: this clone has not fetched it).
 */
export function personCommit(
  dir: string,
  branch: string,
  o: { files?: Record<string, string>; message?: string; author?: string; where?: "both" | "local" | "origin"; merge?: string } = {},
): string {
  const where = o.where ?? "both";
  const repo = where === "origin" ? path.join(dir, "origin.git") : dir;
  new Hist("none")
    .exists("main")
    .commit("work", o.message ?? "fix the linter's ignores", o.files ?? { "mine.txt": "mine\n" }, {
      from: branch,
      ...(o.author === undefined ? {} : { author: o.author }),
      ...(o.merge === undefined ? {} : { merge: [o.merge] }),
    })
    .write(repo);
  const sha = git(repo, "rev-parse", "refs/heads/work").trim();
  git(repo, "update-ref", `refs/heads/${branch}`, sha);
  git(repo, "update-ref", "-d", "refs/heads/work");
  if (where === "both") git(dir, "push", "-q", "origin", `${sha}:refs/heads/${branch}`);
  return sha;
}

/** What a phase finds when it runs in a tiny project: a change in Jig's tree where the install would have made one. */
export function touchTree(u: Upgrade, version = LABEL): void {
  bumpManifest(u.ctx.root, version);
}

/**
 * A directory that is a framework source as far as a phase asks: it declares `version` (`scripts/VERSION`), and holds the template of
 * `.gitattributes` a refusal over CRLF quotes. Phases that stop a run before any file is placed read nothing else of it.
 */
export function fakeSource(t: TestCtx, version = LABEL): string {
  const dir = tmpDir(t, "jig-upgrade-source-");
  writeFile(dir, "scripts/VERSION", `${version}\n`);
  writeFile(dir, "templates/gitattributes", "# Jig's files are LF\n.ai/** text eol=lf\n*.sh text eol=lf\n");
  return dir;
}

// --- a run of the phases ---------------------------------------------------------------------------------------------

/** What `upgradeRun` gives a test. */
export interface UpgradeRun {
  readonly u: Upgrade;
  readonly ctx: CoreCtx;
  /** What the run said on stdout and on stderr. */
  out(): string;
  err(): string;
  both(): string;
}

export interface RunOpts {
  /** The rules of the fake forge; a `MergingGh` brings its own. */
  readonly gh?: MergingGh;
  readonly rules?: ForgeRule[];
  readonly env?: Record<string, string>;
  readonly wrapExec?: CoreCtxOpts["wrapExec"];
  readonly quiet?: boolean;
  readonly json?: boolean;
  /** The sha of `--accept-commits`, and the `--from` and `--unreleased` the run was started with. */
  readonly accept?: string;
  readonly from?: string;
  readonly unreleased?: boolean;
}

/** A context of the kit over `dir` whose forge is the test's, and `gh` and `glab` are found on PATH. */
export function runCtx(dir: string, o: RunOpts = {}): CoreCtx {
  const f = o.gh?.forge ?? (o.rules !== undefined ? forge(o.rules) : forge());
  return coreCtx(dir, { forge: f, env: { ...programsEnv(), ...o.env }, ...(o.wrapExec === undefined ? {} : { wrapExec: o.wrapExec }) });
}

/**
 * A run of the core's `Upgrade` over the project `dir`: the phases are methods the test calls in the order a command does, its
 * state (`u.d`, `u.branch`, ...) is what they leave, and what it said is collected. A second run is a second `upgradeRun`.
 */
export function upgradeRun(dir: string, o: RunOpts = {}): UpgradeRun {
  let out = "";
  let err = "";
  const io: UpgradeIo = { out: (t) => void (out += t), err: (t) => void (err += t) };
  const ctx = runCtx(dir, o);
  const u = new Upgrade(ctx, io, {
    quiet: o.quiet === true,
    unreleased: o.unreleased === true,
    skipPreflight: false,
    json: o.json === true,
    ...(o.accept === undefined ? {} : { accept: o.accept }),
    ...(o.from === undefined ? {} : { from: o.from }),
  });
  return { u, ctx, out: () => out, err: () => err, both: () => out + err };
}

/** An upgrade carried on by a run of the phases: the refusal, if one came, and that the run gave the tree and the lock back. */
export async function carry(dir: string, o: RunOpts): Promise<{ run: UpgradeRun; refusal?: { code: string; message: string } }> {
  const run = upgradeRun(dir, o);
  run.u.effective();
  let refused: { code: string; message: string } | undefined;
  try {
    await run.u.treeBegin(LABEL, LABEL);
  } catch (e) {
    refused = await refusal(Promise.reject(e));
  } finally {
    await run.u.closeTree();
  }
  const left = treeGone(dir);
  if (left.tree || left.lock) throw new Error(`Jig's tree or lock was left behind: ${JSON.stringify(left)}`);
  return refused === undefined ? { run } : { run, refusal: refused };
}

/** The message file a ship step reads: the first line is the pull request's title. */
export function messageFile(dir: string, text = "Upgrade Jig 0.50.0 -> 9.9.9\n\nPlaced 1 file.\n"): string {
  const file = path.join(dir, ".ai/runtime/upgrade/message");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/**
 * The tiny project of `kind` with the fake `gh` that merges (`mergingGh` over its own origin) and this person's agent at `level`: what
 * a test of the steps that leave the machine starts from.
 */
export function merging(t: TestCtx, level = "pr", kind: Kind = "github"): { dir: string; remote: string; gh: MergingGh } {
  const dir = tiny(kind)(t);
  const remote = path.join(dir, "origin.git");
  localSet(dir, "agent.git", level);
  return { dir, remote, gh: mergingGh(dir, remote) };
}

/** The tiny project on a branch of an upgrade (`BRANCH`) that is made, pushed and shipped as far as `u.shipBranch` needs. */
export async function shipping(dir: string, o: RunOpts & { level?: string; merge?: string } = {}): Promise<{ r: UpgradeRun; msg: string }> {
  if (o.level !== undefined) localSet(dir, "agent.git", o.level);
  if (o.merge !== undefined) localSet(dir, "upgrade.merge", o.merge);
  const r = upgradeRun(dir, o);
  r.u.effective();
  // The branch as the commit leaves it: here, not yet on origin.
  branchOn(dir, BRANCH, { local: true });
  r.u.branch = BRANCH;
  r.u.prev = "main";
  // What the commit in Jig's tree left in the run's data.
  r.u.d.mode = "copy";
  r.u.d.from = FROM;
  r.u.d.to = LABEL;
  r.u.d.outcome = "upgraded";
  r.u.d.level = r.u.effLevel;
  r.u.d.commit = git(dir, "rev-parse", `refs/heads/${BRANCH}`).trim();
  return { r, msg: messageFile(dir) };
}

// --- `--land` --------------------------------------------------------------------------------------------------------

/** What `landRun` gives a test: the data object or the refusal, and what the landing said. */
export interface LandResult {
  readonly data?: string;
  readonly refused?: { code: string; message: string };
  readonly ctx: CoreCtx;
  out: string;
  err: string;
}

/** `cmdUpgradeLand` over the project `dir`, the forge the test's rules say. */
export async function landRun(dir: string, o: RunOpts = {}): Promise<LandResult> {
  const ctx = runCtx(dir, o);
  const res: LandResult = { ctx, out: "", err: "" };
  try {
    return Object.assign(res, { data: await cmdUpgradeLand(ctx, { out: (t) => void (res.out += t), err: (t) => void (res.err += t) }, o.quiet === true) });
  } catch (e) {
    if (e instanceof JigError) return Object.assign(res, { refused: { code: e.code as string, message: e.message } });
    throw e;
  }
}

/** The forge `landTiny` builds, and the project's upgrade branch. */
export interface LandTiny {
  readonly dir: string;
  /** The upgrade branch, `jig/upgrade-<version>`. */
  readonly branch: string;
  readonly remote: string;
  /** `gh` or `glab` as the project's forge, answering `pr list` / `mr list` with the one upgrade pull request. */
  readonly rules: ForgeRule[];
  /** The head commit of the upgrade branch. */
  readonly sha: string;
  /** `state` as the forge says it, changeable between runs: open, merged, closed, or down (the forge does not answer). */
  setState(state: string): void;
}

export interface LandOpts {
  squash?: boolean;
  forge?: Kind;
  /** The version the upgrade branch records, 9.9.9. */
  version?: string;
}

/**
 * `_land_project <state> [squash] [forge]` on the tiny project: an upgrade branch `jig/upgrade-9.9.9` pushed with a manifest that
 * records 9.9.9 and (for `merged`) origin's main holding it: moved to the branch's own commit, or to a squash commit made without
 * a second clone. The checkout stands on main, at agent.git pr, and the forge says `state`.
 */
export function landTiny(t: TestCtx, state: "open" | "merged" | "closed", o: LandOpts = {}): LandTiny {
  const kind = o.forge ?? "github";
  const version = o.version ?? LABEL;
  const branch = `jig/upgrade-${version}`;
  const dir = tiny(kind)(t);
  const remote = path.join(dir, "origin.git");
  branchOn(dir, branch, { message: `Upgrade Jig to ${version}`, files: { ".ai/manifest": manifestText(version) } });
  const sha = git(dir, "rev-parse", `refs/heads/${branch}`).trim();
  if (state === "merged") {
    if (o.squash === true) {
      new Hist("none").exists("main").commit("squashed", `Upgrade Jig to ${version} (#12)`, { ".ai/manifest": manifestText(version) }, { from: "main" }).write(dir);
      git(dir, "push", "-q", "origin", "refs/heads/squashed:refs/heads/main");
      git(dir, "branch", "-q", "-D", "squashed");
    } else {
      git(dir, "push", "-q", "origin", `${sha}:refs/heads/main`);
    }
  }
  let current: string = state;
  const gh = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth" && args[1] === "token") return { code: 1 };
    if (args[0] === "auth") return { code: 0 };
    if (args[0] === "pr" && args[1] === "list") {
      if (current === "down") return { code: 1, stderr: "gh: could not reach github.com\n" };
      return { stdout: `${branch}\t${current.toUpperCase()}\t${sha}\t${LAND_PR}\n` };
    }
    return { code: 1, stderr: `unexpected gh call: ${args.join(" ")}\n` };
  };
  const glab = (args: readonly string[]): ForgeAnswer => {
    if (args[0] === "auth") return { code: 0 };
    if (args[0] === "mr" && args[1] === "list") {
      if (current === "down") return { code: 1, stderr: "glab: could not reach gitlab.com\n" };
      const s = current === "open" ? "opened" : current;
      const row = { iid: 12, source_branch: branch, target_branch: "main", state: s, author: { web_url: "https://gitlab.com/someone" }, sha, web_url: LAND_MR };
      return { stdout: `${JSON.stringify([row])}\n` };
    }
    return { code: 1, stderr: "glab: could not reach gitlab.com\n" };
  };
  const rules: ForgeRule[] = [
    { cmd: "gh", match: /^/, answer: gh },
    { cmd: "glab", match: /^/, answer: glab },
  ];
  return { dir, branch, remote, rules, sha, setState: (s) => void (current = s) };
}

// --- the whole command -----------------------------------------------------------------------------------------------

/** What `wholeOnce` hands a test: a project installed from this checkout's framework, and the source v2 an upgrade reads. */
export interface Whole {
  readonly dir: string;
  readonly src: string;
}

/** The branch a whole run cuts: the source v2 declares the running version. */
export const WHOLE_BRANCH = `jig/upgrade-${RUNNING}`;

/**
 * The prototypes of a run of the whole command, built once per file by the first test that asks: this checkout's framework as a
 * released source, the same with a changed spec template and a new skill (source v2: the same declared version as the running
 * code, so the running code does the work itself), and a project installed from the first by the core's `cmdInit` (no
 * dispatcher), committed on `main` with GitHub as its forge, a bare origin inside it and `agent.git: pr` and `agent.ci_timeout: 0`.
 * The project is back-dated to 0.50.0, so the upgrade has something to carry.
 */
export async function wholeOnce(t: TestCtx): Promise<Whole> {
  const built = await prototype<Promise<string>>("upgrade-whole", async (bt) => {
    const v1 = tmpDir(bt, "jig-upgrade-src-");
    copyFramework(v1);
    writeBundlePlaceholder(v1);
    releaseSource(v1);
    const v2 = tmpDir(bt, "jig-upgrade-src2-");
    fs.cpSync(v1, v2, { recursive: true });
    fs.appendFileSync(path.join(v2, "templates/spec/spec.md"), "\n<!-- v2 marker -->\n");
    writeFile(v2, "skills/jig-newthing/SKILL.md", "---\nname: jig-newthing\ndescription: fixture skill added in source-v2\n---\n# jig-newthing\nRun `/jig-newthing` to do the thing.\n");
    releaseSource(v2);
    const dir = tmpDir(bt, "jig-upgrade-whole-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, ".gitignore", "origin.git/\n");
    writeFile(dir, "README.md", "# a project\n");
    commitAll(dir, "init");
    // The core's own `jig init`, in this process: the install is placed, the dispatcher is never loaded.
    const rc = await cmdInit({ ctx: coreCtx(dir), args: ["--from", v1], cwd: dir, out: { out: () => undefined, err: () => undefined } });
    if (rc !== 0) throw new Error(`init failed: ${rc}`);
    commitAll(dir, "jig init");
    // The template's own `forge:` line wins over one added at the end: the key is replaced.
    configSet(dir, "forge", "github");
    bumpManifest(dir, FROM);
    git(dir, "commit", "-q", "-am", "fixture: github is the forge, back-dated");
    git(dir, "clone", "-q", "--bare", ".", path.join(dir, "origin.git"));
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "fetch", "-q", "origin");
    git(dir, "branch", "-q", "--set-upstream-to=origin/main", "main");
    localSet(dir, "agent.git", "pr");
    localSet(dir, "agent.ci_timeout", "0");
    return JSON.stringify({ dir, src: v2 });
  });
  const { dir, src } = JSON.parse(built) as Whole;
  return { dir: copyProject(t, dir), src };
}

/** What `wholeRun` gives a test: the data object of `--json`, or the code of the hand-off, or the refusal; and what the run said. */
export interface WholeResult {
  readonly data?: string;
  readonly handedOff?: number;
  readonly refused?: { code: string; message: string };
  readonly ctx: CoreCtx;
  out: string;
  err: string;
}

/** The text a whole run said, stdout and stderr together. */
export const said = (r: { out: string; err: string }): string => r.out + r.err;

/**
 * `cmdUpgrade` of the core over the project `dir` with `args`: the whole command in this process, no dispatcher. The data object
 * is what `--json` would put in its envelope.
 */
export async function wholeRun(dir: string, args: readonly string[], o: RunOpts = {}): Promise<WholeResult> {
  const ctx = runCtx(dir, o);
  const res: WholeResult = { ctx, out: "", err: "" };
  try {
    const r = await cmdUpgrade({ ctx, args, cwd: dir, io: { out: (t) => void (res.out += t), err: (t) => void (res.err += t) }, json: o.json === true }, parseUpgradeFlags(args));
    return Object.assign(res, typeof r === "string" ? { data: r } : { handedOff: r.handedOff });
  } catch (e) {
    if (e instanceof JigError) return Object.assign(res, { refused: { code: e.code as string, message: e.message } });
    throw e;
  }
}

// --- a newer jig the run is handed to ----------------------------------------------------------------------------------

/** What the newer jig's launcher does: write what it was given to $STUB_OUT, then exit with $STUB_EXIT; not a byte on a stream. */
const STUB = `require("node:fs").writeFileSync(process.env.STUB_OUT, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), handed: process.env.JIG_UPGRADE_HANDED_OFF || "" }));
process.exit(Number(process.env.STUB_EXIT || 0));
`;

export interface Given {
  argv: string[];
  cwd: string;
  handed: string;
}

/** The directory of a framework that is newer than the running code, as far as a run asks: a source with a stub for its port. */
export function newerJig(dir: string, version = "9.9.9"): string {
  writeFile(dir, "scripts/VERSION", `${version}\n`);
  writeFile(dir, "scripts/jig", STUB);
  // A launcher on PATH is found only when it can be run.
  fs.chmodSync(path.join(dir, "scripts/jig"), 0o755);
  writeFile(dir, "scripts/jig.mjs", "// bundle placeholder\n");
  fs.mkdirSync(path.join(dir, "skills"), { recursive: true });
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  return dir;
}

/** What the stub was given, undefined when it did not run. */
export const given = (file: string): Given | undefined => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Given) : undefined);
