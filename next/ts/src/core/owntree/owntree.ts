// A write in Jig's own tree (scripts/lib/owntree.sh; adr-20261104-a-write-goes-in-jigs-own-tree): a change committed
// on a branch of its own, in a tree nobody else uses, and shipped as far as `agent.git` allows, so that no person's
// checkout moves or goes dirty.
//
// One `OwnTree` per command. A writer calls, in this order, and `close()` in a `finally` whatever ends the command:
//
//   begin(who, target, revision)   the level, the revision, the clone's lock
//   fetch(branch...)               what the branch resolution will compare
//   open(branch, base)             the branch, and the tree on it: `tree`
//   ...validate, in `tree`...      a refusal here has written nothing
//   claim()                        refuses stale-revision
//   ...change files in `tree`...
//   commit(messageFile, paths)     only the paths named
//   ship(title, body)              push and pull request, as the level allows
//
// and answers with answerJson() or answerText(). A reader (`jig writes`, `jig refresh`) uses targets(), waiting(),
// readRecord() and, under the lock, judge() and recordOver().

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { git, ownPid, text } from "../exec.ts";
import type { ExecOpts } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import type { Lines } from "../forge/forge.ts";
import type { NetDeadline } from "../forge/net.ts";
import { baseRef as gitBaseRef, countCommits, isAncestor, sha as gitSha, touchedEqual } from "../git/refs.ts";
import type { GitCtx } from "../git/refs.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { clearLeftover, exists, globNames, isDir, isFile, makeDirsOk, makeTemp, physicalDir, recordsDir, removeFile, writeText } from "../storage/owntree.ts";
import { revisionBump, revisionClaim, revisionDir, revisionRead } from "../storage/revision.ts";
import { Lock } from "./lock.ts";
import { emptyRecord, putRecord, readRecord, recordFile, targets as recordTargets } from "./record.ts";
import type { Target, WriteRecord } from "./record.ts";
import { pageDirty } from "../status/dirty.ts";

export { validTarget } from "./record.ts";
export type { Target, WriteRecord } from "./record.ts";

const AI_DIR = ".ai";
const LEVELS = ["none", "commit", "push", "pr", "merge"];

/** What `judge` finds on a branch (ot_judge's _OT_J): none, ff, spent, gone or top. */
export type Judgement = "none" | "ff" | "spent" | "gone" | "top";

// --- the sentences of the refusals the actions table asks too -----------------------------------------------------

/** `_ot_msg_git_not_allowed <who>`. */
export function msgGitNotAllowed(who: string): string {
  return `${who}: agent.git is none in this clone, so Jig commits nothing; set it with \`jig config set --local agent.git commit\` (or higher), or make the change in an agent session`;
}

/** `_ot_msg_checked_out <who> <branch> <holder>`. */
export function msgCheckedOut(who: string, branch: string, holder: string): string {
  return `${who}: ${branch} is checked out in ${holder}, and Jig never moves a checkout; finish the work there, or switch that checkout to another branch, then try again`;
}

/** `_ot_msg_other_commits <who> <branch> <has-origin>`. */
export function msgOtherCommits(who: string, branch: string, hasOrigin: boolean): string {
  const how = hasOrigin ? "push or merge them yourself" : "merge them yourself";
  return `${who}: ${branch} has commits that no write of Jig's made and origin does not have, and Jig does not publish them; ${how}, or move them to another branch, then try again`;
}

/** `_ot_msg_still_waits <who> <branch> <its-base> <pr-or-empty> <base> <target>`. */
export function msgStillWaits(who: string, branch: string, itsBase: string, pr: string, base: string, target: string): string {
  const p = pr === "" ? "" : ` (${pr})`;
  return `${who}: ${branch} still waits to go into ${itsBase}${p}, and this edit goes into ${base}; merge or close what waits first (\`jig writes ship ${target}\` carries it on), then try again`;
}

/** `_ot_msg_epics_many <who> <roadmap-path>`. */
export function msgEpicsMany(who: string, path: string): string {
  return `${who}: ${path} declares more than one epic; keep one Epic: line`;
}

/** `_ot_msg_epic_name_rejected <who> <epic>`. */
export function msgEpicNameRejected(who: string, epic: string): string {
  return `${who}: git rejects the epic's name: ${epic}`;
}

/** `_ot_msg_epic_missing <who> <spec> <epic>`. */
export function msgEpicMissing(who: string, spec: string, epic: string): string {
  return `${who}: ${spec} is built on ${epic}, which is neither here nor on origin; cut it with \`jig spec epic ${spec}\`, or fetch it`;
}

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

/** What `ot_waiting <target>` finds of a write that has not reached its base. */
export interface Waiting {
  readonly branch: string;
  readonly base: string;
  readonly tip: string;
  readonly commits: number;
  readonly pushed: boolean;
  readonly pr: string;
}

/**
 * `ot_waiting <target>` for a reader that holds no `OwnTree` (`jig spec list`): the write of <target> that has not
 * reached its base, or undefined. Local refs and the record, no network.
 */
export async function writeWaiting(ctx: GitCtx, target: Target): Promise<Waiting | undefined> {
  const got = readRecord(ctx.root, target);
  if (!got.ok) return undefined;
  const r = got.rec;
  if (r.merged === "1" || r.ended !== "") return undefined;
  let tip = await gitSha(ctx, `refs/heads/${r.branch}`);
  if (tip === "") tip = await gitSha(ctx, `refs/remotes/origin/${r.branch}`);
  if (tip === "") return undefined;
  const sent = await gitSha(ctx, `refs/remotes/origin/${r.branch}`);
  const pushed = sent !== "" && (await isAncestor(ctx, tip, sent));
  const bref = await gitBaseRef(ctx, r.base);
  let commits = 0;
  if (bref !== "") {
    if ((await isAncestor(ctx, tip, bref)) || (await touchedEqual(ctx, tip, bref))) return undefined;
    commits = (await countCommits(ctx, `${bref}..${tip}`)) ?? 0;
  }
  return { branch: r.branch, base: r.base, tip, commits, pushed, pr: r.pr };
}

export class OwnTree {
  readonly ctx: JigCtx;
  readonly deadline: NetDeadline = { at: undefined };
  readonly forge: Forge;
  readonly lock: Lock;

  // What a write answers (bash's OT_*). `pushed` and `merged` are `0` or `1`, as the record holds them.
  level = "";
  who = "";
  target = "";
  expected = "";
  tree = "";
  branch = "";
  base = "";
  baseRef = "";
  commit = "";
  committed = false;
  commits = 0;
  pushed = "0";
  pr = "";
  merged = "0";
  ended = "";
  sent = "";
  note = "";

  /** The record as last read (OT_R_*). */
  r: WriteRecord = emptyRecord();
  /** What `waiting` found: the tip and the commits above the base (OT_W_*). */
  wTip = "";
  wCommits = 0;

  /** What `judge` found (_OT_J, _OT_J_WHY, _OT_J_TIP, _OT_J_LOCAL), and a tracking ref origin no longer backs. */
  j: Judgement | "" = "";
  jWhy = "";
  jTip = "";
  jLocal = "";
  staleRef = "";

  /** The steps reached a pull request that holds the tip (_OT_SHIP_AT_PR): what a merge may follow. */
  shipAtPr = false;
  /** `ot_take_in_base`: the base's commit taken in, and the files a conflicted merge named. */
  tookIn = "";
  conflicts = "";

  private heads = "";
  private headsState: "" | "known" | "none" | "unknown" = "";
  private held = "";
  private heldRemotes = false;
  private heldState = false;
  private start = "";
  private ffTo = "";
  private ffFrom = "";
  private prSpent = false;
  private cut = "";
  private treeMade = "";
  /** Temporary files this command made, removed by close(). */
  private temps: string[] = [];

  constructor(ctx: JigCtx, err: Lines) {
    this.ctx = ctx;
    this.forge = new Forge(ctx, this.deadline, err);
    this.lock = new Lock(ctx.root, this.deadline);
  }

  // --- small git questions ------------------------------------------------------------------------------------------

  private async git(args: readonly string[], opts?: ExecOpts): Promise<{ code: number; out: string; err: string }> {
    const r = await git(this.ctx, this.ctx.root, args, opts);
    return { code: r.code, out: text(r.stdout), err: text(r.stderr) };
  }

  private async gitIn(dir: string, args: readonly string[], opts?: ExecOpts): Promise<{ code: number; out: string; err: string }> {
    const r = await git(this.ctx, dir, args, opts);
    return { code: r.code, out: text(r.stdout), err: text(r.stderr) };
  }

  /** `_ot_sha <ref>`. */
  sha(ref: string): Promise<string> {
    return gitSha(this.ctx, ref);
  }

  /** `_ot_ancestor <a> <b>`. */
  ancestor(a: string, b: string): Promise<boolean> {
    return isAncestor(this.ctx, a, b);
  }

  /** `jig_base_ref <name>`. */
  baseRefOf(name: string): Promise<string> {
    return gitBaseRef(this.ctx, name);
  }

  /** `ot_touched_equal <tip> <base-ref>`. */
  touchedEqual(tip: string, base: string): Promise<boolean> {
    return touchedEqual(this.ctx, tip, base);
  }

  private defaultBase(): string {
    return cfg(this.ctx, this.ctx.keys, "git.base_branch", "main");
  }

  private async count(range: string): Promise<number> {
    const r = await this.git(["rev-list", "--count", range]);
    if (r.code !== 0) return 0;
    const n = Number(chomp(r.out));
    return Number.isFinite(n) ? n : 0;
  }

  // --- where things are ---------------------------------------------------------------------------------------------

  /** `ot_records_dir`. */
  recordsDir(): string {
    return recordsDir(this.ctx.root);
  }

  /** `_ot_tree_path`: `<git-common-dir>/jig/tree`, the only path a tree is ever removed at. */
  private async treePath(): Promise<string | undefined> {
    const r = await this.git(["rev-parse", "--git-common-dir"]);
    if (r.code !== 0) return undefined;
    const d = paths.fromOs(chomp(r.out));
    const abs = paths.isAbsolute(d) ? d : paths.join(this.ctx.root, d);
    const dir = physicalDir(abs);
    return dir === undefined ? undefined : `${dir}/jig/tree`;
  }

  // --- the lock -----------------------------------------------------------------------------------------------------

  private lockAcquire(who: string): void {
    if (!this.lock.take(who, `${this.recordsDir()}/lock`)) throw new JigError("write-busy", `${who}: ${this.lock.busy}`);
  }

  // --- the tree -----------------------------------------------------------------------------------------------------

  /** `_ot_tree_remove <path>`: through git, `--force`; a leftover git no longer knows goes as housekeeping clears one. */
  private async treeRemove(path: string): Promise<void> {
    await this.git(["worktree", "remove", "--force", path]);
    if (!exists(path)) return;
    if (this.treeRegistered(path)) return;
    clearLeftover(path);
  }

  /** `_ot_tree_registered <path>`: git may still have our tree registered. */
  private treeRegistered(path: string): boolean {
    const gitDir = path.endsWith("/jig/tree") ? path.slice(0, -"/jig/tree".length) : path;
    return globNames(`${gitDir}/worktrees`, "tree").length > 0;
  }

  /** `ot_sweep`: remove a tree a killed write left; silent. */
  async sweep(): Promise<void> {
    const path = await this.treePath();
    if (path === undefined) return;
    if (this.lock.dir !== "") {
      await this.treeRemove(path);
      return;
    }
    if (!exists(path) && !this.treeRegistered(path)) return;
    try {
      if (!this.lock.take("ot-sweep", `${this.recordsDir()}/lock`)) return;
    } catch {
      return;
    }
    await this.treeRemove(path);
    this.lock.release();
  }

  /** `ot_close`: the tree this run made, then the lock; and the temporary files. Safe to call again. */
  async close(): Promise<void> {
    if (this.treeMade !== "" && this.lock.mine()) await this.treeRemove(this.treeMade);
    this.treeMade = "";
    this.lock.release();
    for (const t of this.temps) removeFile(t);
    this.temps = [];
  }

  /** `mktemp "${TMPDIR:-/tmp}/<prefix>.XXXXXX"`, removed by close(). */
  tempFile(prefix: string): string {
    const dir = this.ctx.env["TMPDIR"] ?? "";
    const f = makeTemp(paths.fromOs(dir !== "" ? dir : "/tmp"), prefix);
    this.temps.push(f);
    return f;
  }

  /** Remember a file to remove at close(). */
  cleanupAdd(file: string): void {
    this.temps.push(file);
  }

  // --- steps --------------------------------------------------------------------------------------------------------

  /** `_ot_level <who>`: `agent.git`, refusing an invalid one. */
  private readLevel(who: string): void {
    const v = cfg(this.ctx, this.ctx.keys, "agent.git", "none");
    if (!LEVELS.includes(v)) throw die(`${who}: invalid agent.git: ${v} (expected none|commit|push|pr|merge)`);
    this.level = v;
  }

  /**
   * `ot_begin <who> <target> <revision>`: refused with nothing done at `agent.git` none (git-not-allowed), for a
   * revision already overtaken (stale-revision) and with another write running (write-busy). An empty revision asks
   * for no check of a read the caller made: open() reads the one the write is checked against.
   */
  async begin(who: string, target: Target, revision: string): Promise<void> {
    this.who = who;
    this.target = target;
    this.expected = revision;
    this.readLevel(who);
    if (this.level === "none") throw new JigError("git-not-allowed", msgGitNotAllowed(who));
    if (this.expected !== "" && String(revisionRead(this.ctx.root)) !== this.expected) {
      throw new JigError("stale-revision", `${who}: the clone changed since revision ${this.expected}; read again and retry`);
    }
    this.headsState = "";
    this.heldState = false;
    await this.lockAndSweep(who);
  }

  /** `ot_lock_and_sweep <who>`: the clone's lock (refused write-busy) and a sweep of a tree a killed run left. */
  async lockAndSweep(who: string): Promise<void> {
    this.who = who;
    this.lockAcquire(who);
    await this.sweep();
  }

  /** Forget what origin answered, so the next question asks it again (a new write's `_OT_HEADS_STATE=""`). */
  resetOrigin(): void {
    this.headsState = "";
    this.heldState = false;
  }

  /** `ot_fetch <branch>...`. */
  fetch(...branches: string[]): Promise<void> {
    return this.forge.fetchBranches(this.who, branches);
  }

  /** `_ot_holder <branch>`: the checkout that has <branch> checked out, or "". */
  async holder(branch: string): Promise<string> {
    const r = await this.git(["worktree", "list", "--porcelain"]);
    if (r.code !== 0) return "";
    let p = "";
    for (const line of r.out.split("\n")) {
      if (line.startsWith("worktree ")) p = line.slice(9);
      else if (line.startsWith("branch ") && line.slice(7) === `refs/heads/${branch}`) return p;
    }
    return "";
  }

  /** `_ot_origin_heads`: what origin says its branches are, asked once per write. */
  private async originHeads(): Promise<void> {
    if (this.headsState !== "") return;
    if (!(await this.forge.hasOrigin())) {
      this.heads = "";
      this.headsState = "none";
      return;
    }
    await this.forge.originAccount(this.who, "read");
    const r = await this.forge.gitOrigin(["ls-remote", "--heads", "origin"]);
    if (r.code === 0) {
      this.heads = chomp(r.stdout);
      this.headsState = "known";
    } else {
      this.heads = "";
      this.headsState = "unknown";
    }
  }

  /** `_ot_origin_has <branch>`: 0 origin has it, 1 it does not, 2 no origin or no answer. */
  async originHas(branch: string): Promise<0 | 1 | 2> {
    await this.originHeads();
    if (this.headsState !== "known") return 2;
    return `${this.heads}\n`.includes(`\trefs/heads/${branch}\n`) ? 0 : 1;
  }

  /** `_ot_origin_held`: the commits origin's branches name that are here, as `^<sha>` lines for `rev-list --stdin`. */
  private async originHeld(): Promise<void> {
    if (this.heldState) return;
    this.heldState = true;
    this.held = "";
    this.heldRemotes = false;
    await this.originHeads();
    if (this.headsState !== "known") {
      this.heldRemotes = true;
      return;
    }
    if (this.heads === "") return;
    const shas = this.heads
      .split("\n")
      .map((l) => l.split("\t")[0] ?? "")
      .join("\n");
    const r = await this.git(["cat-file", "--batch-check"], { input: `${shas}\n` });
    for (const line of r.out.split("\n")) {
      const [s = "", type = ""] = line.split(/\s+/);
      if (type === "commit") this.held += `^${s}\n`;
    }
  }

  /** `_ot_not_held <commit> <also-held-or-empty>`: <commit> has something origin does not hold, or git could not say. */
  private async notHeld(commit: string, also: string): Promise<boolean> {
    await this.originHeld();
    const remotes = this.heldRemotes ? ["--not", "--remotes=origin"] : [];
    const input = this.held + (also !== "" ? `^${also}\n` : "");
    const r = await this.git(["rev-list", "-1", commit, ...remotes, "--stdin"], { input });
    if (r.code !== 0) return true;
    return chomp(r.out) !== "";
  }

  /** `_ot_spec_named <id>`: a spec has this id, here, on the write's base, on the default branch, or by its epic. */
  private async specNamed(id: string): Promise<boolean> {
    const rel = `${AI_DIR}/specs/${id}`;
    if (isDir(paths.join(this.ctx.root, rel))) return true;
    for (const ref of [this.baseRef, await this.baseRefOf(this.defaultBase())]) {
      if (ref === "") continue;
      const s = await this.sha(ref);
      if (s !== "" && (await this.git(["cat-file", "-e", `${s}:${rel}`])).code === 0) return true;
    }
    if ((await this.sha(`refs/heads/epic/${id}`)) !== "" || (await this.sha(`refs/remotes/origin/epic/${id}`)) !== "") return true;
    return (await this.originHas(`epic/${id}`)) === 0;
  }

  /** `_ot_free_name <branch>`: <branch>-2, -3, …, the first neither here nor on origin, nor another spec's. */
  async freeName(branch: string): Promise<string> {
    for (let n = 2; ; n++) {
      const name = `${branch}-${n}`;
      if ((await this.sha(`refs/heads/${name}`)) !== "" || (await this.sha(`refs/remotes/origin/${name}`)) !== "") continue;
      if ((await this.originHas(name)) === 0) continue;
      if (name.startsWith("spec/")) {
        if (!(await this.specNamed(name.slice(5)))) return name;
      } else return name;
    }
  }

  /**
   * `ot_judge <branch> <base>`: what a write finds on <branch>, the one answer a write's resolve and `jig writes ship`
   * both act on. Sets `j`, `jWhy`, `jTip`, `jLocal` and `staleRef`. Refuses with nothing written: branch-diverged, what
   * refuseWhatIsNotJigs refuses, and write-still-waits for edits that never reached origin above a write that is over
   * because it was closed or dropped.
   */
  async judge(branch: string, base: string): Promise<void> {
    let recBaseRef = "";
    let remoteSha = "";
    let staleSha = "";
    let wasPushed = false;
    let recPr = "";
    let recMerged = "0";
    let recPushed = "0";
    let recCommit = "";
    let recEnded = "";
    let recSent = "";
    this.j = "";
    this.jWhy = "";
    this.jTip = "";
    this.staleRef = "";
    if (this.r.branch !== "" && this.r.branch === branch) {
      recPr = this.r.pr;
      recMerged = this.r.merged;
      recPushed = this.r.pushed;
      recCommit = this.r.commit;
      recEnded = this.r.ended;
      recSent = this.r.sent;
      if (this.r.base !== base) recBaseRef = await this.baseRefOf(this.r.base);
    }

    const had = await this.originHas(branch);
    if (had === 0) {
      await this.forge.fetchBranches(this.who, [branch]);
    } else if (had === 1) {
      staleSha = await this.sha(`refs/remotes/origin/${branch}`);
      if (staleSha !== "") {
        wasPushed = true;
        this.staleRef = `refs/remotes/origin/${branch}`;
      }
      if (recPushed === "1") wasPushed = true;
    }

    const baseRef = await this.baseRefOf(base);
    if (baseRef === "") throw die(`${this.who}: ${base} exists neither here nor on origin`);
    const defaultRef = await this.baseRefOf(this.defaultBase());

    this.jLocal = await this.sha(`refs/heads/${branch}`);
    if (
      had === 1 &&
      !wasPushed &&
      recSent !== "" &&
      this.jLocal !== "" &&
      (await this.ancestor(recSent, this.jLocal)) &&
      !(await this.ancestor(recSent, baseRef)) &&
      (defaultRef === "" || !(await this.ancestor(recSent, defaultRef))) &&
      (recBaseRef === "" || !(await this.ancestor(recSent, recBaseRef)))
    ) {
      wasPushed = true;
    }
    if (this.staleRef === "") remoteSha = await this.sha(`refs/remotes/origin/${branch}`);
    let tip = this.jLocal;
    if (remoteSha !== "") {
      if (this.jLocal === "" || (await this.ancestor(this.jLocal, remoteSha))) tip = remoteSha;
      else if (!(await this.ancestor(remoteSha, this.jLocal))) {
        throw new JigError("branch-diverged", `${this.who}: ${branch} and origin/${branch} have diverged; reconcile them, or merge the pull request, then try again`);
      }
    }

    await this.refuseWhatIsNotJigs(branch, this.r.branch, this.r.commit, base);

    this.jTip = tip;
    if (tip === "") {
      this.j = "none";
      return;
    }
    if (await this.ancestor(tip, baseRef)) {
      this.j = "ff";
      return;
    }
    let sent = remoteSha !== "" ? remoteSha : staleSha;
    if (recMerged === "1") this.jWhy = "merged";
    else if (recEnded !== "") this.jWhy = recEnded;
    else if ((defaultRef !== "" && (await this.ancestor(tip, defaultRef))) || (recBaseRef !== "" && (await this.ancestor(tip, recBaseRef)))) this.jWhy = "landed";
    else if (recPr !== "") {
      const state = await this.forge.prState(recPr);
      if (state === "closed") this.jWhy = "closed";
      else if (state === "merged") {
        if (await this.tipWasSent(tip, sent, recPushed, recCommit)) this.jWhy = "merged";
        else {
          this.j = "spent";
          return;
        }
      }
    }
    if (this.jWhy === "" && ((await this.touchedEqual(tip, baseRef)) || (recBaseRef !== "" && (await this.touchedEqual(tip, recBaseRef))))) this.jWhy = "landed";
    if (this.jWhy === "" && had === 1 && wasPushed) this.jWhy = "dropped";
    if (this.jWhy === "") {
      this.j = "top";
      return;
    }
    this.j = "gone";
    if (this.jWhy !== "closed" && this.jWhy !== "dropped") return;
    if (sent === "" && recPushed === "1") sent = recCommit;
    if (sent === "") sent = recSent;
    if (sent === "" || this.jLocal === "") return;
    const r = await this.git(["rev-list", "--count", `${sent}..${this.jLocal}`]);
    const n = r.code === 0 ? Number(chomp(r.out)) || 0 : 0;
    if (n <= 0) return;
    const state = this.jWhy === "closed" ? "above edits whose pull request was closed unmerged" : "above edits origin no longer has";
    throw new JigError(
      "write-still-waits",
      `${this.who}: ${branch} has ${n} edit(s) that never reached origin, ${state}; Jig neither sends them out with those nor leaves them where nobody sees them wait. Move them to a branch of your own (git branch -m ${branch} <name>), then try again`,
    );
  }

  /** `ot_tip_was_sent <tip> <origin's-ref-sha> <record-pushed> <record-commit>`. */
  private async tipWasSent(tip: string, sent: string, recPushed: string, recCommit: string): Promise<boolean> {
    if (sent !== "" && (await this.ancestor(tip, sent))) return true;
    return recPushed === "1" && recCommit === tip;
  }

  /**
   * `ot_refuse_what_is_not_jigs <branch> <record-branch> <record-commit> <base>`: a write publishes only its own
   * commits. A local tip the record does not name, with commits origin does not hold, is a person's; a base origin does
   * not have would carry out whatever is on it.
   */
  private async refuseWhatIsNotJigs(branch: string, recBranch: string, recCommit: string, base: string): Promise<void> {
    let localSha = await this.sha(`refs/heads/${branch}`);
    const hasOrigin = await this.forge.hasOrigin();
    if (localSha !== "" && (recBranch !== branch || recCommit !== localSha)) {
      const own = await this.sha(`refs/remotes/origin/${branch}`);
      if (await this.notHeld(localSha, own)) {
        const baseRef = await this.baseRefOf(base);
        for (const ref of [baseRef, await this.baseRefOf(this.defaultBase())]) {
          if (ref !== "" && (await this.ancestor(localSha, ref))) {
            localSha = "";
            break;
          }
        }
        if (localSha !== "" && recBranch !== branch && baseRef !== "" && (await this.touchedEqual(localSha, baseRef))) localSha = "";
        if (localSha !== "") throw new JigError("branch-has-other-commits", msgOtherCommits(this.who, branch, hasOrigin));
      }
    }
    if (this.level !== "commit" && hasOrigin) {
      const rc = await this.originHas(base);
      if (rc === 1 || (rc === 2 && (await this.sha(`refs/remotes/origin/${base}`)) === "")) {
        throw new JigError(
          "base-not-on-origin",
          `${this.who}: ${base} is not on origin, so a branch cut from it would carry out whatever is on it and no pull request could open into it; push ${base} yourself, then try again`,
        );
      }
    }
  }

  /** `_ot_plan_move <new> <old-or-empty>`. */
  private planMove(to: string, from: string): void {
    if (from === "") this.start = to;
    else if (to !== from) {
      this.ffTo = to;
      this.ffFrom = from;
    }
  }

  /**
   * `_ot_resolve <wanted> <base>`: which branch this write goes on, and from what. The branch the record names, whatever
   * base it was written for, and <wanted> with no record; by judge()'s answer. Nothing moves here.
   */
  private async resolve(wanted: string, base: string): Promise<void> {
    this.base = base;
    this.ffTo = "";
    this.ffFrom = "";
    this.staleRef = "";
    this.prSpent = false;
    let branch = wanted;
    const got = readRecord(this.ctx.root, this.target);
    this.r = got.rec;
    if (got.ok) branch = this.r.branch;
    if ((await this.git(["check-ref-format", "--branch", branch])).code !== 0) throw die(`${this.who}: git rejects the branch name: ${branch}`);
    const holder = await this.holder(branch);
    if (holder !== "") throw new JigError("branch-checked-out", msgCheckedOut(this.who, branch, holder));

    await this.judge(branch, base);
    this.baseRef = await this.baseRefOf(base);
    this.branch = branch;
    this.start = "";
    switch (this.j) {
      case "none":
        this.start = await this.sha(this.baseRef);
        break;
      case "ff":
        this.planMove(await this.sha(this.baseRef), this.jLocal);
        this.prSpent = true;
        break;
      case "gone":
        this.branch = await this.freeName(wanted);
        this.start = await this.sha(this.baseRef);
        break;
      default:
        if (this.r.base !== "" && this.r.base !== base) {
          const pr = this.j === "top" ? this.r.pr : "";
          throw new JigError("write-still-waits", msgStillWaits(this.who, branch, this.r.base, pr, base, this.target));
        }
        if (this.j === "spent") this.prSpent = true;
        this.planMove(this.jTip, this.jLocal);
    }
  }

  /**
   * `ot_tree_add <start> <branch>`: add Jig's tree under the lock this run holds, detached at <start> when given, else
   * on the existing <branch>. Sets `tree`.
   */
  async treeAdd(start: string, branch: string): Promise<void> {
    const path = await this.treePath();
    if (path === undefined) throw die(`${this.who}: cannot find the git directory`);
    const parent = paths.dirname(path);
    if (!makeDirsOk(parent)) throw die(`${this.who}: cannot create ${parent}`);
    if (exists(path)) {
      const isTree = isFile(`${path}/.git`) && (await this.gitIn(path, ["rev-parse", "--git-dir"])).code === 0;
      if (!this.lock.mine() || isTree) throw new JigError("write-busy", `${this.who}: another write has the tree at ${path}; try again in a moment`);
      throw new JigError("tree-in-the-way", `${this.who}: ${path} is what an unfinished write left, and git will not remove it; delete that directory, then try again`);
    }
    const r = start !== "" ? await this.git(["worktree", "add", "-q", "--detach", path, start]) : await this.git(["worktree", "add", "-q", path, branch]);
    const out = chomp(r.err + r.out);
    if (r.code !== 0 && out.includes("already exists")) throw new JigError("write-busy", `${this.who}: another write has the tree at ${path}; try again in a moment`);
    if (r.code !== 0 && !isFile(`${path}/.git`)) {
      if (/already.*checked out/s.test(out) || out.includes("already used by worktree")) {
        throw new JigError("branch-checked-out", `${this.who}: ${branch} was checked out elsewhere just now; try again: ${out}`);
      }
      throw die(`${this.who}: could not add a tree for ${branch}: ${out}`);
    }
    this.treeMade = path;
    const resolved = physicalDir(path);
    if (resolved === undefined) throw die(`${this.who}: cannot resolve ${path}`);
    this.tree = resolved;
  }

  /** `ot_open <wanted-branch> <base>`: resolve the branch and add the tree; a new branch is cut only at the commit. */
  async open(wanted: string, base: string): Promise<void> {
    await this.resolve(wanted, base);
    this.cut = this.start;
    await this.treeAdd(this.start, this.branch);
    if (this.ffTo !== "") {
      const r = await this.gitIn(this.tree, ["read-tree", "-m", "-u", "HEAD", this.ffTo]);
      if (r.code !== 0) throw die(`${this.who}: could not bring the tree to ${this.ffTo}: ${chomp(r.err + r.out)}`);
    }
    if (this.expected === "") this.expected = String(revisionRead(this.ctx.root));
  }

  /** `[ -n "$_OT_CUT" ]`: the branch of this write is new, cut only at the commit; what the tree holds is the base's. */
  get isNewBranch(): boolean {
    return this.cut !== "";
  }

  /** `${_OT_FF_TO:-HEAD}`: the commit the tree's files stand at, a branch that catches up showing its new tip already. */
  get readTip(): string {
    return this.ffTo !== "" ? this.ffTo : "HEAD";
  }

  /** `ot_claim`: the revision claim of every write. */
  claim(): void {
    const rc = revisionClaim(this.ctx.root, this.ctx.clock, Number(this.expected));
    if (rc === "stale") throw new JigError("stale-revision", `${this.who}: the clone changed since revision ${this.expected}; read again and retry`);
    if (rc === "unwritable") throw die(`${this.who}: cannot claim the clone revision in ${revisionDir(this.ctx.root)}`);
  }

  /** `ot_commit <message-file> <path>...`: commit the paths named, in the tree; hooks run, and a refusal is commit-refused. */
  async commitPaths(messageFile: string, pathsToAdd: readonly string[]): Promise<void> {
    if ((await this.gitIn(this.tree, ["add", "-A", "--", ...pathsToAdd])).code !== 0) throw die(`${this.who}: could not stage the change in ${this.tree}`);
    if (this.ffTo !== "") {
      if ((await this.gitIn(this.tree, ["update-ref", "HEAD", this.ffTo, this.ffFrom])).code !== 0) throw die(`${this.who}: could not move ${this.branch} to ${this.ffTo}`);
      this.ffTo = "";
    }
    this.committed = false;
    if ((await this.gitIn(this.tree, ["diff", "--cached", "--quiet"])).code !== 0) {
      if (this.cut !== "") {
        const s = await this.gitIn(this.tree, ["switch", "-q", "-c", this.branch]);
        if (s.code !== 0) throw die(`${this.who}: could not cut ${this.branch}: ${chomp(s.err + s.out)}`);
      }
      const c = await this.gitIn(this.tree, ["commit", "-q", "-F", messageFile]);
      if (c.code !== 0) throw new JigError("commit-refused", `${this.who}: git commit was refused on ${this.branch}:\n${chomp(c.err + c.out)}`);
      this.committed = true;
      if (this.staleRef !== "") {
        await this.git(["update-ref", "-d", this.staleRef]);
        this.staleRef = "";
      }
    }
    this.commit = await this.sha(`refs/heads/${this.branch}`);
    this.recordChanged();
  }

  /**
   * `ot_take_in_base`: merge the base, as `baseRef` reads it, into the tree, uncommitted. False when the merge conflicts,
   * with nothing merged and `conflicts` naming the files.
   */
  async takeInBase(): Promise<boolean> {
    this.tookIn = "";
    this.conflicts = "";
    const base = await this.sha(this.baseRef);
    if (base === "") throw die(`${this.who}: ${this.baseRef} names no commit to take in`);
    if (this.ffTo !== "") {
      if ((await this.gitIn(this.tree, ["update-ref", "HEAD", this.ffTo, this.ffFrom])).code !== 0) throw die(`${this.who}: could not move ${this.branch} to ${this.ffTo}`);
      this.ffTo = "";
    }
    if (this.cut !== "") {
      const s = await this.gitIn(this.tree, ["switch", "-q", "-c", this.branch]);
      if (s.code !== 0) throw die(`${this.who}: could not cut ${this.branch}: ${chomp(s.err + s.out)}`);
      this.cut = "";
    }
    const m = await this.gitIn(this.tree, ["merge", "-q", "--no-commit", "--no-ff", base]);
    if (m.code !== 0) {
      const d = await this.gitIn(this.tree, ["-c", "core.quotepath=off", "diff", "--name-only", "--diff-filter=U"]);
      this.conflicts = d.code === 0 ? chomp(d.out) : "";
      await this.gitIn(this.tree, ["merge", "--abort"]);
      if (this.conflicts === "") throw die(`${this.who}: could not take ${this.base} in: ${chomp(m.err + m.out)}`);
      return false;
    }
    if ((await this.gitIn(this.tree, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code !== 0) return true;
    this.tookIn = base;
    return true;
  }

  /** `jig_record_changed`: a Jig write landed. The status page's redraw waits for the status port. */
  recordChanged(): void {
    const raised = revisionBump(this.ctx.root, this.ctx.clock);
    pageDirty();
    if (!raised.raised && raised.warning !== undefined) this.forge.warn(raised.warning);
  }

  // --- shipping -----------------------------------------------------------------------------------------------------

  /**
   * `_ot_capture <step>`: run a ship step that may die, keeping everything it said — its lines, its warnings and its
   * refusal without the `jig: error: ` it dies with — and whether it ended well.
   */
  async capture(step: (p: Lines) => Promise<void>): Promise<{ ok: boolean; text: string }> {
    let buf = "";
    const p: Lines = (t) => {
      buf += t;
    };
    const sink = this.forge.sink;
    this.forge.sink = p;
    let ok = true;
    try {
      await step(p);
    } catch (e) {
      ok = false;
      buf += `jig: error: ${e instanceof Error ? e.message : String(e)}\n`;
    } finally {
      this.forge.sink = sink;
    }
    const lines = buf.split("\n").map((l) => (l.startsWith("jig: error: ") ? l.slice("jig: error: ".length) : l));
    return { ok, text: chomp(lines.join("\n")) };
  }

  /** `_ot_on_origin <branch> <commit>`: origin's ref, as of the last fetch or push, holds it. */
  private async onOrigin(branch: string, commit: string): Promise<boolean> {
    const sent = await this.sha(`refs/remotes/origin/${branch}`);
    return sent !== "" && commit !== "" && (await this.ancestor(commit, sent));
  }

  /** `_ot_pushed_now`: whether origin holds the write's tip, never carried from the record. */
  private async pushedNow(): Promise<void> {
    this.pushed = (await this.onOrigin(this.branch, this.commit)) ? "1" : "0";
  }

  /**
   * `_ot_ship_steps <title> <body-file>`: push, then the pull request, each as far as the level allows, leaving
   * `pushed`, `pr`, `note` and `shipAtPr`. A failure here is an answer, not a refusal: the commit stands and waits.
   */
  async shipSteps(title: string, bodyFile: string): Promise<void> {
    this.note = "";
    this.shipAtPr = false;
    await this.pushedNow();
    this.commits = await this.count(`${this.baseRef}..refs/heads/${this.branch}`);
    if (this.commits <= 0) return;
    if (this.level === "commit") {
      this.note = `agent.git is commit: pushing ${this.branch} is yours`;
      return;
    }
    if (!(await this.forge.hasOrigin())) {
      this.note = `this clone has no origin: pushing ${this.branch} is yours`;
      return;
    }
    const steps: Array<(p: Lines) => Promise<void>> = [
      async () => this.forge.shipRequireCommits(this.who, this.branch, this.base, (n) => this.baseRefOf(n)),
      async () => this.forge.shipAccount(this.who, this.level),
    ];
    for (const step of steps) {
      const c = await this.capture(step);
      if (!c.ok) {
        this.note = c.text;
        return;
      }
    }
    const push = await this.capture((p) => this.forge.shipPush(this.who, this.branch, p));
    if (!push.ok) {
      this.note = push.text;
      return;
    }
    this.pushed = "1";
    if (this.level === "push") {
      this.note = "agent.git is push: the pull request is yours";
      return;
    }
    const pr = await this.capture(async (p) => {
      await this.forge.shipPr(this.who, this.branch, this.base, title, bodyFile, p);
    });
    if (!pr.ok) {
      this.note = pr.text;
      return;
    }
    let url = "";
    for (const line of pr.text.split("\n")) {
      const m = /^pr ([^ ]*)/.exec(line);
      if (m !== null) url = m[1] as string;
    }
    if (url === "") {
      this.note = "no forge available: the pull request is yours";
      return;
    }
    this.pr = url;
    this.shipAtPr = true;
    if (this.level === "merge") this.note = `a write does not wait for CI: \`jig writes ship ${this.target}\` merges it once CI passed`;
  }

  /**
   * `ot_ship <title> <body-text>`: after a commit, write the record, then carry it on and write it again. Nothing to
   * record when the branch carries nothing.
   */
  async ship(title: string, body: string): Promise<void> {
    this.pushed = "0";
    this.pr = "";
    this.merged = "0";
    this.ended = "";
    this.sent = "";
    const got = readRecord(this.ctx.root, this.target);
    this.r = got.rec;
    if (got.ok && this.r.branch === this.branch) {
      this.sent = this.r.sent;
      if (this.r.base === this.base && this.r.merged !== "1" && this.r.ended === "") {
        if (!this.prSpent) this.pr = this.r.pr;
      }
    }
    await this.pushedNow();
    this.commits = await this.count(`${this.baseRef}..refs/heads/${this.branch}`);
    if (this.commits <= 0) return;
    await this.recordWrite(this.target);
    const msg = this.tempFile("jig-owntree");
    const bodyFile = `${msg}.body`;
    this.cleanupAdd(bodyFile);
    writeText(msg, `${title}\n`);
    writeText(bodyFile, `${body}\n`);
    await this.shipSteps(title, bodyFile);
    removeFile(msg);
    removeFile(bodyFile);
    await this.recordWrite(this.target);
  }

  // --- the record ---------------------------------------------------------------------------------------------------

  /** `ot_record_read <target>`: `r` from its record; false with none. */
  recordRead(target: Target): boolean {
    const got = readRecord(this.ctx.root, target);
    this.r = got.rec;
    return got.ok;
  }

  /**
   * `ot_record_write <target>`: the record from what this write holds, moved into place whole, and the revision raised.
   * `sent` is the tip when origin holds it, else what origin's ref of the branch holds below it, else what the caller
   * carried.
   */
  async recordWrite(target: Target): Promise<void> {
    const file = recordFile(this.ctx.root, target);
    if (file === undefined) throw die(`${this.who}: not a target: ${target}`);
    if (this.pushed === "1") this.sent = this.commit;
    else {
      const ref = await this.sha(`refs/remotes/origin/${this.branch}`);
      if (ref !== "" && this.commit !== "" && (await this.ancestor(ref, this.commit))) this.sent = ref;
    }
    putRecord(
      file,
      { branch: this.branch, base: this.base, commit: this.commit, pushed: this.pushed, pr: this.pr, merged: this.merged, ended: this.ended, sent: this.sent },
      ownPid(),
    );
    this.recordChanged();
  }

  /** `ot_record_over <target>`: say in its record that the write is over, from the record as read and `jWhy`. */
  async recordOver(target: Target): Promise<void> {
    this.branch = this.r.branch;
    this.base = this.r.base;
    this.commit = this.r.commit;
    this.pushed = this.r.pushed;
    this.pr = this.r.pr;
    this.merged = this.r.merged;
    this.ended = this.r.ended;
    this.sent = this.r.sent;
    if (this.jWhy === "merged") this.merged = "1";
    else this.ended = this.jWhy;
    await this.recordWrite(target);
  }

  /** `ot_targets`. */
  targets(): Target[] {
    return recordTargets(this.ctx.root);
  }

  // --- what a reader sees -------------------------------------------------------------------------------------------

  /**
   * `ot_waiting <target>`: true while its write has not reached its base, with `r`, `wTip` and `wCommits` set. Local
   * refs and the record, no network.
   */
  async waiting(target: Target): Promise<boolean> {
    if (!this.recordRead(target)) return false;
    if (this.r.merged === "1" || this.r.ended !== "") return false;
    this.wTip = await this.sha(`refs/heads/${this.r.branch}`);
    if (this.wTip === "") this.wTip = await this.sha(`refs/remotes/origin/${this.r.branch}`);
    if (this.wTip === "") return false;
    this.r.pushed = (await this.onOrigin(this.r.branch, this.wTip)) ? "1" : "0";
    const baseRef = await this.baseRefOf(this.r.base);
    this.wCommits = 0;
    if (baseRef !== "") {
      if ((await this.ancestor(this.wTip, baseRef)) || (await this.touchedEqual(this.wTip, baseRef))) return false;
      this.wCommits = await this.count(`${baseRef}..${this.wTip}`);
    }
    return true;
  }

  /** `ot_waiting_json <target>`: the waiting write's object without its closing brace, or "" when none waits. */
  async waitingJson(target: Target): Promise<string> {
    if (!(await this.waiting(target))) return "";
    return (
      `{"target":${jsonQuote(target)},"branch":${jsonQuote(this.r.branch)},"base":${jsonQuote(this.r.base)},"commit":${jsonQuote(this.wTip)}` +
      `,"commits":${this.wCommits},"pushed":${this.r.pushed === "1" ? "true" : "false"},"pr":${jsonStrOrNull(this.r.pr)},"merged":false`
    );
  }

  /** `ot_answer_json`: what a write answers, the one object all of them share. */
  answerJson(): string {
    return (
      `{"target":${jsonQuote(this.target)},"branch":${jsonQuote(this.branch)},"base":${jsonQuote(this.base)},"commit":${jsonStrOrNull(this.commit)}` +
      `,"commits":${this.commits},"pushed":${this.pushed === "1" ? "true" : "false"},"pr":${jsonStrOrNull(this.pr)}` +
      `,"merged":${this.merged === "1" ? "true" : "false"},"committed":${this.committed ? "true" : "false"},"level":${jsonQuote(this.level)}` +
      `,"note":${jsonStrOrNull(this.note)}}`
    );
  }

  /** `ot_answer_text`: the same for a person. */
  answerText(): string {
    let t = `branch: ${this.branch} (into ${this.base})\n`;
    t += `commit: ${this.commit !== "" ? this.commit : "none"}\n`;
    t += `pushed: ${this.pushed === "1" ? "yes" : "no"}\n`;
    t += `pull request: ${this.pr !== "" ? this.pr : "none"}\n`;
    t += `merged: ${this.merged === "1" ? "yes" : "no"}\n`;
    if (this.note !== "") t += `note: ${this.note}\n`;
    return t;
  }

  // --- setters for a caller that carries a write on (`jig writes ship`) ---------------------------------------------

  /** Resume a write from its record: what `jig writes ship` sets before the ship steps. */
  resumeFrom(branch: string, base: string, tip: string, commits: number, baseRef: string): void {
    this.branch = branch;
    this.base = base;
    this.commit = tip;
    this.committed = false;
    this.commits = commits;
    this.pushed = this.r.pushed;
    this.pr = this.r.pr;
    this.merged = "0";
    this.ended = "";
    this.sent = this.r.sent;
    this.baseRef = baseRef;
  }
}
