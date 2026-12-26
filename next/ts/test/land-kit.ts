// What the tests of `jig task land` of the new kind share (convention-test-layers; land-*.test.ts): the base project built
// once per file, a run of the core's landing over a copy of it, and small helpers on git and the task's files. It imports only
// kit.ts, helpers.ts, forge-stub.ts, promote-kit.ts and src/core/, so a test file that imports it stays out of the dispatcher.
//
// The base project is the staging flow on GitHub with a bare origin inside the directory (`origin.git`, ignored). T-1 is filed
// and started by the core (`taskNew`, `taskStart`), its route closed by `taskSet`, and what a ship leaves is written by hand: a
// commit of `ship.txt` on `task/T-1` pushed to origin, `pr_url`, `pr_into` and `shipped_head` in its state. The clone is at
// `agent.git: merge` with `agent.ci_timeout: 0` in its own settings. The fake forge is `Stub` of forge-stub.ts; the head of
// its pull request is the field `head`, so `pr view` starts no git.
//
// Two more bases belong to `jig task ship` (ship-*.test.ts), both on the direct flow on GitHub with the same origin inside: `direct`
// is `unshipped` without the staging branch (the change staged, `msg.txt` beside it, nothing sent), and `release` is the same
// with a release to ship: `scripts/VERSION` 0.33.0 on main and on origin, the clone unattended (`autopilot.unattended: true`),
// `notes_through` recorded as origin's main, and the raise to 0.34.0 staged in place of `ship.txt`. A test sets the git level
// with `localSet(dir, "agent.git", ...)`.

import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import { Forge } from "../src/core/forge/forge.ts";
import { Landing, taskLand } from "../src/core/task/land.ts";
import type { LandAnswer, LandFacts } from "../src/core/task/land.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskSet } from "../src/core/task/set.ts";
import { taskStart } from "../src/core/task/start.ts";
import { Stub, installPrograms } from "./forge-stub.ts";
import { Hist } from "./promote-kit.ts";
import { copyProject, coreCtx, commitAll, git, prototype, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, ForgeRule, TestCtx } from "./kit.ts";
import { makeProject, portPath, tmpDir } from "./helpers.ts";

export const PR = "https://github.com/example/example/pull/99";
export const MR = "https://gitlab.example/example/example/-/merge_requests/99";

const CONFIG = "git.base_branch: main\nforge: github\ngit.flow: staging\ngit.staging_branch: staging\n";
const CONFIG_DIRECT = "git.base_branch: main\nforge: github\n";

/**
 * The shapes of the base project: `shipped` (T-1 shipped, its pull request into staging open), `conflict` (the same, and
 * origin's staging branch writes `ship.txt` otherwise), `unshipped` (T-1 started with its change staged and a message beside it,
 * no pull request: what `jig task ship` starts from), `direct` (the same on the direct flow) and `release` (the direct flow with a
 * raise of the version staged).
 */
export type Base = "shipped" | "conflict" | "unshipped" | "direct" | "release";

/** The text of the task's state file. */
export const stateOf = (dir: string, id = "T-1"): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "state"), "utf8");

/** The task's state file, rewritten through `fn`. */
export function rewriteState(dir: string, fn: (text: string) => string, id = "T-1"): void {
  const f = path.join(dir, ".ai", "workspace", "tasks", id, "state");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
}

/** A file of the task's workspace. */
export const taskFile = (dir: string, name: string, id = "T-1"): string => path.join(dir, ".ai", "workspace", "tasks", id, name);

/** The file the person's word to land without review is kept in. */
export const wordFile = (dir: string): string => taskFile(dir, "land-without-review");

/** Set a key of the project's config.yaml, or add it. */
export function configSet(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.yaml");
  const text = fs.readFileSync(file, "utf8");
  const re = new RegExp(`^${key.replace(/\./g, "\\.")}:.*$`, "m");
  fs.writeFileSync(file, re.test(text) ? text.replace(re, () => `${key}: ${value}`) : `${text}${key}: ${value}\n`);
}

/** Set a key of this clone's own settings, replacing its line. */
export function localSet(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`)) : [];
  lines.push(`${key}: ${value}`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
}

/** The forge cache's rows as the file has them. */
export function cacheRows(dir: string): string[][] {
  return fs
    .readFileSync(path.join(dir, ".ai", "runtime", "forge-cache"), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.split("\t"));
}

/** The temporary tree a direct merge of T-1 is made in, in the form the port prints a path (`/` on Windows too). */
export const landTree = (dir: string): string => portPath(`${path.dirname(dir)}/${path.basename(dir)}.worktrees/.land-T-1`);

/** The commit of the task's branch the pull request shows: what the ship recorded as `shipped_head`. */
export const shippedHead = (dir: string): string => /^shipped_head: (\S+)$/m.exec(stateOf(dir))?.[1] ?? "";

/** The profile `php` as a stack that carries `vendor` and declares `composer.lock` (profiles/php/profile.yaml). */
const PHP = "name: php\ndetect: [composer.json]\ncarry: [vendor]\nlock: [composer.lock]\ninstall: composer install\n";

/**
 * State git does not track in the checkout `dir`, and what declares it: `vendor/` (carried by the profile `php`),
 * `.env.testing` (`worktree.carry`) and two packages in `packages/` (`worktree.share`), all ignored in the clone's own
 * `info/exclude`, which every worktree of it reads. `config` is appended to `.ai/config.yaml`.
 */
export function untrackedState(dir: string, config = ""): void {
  fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "vendor/\n.env.testing\npackages/\n");
  writeFile(dir, ".ai/profiles/generic/profile.yaml", "name: generic\ndetect: always\n");
  writeFile(dir, ".ai/profiles/php/profile.yaml", PHP);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), `profiles: [php]\nworktree.carry: [.env.testing]\nworktree.share: [packages]\n${config}`);
  writeFile(dir, "vendor/autoload.php", "owner's vendor\n");
  writeFile(dir, ".env.testing", "DB=testing\n");
  writeFile(dir, "packages/one/one.php", "one\n");
  writeFile(dir, "packages/two/two.php", "two\n");
}

/** A `worktree.setup` that writes one line into `setup-ran` of the checkout that owns the task, each time it runs. */
export const COUNTED_SETUP = 'worktree.setup: echo run >> "$JIG_OWNER_CHECKOUT/setup-ran"\n';

/** A pre-commit hook of the project that fails without `vendor/autoload.php` and writes what it read into `hook-saw` of `dir`. */
export function preCommitNeedsVendor(dir: string): void {
  const hook = path.join(dir, ".git", "hooks", "pre-commit");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\ncat vendor/autoload.php >> "${portPath(dir)}/hook-saw" || exit 1\n`);
  fs.chmodSync(hook, 0o755);
}

/** How many times `COUNTED_SETUP` ran. */
export function setupRuns(dir: string): number {
  const f = path.join(dir, "setup-ran");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter((l) => l !== "").length : 0;
}

/** `sland_resolve`: resolve the conflict in the temporary tree and write the agent's note beside the project. */
export function resolve(dir: string): string {
  const tree = landTree(dir);
  writeFile(tree, "ship.txt", "ship change\nstaging change\n");
  git(tree, "add", "ship.txt");
  const note = `${dir}.note`;
  fs.writeFileSync(note, "Kept both lines of ship.txt: the task's and staging's.\n");
  return note;
}

/** What a ship says it sends, once the gates have said it: a step that leaves this machine refuses to run before. */
export const SENDS = "no commit: landing the pull request a ship already sent";

/** What `Landing.gates` hands the phases that follow for T-1 of the base project, and `over` changed: a test of one phase starts here. */
export function facts(over: Partial<LandFacts> = {}): LandFacts {
  return { staging: "staging", base: "main", baseBranch: "main", branch: "task/T-1", pr: PR, into: "staging", recordInto: "", review: "ask", without: false, wordTracked: false, ...over };
}

/** The commit `ref` names in the repository `dir`. */
export const rev = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();

/** `git ls-remote origin <ref>`: the commit, or "". */
export const remoteRef = (dir: string, ref: string): string => git(dir, "ls-remote", "origin", ref).split("\t")[0] ?? "";

/** The directory `gh` and `glab` are found in, made once per test process. */
const programs = (): string => prototype("land-programs", (t) => installPrograms(tmpDir(t, "jig-bin-")));

/** The environment that finds `gh` and `glab`: their directory in front of PATH. */
export const programsEnv = (): Record<string, string> => ({ PATH: `${programs()}${path.delimiter}${process.env["PATH"] ?? ""}` });

/** The rules the fake forge answers with: `gh` and `glab` are `stub`. */
export function stubRules(stub: Stub): ForgeRule[] {
  return [
    { cmd: "gh", match: /^/, answer: (a) => stub.gh(a) },
    { cmd: "glab", match: /^/, answer: (a) => stub.glab(a) },
  ];
}

function build(variant: Base): (t: TestCtx) => Promise<string> {
  const direct = variant === "direct" || variant === "release";
  return async (bt) => {
    const dir = makeProject(tmpDir(bt, "jig-land-"), direct ? CONFIG_DIRECT : CONFIG);
    writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\norigin.git/\n");
    writeFile(dir, "VERSION", "1.0.0\n");
    if (variant === "release") writeFile(dir, "scripts/VERSION", "0.33.0\n");
    commitAll(dir, direct ? "fixture: the direct flow" : "fixture: the staging flow");
    if (!direct) git(dir, "branch", "staging", "main");
    git(dir, "clone", "-q", "--bare", ".", path.join(dir, "origin.git"));
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "fetch", "-q", "origin");
    const c = coreCtx(dir);
    const quiet = (): void => undefined;
    await taskNew(c, ["T-1"], async () => "", quiet);
    await taskStart(c, ["T-1"], quiet);
    for (const [key, value] of [["class", "T0"], ["status", "ready"], ["knowledge_consolidated", "true"]] as const) await taskSet(c, ["T-1", key, value], quiet);
    writeFile(dir, ".ai/config.local.yaml", `agent.git: merge\nagent.ci_timeout: 0\n${variant === "release" ? "autopilot.unattended: true\n" : ""}`);
    if (variant === "release") {
      // The notes describe the base as it is now; the change is the raise.
      await taskSet(c, ["T-1", "notes_through", rev(dir, "origin/main")], quiet);
      writeFile(dir, "scripts/VERSION", "0.34.0\n");
      writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
      git(dir, "add", "scripts/VERSION");
      return dir;
    }
    writeFile(dir, "ship.txt", "ship change\n");
    if (variant === "unshipped" || direct) {
      writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
      git(dir, "add", "ship.txt");
      return dir;
    }
    commitAll(dir, "Ship T-1");
    git(dir, "push", "-q", "origin", "task/T-1");
    const text = `shipped_head: ${rev(dir, "HEAD")}\npr_url: ${PR}\npr_into: staging\n`;
    rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `${text}$1`));
    if (variant === "conflict") {
      // Another task's work on origin's staging branch, which writes `ship.txt` too; the local staging branch stays at main.
      new Hist("fixture").commit("staging", "staging: another task's ship.txt", { "ship.txt": "staging change\n" }).apply(dir);
      git(dir, "branch", "-f", "staging", "main");
      git(dir, "fetch", "-q", "origin");
    }
    return dir;
  };
}

/**
 * A copy of the base project `variant`, built once per file by the first test that asks. The copy's `<dir>.worktrees` and the
 * notes written beside it go with the test.
 */
export function landBase(variant: Base): (t: TestCtx) => Promise<string> {
  return async (t) => {
    const dir = copyProject(t, await prototype(`land-base-${variant}`, build(variant)));
    t.after(() => {
      for (const beside of [".worktrees", ".note", ".empty"]) fs.rmSync(`${dir}${beside}`, { recursive: true, force: true });
    });
    return dir;
  };
}

/** What `landRun` gives a test. */
export interface LandRun {
  readonly ctx: CoreCtx;
  readonly stub: Stub;
  readonly forge: Forge;
  /** What the landing said on stdout and on stderr. */
  out(): string;
  err(): string;
  /** A landing over the run's forge, its lines collected here. */
  landing(o?: { byHuman?: boolean; expected?: string; asked?: string }): Landing;
}

/**
 * A run of the core's landing over the project `dir`: a context of the kit whose `gh` and `glab` are `stub` (the field `head`
 * is the shipped commit unless the test sets it), their programs found on PATH, and the lines collected. A second run is a
 * second `landRun`.
 */
export function landRun(dir: string, o: { stub?: Stub; env?: Record<string, string>; wrapExec?: CoreCtxOpts["wrapExec"] } = {}): LandRun {
  const stub = o.stub ?? new Stub(dir);
  if (stub.head === undefined) stub.head = shippedHead(dir) || undefined;
  const ctx = coreCtx(dir, {
    forge: { rules: stubRules(stub), calls: [] },
    env: { ...programsEnv(), ...o.env },
    ...(o.wrapExec === undefined ? {} : { wrapExec: o.wrapExec }),
  });
  let out = "";
  let err = "";
  const say = (s: string): void => {
    err += s;
  };
  const forge = new Forge(ctx, { at: undefined }, say);
  const put = (s: string): void => {
    out += s;
  };
  return {
    ctx,
    stub,
    forge,
    out: () => out,
    err: () => err,
    landing: (opts = {}) => new Landing(ctx, forge, put, say, opts),
  };
}

/** What a refusal said: its code and message; the test fails when the promise did not end in a `JigError`. */
export async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof JigError) return { code: e.code as string, message: e.message };
    throw e;
  }
  throw new Error("expected a refusal");
}

/** `taskLand` through a context of the kit: the answer or the refusal, and what it said. `json` is `--json`. */
export async function landCall(
  dir: string,
  args: readonly string[],
  o: { stub?: Stub; env?: Record<string, string>; json?: boolean; wrapExec?: CoreCtxOpts["wrapExec"] } = {},
): Promise<{ answer?: LandAnswer; refused?: { code: string; message: string }; run: LandRun; out: string; err: string }> {
  const run = landRun(dir, o);
  let out = "";
  let err = "";
  const res = { run, get out() { return out; }, get err() { return err; } };
  try {
    const answer = await taskLand(run.ctx, args, o.json ?? false, (s) => (out += s), (s) => (err += s));
    return Object.assign(res, { answer });
  } catch (e) {
    if (e instanceof JigError) return Object.assign(res, { refused: { code: e.code as string, message: e.message } });
    throw e;
  }
}

/** The lines of T-1's `land-asked`, each cut at its tabs: time, commit, `land` or `resolved`, the words. */
export function askedLines(dir: string): string[][] {
  const file = taskFile(dir, "land-asked");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => l.split("\t")) : [];
}

/** A conflicting pull request that is approved: what the fake forge says of one the agent resolves. */
export function conflicting(dir: string): Stub {
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  stub.mergeable = "CONFLICTING";
  return stub;
}

/** `Landing.send` as `who` asks it, in a run of its own (a command of its own: `jig task ship` or `jig task land`). */
export async function sendRun(dir: string, who: string, o: { stub?: Stub; byHuman?: boolean; asked?: string; f?: Partial<LandFacts> } = {}): Promise<{ r: LandRun; l: Landing }> {
  const r = landRun(dir, { stub: o.stub ?? conflicting(dir) });
  r.forge.shipSends = SENDS;
  const l = r.landing({ byHuman: o.byHuman === true, asked: o.asked ?? "" });
  await l.send(who, "T-1", facts(o.f), shippedHead(dir));
  return { r, l };
}

/** The stop a `jig task ship` leaves for the agent in the tree, then the agent's resolution and its note: the note's path. */
export async function stopThenResolve(dir: string, stub: Stub, f: Partial<LandFacts> = {}): Promise<string> {
  await sendRun(dir, "task ship", { stub, f });
  return resolve(dir);
}

/** `Landing.resolved` as `jig task land --resolved` runs it, in a run of its own; <asked>: the person's words of `--asked`. */
export async function resolvedRun(dir: string, stub: Stub, note: string, f: Partial<LandFacts> = {}, asked = ""): Promise<{ r: LandRun; rc: number; code: string; outcome: string }> {
  const r = landRun(dir, { stub });
  r.forge.shipSends = SENDS;
  const l = r.landing({ asked });
  await l.resolved("task land", "T-1", facts(f), shippedHead(dir), note);
  return { r, rc: l.rc, code: l.code, outcome: l.outcome };
}

// --- a task's own worktree beside the project, and the trees an older Jig left ------------------------------------------

/**
 * The worktree of T-1 as `jig task start --worktree` leaves it: the task's branch out in `<dir>.worktrees/T-1`, the project's
 * tasks linked into it. The project itself goes to `main`.
 */
export function taskWorktree(dir: string): string {
  const wt = portPath(`${dir}.worktrees/T-1`);
  git(dir, "switch", "-q", "main");
  git(dir, "worktree", "add", "-q", wt, "task/T-1");
  fs.mkdirSync(path.join(wt, ".ai", "workspace"), { recursive: true });
  // A symbolic link, else an NTFS junction ("junction" is ignored off Windows).
  fs.symlinkSync(path.join(dir, ".ai", "workspace", "tasks"), path.join(wt, ".ai", "workspace", "tasks"), "junction");
  return wt;
}

/** Where a Jig up to 1.5.0 made the temporary tree of T-1 when it ran in the worktree `wt`. */
export const oldLandTree = (wt: string): string => portPath(`${wt}.worktrees/.land-T-1`);

/** A landing's tree made by hand at `tree`: origin's staging branch, detached, and with `merge` that commit's merge in progress. */
export function landTreeAt(dir: string, tree: string, merge?: string): string {
  git(dir, "worktree", "add", "-q", "--detach", tree, "origin/staging");
  if (merge !== undefined) {
    // It stops at the conflict, which is what a landing leaves.
    try {
      git(tree, "-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=true", "merge", "-q", "--no-ff", "--no-commit", merge);
    } catch (e) {
      if (!fs.existsSync(tree)) throw e;
    }
    git(tree, "rev-parse", "--verify", "MERGE_HEAD");
    fs.writeFileSync(taskFile(dir, "land-conflicts"), "ship.txt\n");
  }
  return tree;
}

/** Resolve the conflict in `tree`, with the agent's note beside the project `dir`: the note's path. */
export function resolveIn(dir: string, tree: string): string {
  writeFile(tree, "ship.txt", "ship change\nstaging change\n");
  git(tree, "add", "ship.txt");
  const note = `${dir}.note`;
  fs.writeFileSync(note, "Kept both lines of ship.txt: the task's and staging's.\n");
  return note;
}
