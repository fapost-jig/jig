// Landing a task on the staging branch (scripts/lib/land.sh; adr-20261111-a-task-lands-on-staging-through-its-pull-request):
// the task's pull request into `git.staging_branch`, opened by `jig task ship`, merged on the forge when it merges
// cleanly, and merged directly into the staging branch only when it conflicts — in a temporary worktree of that branch
// fetched fresh from origin, never in the person's checkout, the conflict resolved there by the agent, the result pushed
// without force and pushed again from a fresh fetch when origin has moved. Its one entry is `Landing.land`, which
// `jig task land` and `jig task ship` at `merge` both call. One landing is cut into phases that take their inputs as arguments
// (`gates`, `fetched`, `approvalGate`, `send`, `resolved`, with the decisions `approvalVerdict`, `landArgs` and `humanAnswer` on
// data), so that each is tested alone (convention-test-layers); `land` runs them in order.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { die, JigError, asFailureCode } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge, firstLine } from "../forge/forge.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { blobHash } from "../git/hash.ts";
import { branchCarriesStaging } from "../git/carries.ts";
import type { TaskBranch } from "../git/carries.ts";
import { baseRef } from "../git/refs.ts";
import { cfgBool } from "../housekeeping/branches.ts";
import { worktreeRoot } from "../housekeeping/worktree.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { ForgeFailed, PrdoForge } from "../prdo/read.ts";
import { epicsCarried, fetchEpics, unfinishedText } from "../staging/epics.ts";
import type { CarriedEpic } from "../staging/epics.ts";
import { forgeCacheNote } from "../staging/forgecache.ts";
import { stagingInUse } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { appendTaskFile, taskIdsWithState } from "../storage/tasks.ts";
import { worktreeLeftover } from "../storage/pr.ts";
import { cloneRoot, revisionClaim, revisionDir, revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { removeQuiet } from "../storage/taskfiles.ts";
import { makeTempFile } from "../storage/verify-files.ts";
import { exists, isDir, isFile, makeDirsOk, physicalDir, putFile, readText } from "../storage/taskwrite.ts";
import { landCommandRefusal, landKey, shipGates } from "./actions.ts";
import { bootstrapWorktree, landingTree, lendingCheckout, lockTexts, recordedShares } from "./bootstrap.ts";
import { runUnattended } from "./gate.ts";
import { taskBase } from "./current.ts";
import { stateGet, workspaceDir } from "./read.ts";
import { shipGit } from "./route.ts";
import type { Out } from "./shipsteps.ts";
import { taskJsonOne } from "./json.ts";
import { recordedBranch, templateBranch, branchTemplate } from "./template.ts";
import { taskUsage } from "./usage.ts";
import { guard, recordChanged, rewriteState, validField, validRevision } from "./write.ts";
import type { Say } from "./write.ts";

/** How many times one run pushes the staging branch before it gives up on an origin that keeps moving. */
const PUSHES = 3;

/** What the agent's `jig task land` takes at git level `pr`, as an advice names it (with the space before it). */
const ASKED = ' --asked "<their words>"';

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

function nonEmpty(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** `_task_other_branch_text_v <who> <id> <pr> <into> <staging> <base-branch>`. */
export function otherBranchText(who: string, id: string, pr: string, into: string, staging: string, baseBranch: string): string {
  let t = `${who}: ${pr} goes into ${into}, not ${staging}; landing is for a pull request into the staging branch`;
  if (into === baseBranch) t += `; merge it: jig task merge-pr ${id} --by human`;
  return t;
}

/** A temporary file of the landing, removed when it ends. */
function tempFile(ctx: JigCtx, prefix: string, data: string): string {
  const dir = bashTempDir(ctx.env).replace(/\/+$/, "") || "/";
  const f = makeTempFile(dir, prefix);
  if (f === undefined) throw die(`cannot make a temporary file in ${dir}`);
  putFile(f, data, `${f}.tmp`);
  return f;
}

/** What the gates of a landing found out, handed on to the phases that fetch, review and send. */
export interface LandFacts {
  /** `git.staging_branch`. */
  readonly staging: string;
  /** The base the task was cut from; the same as `baseBranch` here (a task of an epic is refused). */
  readonly base: string;
  /** `git.base_branch`. */
  readonly baseBranch: string;
  /** The task's recorded branch. */
  readonly branch: string;
  /** The task's pull request. */
  readonly pr: string;
  /** The branch the pull request goes into, as recorded or as the forge said. */
  readonly into: string;
  /** What a person's landing writes to `pr_into` once it sends (the forge's answer); "" when nothing is to be written. */
  readonly recordInto: string;
  /** `git.staging_review`. */
  readonly review: string;
  /** The person's word to land without review, given now or standing from before the conflict stop. */
  readonly without: boolean;
  /** The word is the agent's attempt's to forget at the end of the landing. */
  readonly wordTracked: boolean;
}

/** What `approvalVerdict` decided. */
export interface Verdict {
  /** The pull request may land now. */
  readonly land: boolean;
  /** What is said, with its newline; "" for nothing. */
  readonly line: string;
  /** `Landing.rc` when it does not land: 0 or 3. */
  readonly rc: number;
  /** The failure code beside a `not landed:` line; "" for none. */
  readonly code: string;
  /** Why it lands without an approval, for its comment; "" when it has one. */
  readonly without: string;
  /** The person's word is written down for the conflict stop and its `--resolved` (the agent's landing only). */
  readonly keepWord: boolean;
}

/**
 * `_land_approval_gate`'s decision on data: <approval> is what the forge said of the pull request (`undefined` when
 * git.staging_review is `none`, which never asks), <without> the person's word, <nobodyAnswers> an unattended run of the
 * task. An approved pull request lands; so does one the person's word lands without review (not under `require`, which
 * the gates refused before); under `require`, in an unattended run and for a person's landing without the word it waits,
 * each its own way; anywhere else the agent asks the person (exit 3), <asked> being what the command it names needs besides.
 */
export function approvalVerdict(o: {
  who: string;
  id: string;
  pr: string;
  review: string;
  approval: { state: string; pending: readonly string[] } | undefined;
  without: boolean;
  byHuman: boolean;
  nobodyAnswers: boolean;
  asked?: string;
}): Verdict {
  const { who, id, pr } = o;
  if (o.review === "none") {
    return { land: true, line: `${who}: landing ${pr} without an approval: git.staging_review is none\n`, rc: 0, code: "", without: "git.staging_review is none", keepWord: false };
  }
  const a = o.approval ?? { state: "unknown", pending: [] };
  if (a.state === "approved") return { land: true, line: "", rc: 0, code: "", without: "", keepWord: false };
  let why: string;
  if (a.state === "changes") why = "changes requested";
  else if (a.state === "waiting") why = a.pending.length > 0 ? `waiting for ${listWords(a.pending)}` : "waiting for more approvals";
  else if (a.state === "none") why = "no review";
  else why = "the forge cannot say";
  if (o.without) {
    return {
      land: true,
      line: `${who}: landing ${pr} without an approval (${why}), at the person's word (--without-review)\n`,
      rc: 0,
      code: "",
      without: "at the person's word",
      keepWord: !o.byHuman,
    };
  }
  const waits = (line: string): Verdict => ({ land: false, line, rc: 0, code: "not-approved", without: "", keepWord: false });
  if (o.review === "require") return waits(`not landed: ${pr} is not approved (${why}) and git.staging_review is require; ${id} waits for review\n`);
  if (o.nobodyAnswers) return waits(`not landed: ${pr} is not approved (${why}) and an unattended run waits; ${id} waits for review\n`);
  if (o.byHuman) return waits(`not landed: ${pr} is not approved (${why}); land it without review, or wait for review\n`);
  return {
    land: false,
    line: `${who}: ${pr} is not approved (${why}). Ask the person: land without review — jig task land ${id} --without-review${o.asked ?? ""} — or wait for review (the pull request stays open)\n`,
    rc: 3,
    code: "",
    without: "",
    keepWord: false,
  };
}

/** One landing: what land.sh keeps in its process globals (`_LAND_*`). */
export class Landing {
  /** `_LAND_RC`: 0 landed or an ordinary "not landed", 3 a person decides, 5 a conflict waits for the agent. */
  rc = 0;
  /** `_LAND_CODE`: the failure code beside a `not landed:` line. */
  code = "";
  /** `_LAND_OUTCOME`: `landed` or `already-landed`; empty when it did not land. */
  outcome = "";
  /** `_LAND_WITHOUT`: why the pull request lands without an approval, for its comment. */
  without = "";
  /** `_LAND_BY_HUMAN`: a person pressed the button. */
  readonly byHuman: boolean;
  /** `_LAND_EXPECTED`: the revision a person's landing claims right before it first sends anything; "" for none. */
  readonly expected: string;
  /** The person's words that asked for this landing (`--asked`); "" when nobody did. */
  readonly asked: string;
  private keepWord = false;
  /** Whether this landing took the person's word as its own (what `land` forgets at its end). */
  private tracked = false;

  private readonly ctx: JigCtx;
  private readonly forge: Forge;
  private readonly out: Out;
  private readonly err: Say;
  /** Told what the landing is at, in the words of a ship's own step. */
  private readonly onStep: (step: "waits for CI" | "merges") => void;

  constructor(ctx: JigCtx, forge: Forge, out: Out, err: Say, opts: { byHuman?: boolean; expected?: string; asked?: string; onStep?: (step: string) => void } = {}) {
    this.ctx = ctx;
    this.forge = forge;
    this.out = out;
    this.err = err;
    this.byHuman = opts.byHuman === true;
    this.expected = opts.expected ?? "";
    this.asked = opts.asked ?? "";
    this.onStep = opts.onStep ?? (() => undefined);
  }

  /** `_land_refuse <code> <message>`: a coded refusal for a person's landing, a plain one for the agent's. */
  private refuse(code: string, message: string): JigError {
    return this.byHuman ? new JigError(asFailureCode(code), message) : die(message);
  }

  /** `_land_nobody_answers <id>`. */
  private nobodyAnswers(id: string): boolean {
    return !this.byHuman && runUnattended(this.ctx, id);
  }

  private async gitIn(dir: string, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
    const r = await git(this.ctx, dir, args);
    return { code: r.code, out: text(r.stdout), err: text(r.stderr) };
  }

  /** `_land_git <tree> <args>...`: git in the temporary tree with rerere on. */
  private landGit(tree: string, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
    return this.gitIn(tree, ["-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=true", ...args]);
  }

  private noteFile(id: string): string {
    return paths.join(workspaceDir(this.ctx, id), "land-note.md");
  }

  private conflictsFile(id: string): string {
    return paths.join(workspaceDir(this.ctx, id), "land-conflicts");
  }

  private withoutFile(id: string): string {
    return paths.join(workspaceDir(this.ctx, id), "land-without-review");
  }

  /** What an advice adds to the agent's `jig task land`: the person's words below git level `merge`. */
  private async needsAsked(id: string): Promise<string> {
    return this.byHuman || (await shipGit(this.ctx, id)).level === "merge" ? "" : ASKED;
  }

  /**
   * A person's landing met a conflict: how the agent comes to land it, by its git level. <merge> is what is said where the
   * agent needs nobody's word, <asks> what goes around the command where it does.
   */
  private async byAgent(id: string, staging: string, merge: string, asks: (command: string) => string): Promise<string> {
    const now = await shipGit(this.ctx, id);
    if (now.level === "merge") return merge;
    // A person's word is nobody's to give in an unattended run: it is ended first, and the person's own level answers then.
    const stopped = runUnattended(this.ctx, id);
    const g = stopped ? await shipGit(this.ctx, id, "task", true) : now;
    const handover = `jig task autopilot ${id} handover --by human --answer <text>`;
    const first = stopped ? `nobody answers in the stopped unattended run of ${id}: run ${handover} first, then ` : "";
    if (g.level === "merge") return `${first}${merge}`;
    if (g.level === "pr") return `${first}${asks(`jig task land ${id} --asked "<your words>"`)}`;
    return `your agent may not land it (git level ${g.level} (${g.key})): ${stopped ? `run ${handover}, ` : ""}set ${landKey(this.ctx, g)}: pr and ask it, or resolve the conflict on ${staging} yourself`;
  }

  /** The task's `land-asked`: a line for each landing the person asked for. A trace: no line of it lets anything land. */
  private askedFile(id: string): string {
    return paths.join(workspaceDir(this.ctx, id), "land-asked");
  }

  /** Write the person's words down before what they asked for is done (`land`, or a resolution sent: `resolved`). */
  private recordAsked(who: string, id: string, sha: string, what: "land" | "resolved"): void {
    if (this.asked === "") return;
    try {
      appendTaskFile(this.ctx, id, "land-asked", `${nowUtc(this.ctx.clock)}\t${sha}\t${what}\t${this.asked}\n`);
    } catch {
      throw die(`${who}: cannot write down the person's request in ${this.askedFile(id)}; nothing was sent`);
    }
  }

  /** What the person last agreed to send for this task: `mergeChange` of that merge. */
  private agreedFile(id: string): string {
    return paths.join(workspaceDir(this.ctx, id), "land-agreed");
  }

  /**
   * The hash of what the merge staged in <tree> changes on the staging branch: the lines it takes and adds in each file, not
   * where they stand, and in the files that conflicted the three lines around them too. Others' clean changes leave it as it
   * is; a new conflict does not, even one resolved by the same lines, for what stands around them is new. "" when git cannot say.
   */
  private async mergeChange(tree: string): Promise<string> {
    // The files whose conflict was resolved and added, by the agent or by rerere: `rerere status` no longer names the latter.
    const undo = await this.gitIn(tree, ["ls-files", "--resolve-undo", "-z"]);
    if (undo.code !== 0) return "";
    const files = [...new Set(undo.out.split("\0").filter((l) => l !== "").map((l) => l.slice(l.indexOf("\t") + 1)))].sort(byteOrder);
    const said: string[] = [];
    for (const [context, only] of [["-U0", []], ...(files.length > 0 ? [["-U3", files]] : [])] as [string, string[]][]) {
      const r = await git(this.ctx, tree, ["--literal-pathspecs", "diff", "--cached", context, "--inter-hunk-context=0", "--binary", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "--", ...only]);
      if (r.code !== 0) return "";
      // latin1 keeps every byte as it is, whatever encoding the files are in.
      said.push(...Buffer.from(r.stdout).toString("latin1").split("\n").filter((l) => !l.startsWith("index ")).map((l) => (l.startsWith("@@ ") ? "@@" : l)));
    }
    return blobHash("sha256", Buffer.from(said.join("\n"), "latin1"));
  }

  /**
   * Whether a merge whose every conflict git resolved from memory may go to staging without a question: always at `merge`,
   * below it only when it changes staging as the merge the person agreed to did.
   */
  private async agreed(id: string, tree: string): Promise<boolean> {
    if ((await shipGit(this.ctx, id)).level === "merge") return true;
    const change = await this.mergeChange(tree);
    return change !== "" && chomp(readText(this.agreedFile(id)) ?? "") === change;
  }

  /** `_land_forget <id>`. */
  private forget(id: string): void {
    removeQuiet(this.noteFile(id));
    removeQuiet(this.conflictsFile(id));
    removeQuiet(this.withoutFile(id));
    removeQuiet(this.agreedFile(id));
  }

  /** `_land_branch <id>`; bash falls back to `task/<id>`, the port to the name git.branch_template gives. */
  private branchOf(id: string): string {
    return recordedBranch(this.ctx, id);
  }

  /**
   * `land_tree_path <id>`: `.land-<id>` under git.worktree_root, physical. The root is the main checkout's, whichever checkout
   * the landing runs in, so that every one of them means the same tree.
   */
  treePath(id: string): string {
    return this.treeOf(cloneRoot(this.ctx.root), id);
  }

  /** `.land-<id>` under the git.worktree_root that `checkout` reads (the main one's when it is gone), a relative one joined to it; physical. */
  private treeOf(checkout: string, id: string): string {
    if (!validTaskId(id)) throw die(`invalid task id: ${id}`);
    let root = worktreeRoot({ ...this.ctx, root: isDir(checkout) ? checkout : cloneRoot(this.ctx.root) }, checkout);
    // `<checkout>/../x` of a checkout that is gone still names a place.
    if (!isDir(root)) root = paths.resolve(root);
    if (isDir(root)) root = physicalDir(root) ?? root;
    else {
      const parent = paths.dirname(root);
      if (isDir(parent)) root = `${physicalDir(parent) ?? parent}/${paths.basename(root)}`;
    }
    return `${root}/.land-${id}`;
  }

  /** The worktrees git lists for this clone, by their physical paths; undefined when git cannot list them. */
  private async worktrees(): Promise<Array<{ path: string; detached: boolean }> | undefined> {
    const r = await this.gitIn(this.ctx.root, ["worktree", "list", "--porcelain"]);
    if (r.code !== 0) return undefined;
    const list: Array<{ path: string; detached: boolean }> = [];
    for (const line of r.out.split("\n")) {
      if (line.startsWith("worktree ")) {
        const p = line.slice(9);
        list.push({ path: isDir(p) ? (physicalDir(p) ?? p) : p, detached: false });
      } else if (line === "detached") (list[list.length - 1] as { detached: boolean }).detached = true;
    }
    return list;
  }

  /** `_land_tree_registered <path>`. */
  private async registered(path: string): Promise<boolean> {
    const want = isDir(path) ? (physicalDir(path) ?? path) : path;
    return ((await this.worktrees()) ?? []).some((w) => paths.same(w.path, want));
  }

  /**
   * The trees of <id>'s landings that git lists. `own`: the one at `treePath`, then those a Jig up to 1.5.0 made, which read
   * git.worktree_root from the checkout it ran in, the task's own worktree too when that is gone. `astray`: a detached
   * `.land-<id>` anywhere else, as after a change of git.worktree_root; Jig names it and never removes it.
   */
  private async trees(who: string, id: string): Promise<{ own: string[]; astray: string[] }> {
    const here = this.treePath(id);
    const list = await this.worktrees();
    if (list === undefined) throw die(`${who}: git could not list this clone's worktrees, so whether a landing of ${id} is in progress cannot be told; nothing was changed`);
    const own = list.some((w) => paths.same(w.path, here)) ? [here] : [];
    const rest = list.filter((w) => w.detached && paths.same(paths.basename(w.path), `.land-${id}`) && !paths.same(w.path, here));
    if (rest.length === 0) return { own, astray: [] };
    const made = [...list.map((w) => w.path), `${paths.dirname(here)}/${id}`].map((checkout) => this.treeOf(checkout, id));
    const old = rest.filter((w) => made.some((m) => paths.same(m, w.path))).map((w) => w.path);
    return { own: [...own, ...old], astray: rest.map((w) => w.path).filter((p) => !old.includes(p)) };
  }

  /** The refusal over a tree of <id>'s landing that lies where Jig would not make it. */
  private astray(who: string, id: string, tree: string): JigError {
    return this.refuse("conflict", `${who}: git lists ${tree}, a tree of a landing of ${id} where Jig would not make it now (was git.worktree_root changed?); set git.worktree_root back to go on with it, or a person gives it up there: git merge --abort, then git worktree remove`);
  }

  /**
   * The tree <id>'s landing is in progress in, wherever it was begun, or "". Of several, one that merges <sha>, and of those one
   * with nothing left to resolve. The other trees are named on `out` and stay: only `abort` takes them.
   */
  private async inProgress(who: string, id: string, sha: string): Promise<string> {
    const { own, astray } = await this.trees(who, id);
    for (const tree of astray) if ((await this.mergeHead(tree)) !== "") throw this.astray(who, id, tree);
    const open: Array<{ tree: string; rank: number }> = [];
    for (const tree of own) {
      const head = await this.mergeHead(tree);
      if (head !== "") open.push({ tree, rank: own.length === 1 ? 0 : (head === sha ? 0 : 2) + ((await this.unmerged(tree)).length > 0 ? 1 : 0) });
    }
    const tree = open.sort((a, b) => a.rank - b.rank)[0]?.tree ?? "";
    const others = own.filter((t) => t !== tree && (tree !== "" || t !== this.treePath(id)));
    if (others.length > 0 && !this.byHuman) this.out(`${who}: another tree of a landing of ${id} is left as it is: ${others.join(" ")}; jig task land ${id} --abort removes every one\n`);
    return tree;
  }

  /** `_land_tree_remove <path>`. */
  private async treeRemove(path: string): Promise<void> {
    if (!path.includes("/.land-")) return;
    await this.gitIn(this.ctx.root, ["worktree", "remove", "--force", path]);
    if (!exists(path)) return;
    if (await this.registered(path)) return;
    worktreeLeftover(path);
  }

  /** `_land_merge_head <tree>`. */
  private async mergeHead(tree: string): Promise<string> {
    if (!isDir(tree)) return "";
    const r = await this.gitIn(tree, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
    return r.code === 0 ? chomp(r.out) : "";
  }

  /** `_land_unmerged <tree>`: sorted, unique. */
  private async unmerged(tree: string): Promise<string[]> {
    const r = await this.gitIn(tree, ["diff", "--name-only", "--diff-filter=U"]);
    return [...new Set(nonEmpty(r.out))].sort(byteOrder);
  }

  /** `_land_start_merge <who> <id> <tree> <staging> <sha>`: a fresh tree at origin's staging branch with <sha> merged in. */
  private async startMerge(who: string, id: string, tree: string, staging: string, sha: string): Promise<void> {
    await this.freshTree(who, tree, staging);
    await this.landGit(tree, ["merge", "--no-ff", "--no-commit", sha]);
    if ((await this.mergeHead(tree)) === "") throw die(`${who}: git did not start the merge of ${this.branchOf(id)} into ${staging} in ${tree}`);
    await this.recordConflicts(id, tree);
  }

  /**
   * The merge started again after origin moved the staging branch: in the tree the last one was committed in, which keeps what
   * `prepare` put there, else in a fresh one. Kept only when nothing git tracks is changed there; git is never made to throw
   * anything away. Whether the tree has to be prepared (again): it is a fresh one, or a lock file is another.
   */
  private async mergeAgain(who: string, id: string, tree: string, staging: string, sha: string): Promise<boolean> {
    const locks = lockTexts(this.ctx, tree);
    const status = await this.gitIn(tree, ["status", "--porcelain", "--untracked-files=no"]);
    if (status.code === 0 && status.out === "" && (await this.gitIn(tree, ["checkout", "-q", "--detach", `refs/remotes/origin/${staging}`])).code === 0) {
      await this.landGit(tree, ["merge", "--no-ff", "--no-commit", sha]);
      if ((await this.mergeHead(tree)) !== "") {
        await this.recordConflicts(id, tree);
        return lockTexts(this.ctx, tree) !== locks;
      }
    }
    await this.startMerge(who, id, tree, staging, sha);
    return true;
  }

  /** The temporary tree made anew at origin's staging branch. */
  private async freshTree(who: string, tree: string, staging: string): Promise<void> {
    await this.treeRemove(tree);
    if (exists(tree)) throw die(`${who}: ${tree} is in the way and git will not remove it; delete that directory, then run again`);
    const parent = paths.dirname(tree);
    if (!makeDirsOk(parent)) throw die(`${who}: cannot create ${parent}`);
    const add = await this.gitIn(this.ctx.root, ["worktree", "add", "-q", "--detach", tree, `refs/remotes/origin/${staging}`]);
    if (add.code !== 0) throw die(`${who}: could not make a worktree of ${staging} at ${tree}: ${chomp(add.out + add.err)}`);
  }

  /** The conflicts of the merge in progress, added to those the landing met before. */
  private async recordConflicts(id: string, tree: string): Promise<void> {
    // A path rerere resolved is staged, but the merge is not committed: what it replayed is part of the recorded conflicts.
    const status = await this.landGit(tree, ["rerere", "status"]);
    const file = this.conflictsFile(id);
    const all = [...nonEmpty(readText(file) ?? ""), ...(status.code === 0 ? nonEmpty(status.out) : []), ...(await this.unmerged(tree))];
    const rows = [...new Set(all.filter((l) => /\S/.test(l)))].sort(byteOrder);
    putFile(file, rows.map((l) => `${l}\n`).join(""), `${file}.tmp`);
  }

  /**
   * What a task's worktree is given besides what git tracks — shared, carried, `worktree.setup` — put in the temporary tree
   * from the checkout that owns the task: the project's checks run there before `--resolved`, and its commit hooks at the
   * commit. After the merge, so that `worktree.setup` sees the lock files as merged; after the stop is said (`stopped`), so
   * that a setup cut off does not take the list of conflicts with it. Never fatal, and the task's own `setup` is not touched.
   */
  private async prepare(who: string, id: string, tree: string, stopped: boolean): Promise<void> {
    const owner = (await lendingCheckout(this.ctx, id)) ?? this.ctx.root;
    await bootstrapWorktree(this.ctx, owner, tree, who, id, recordedShares(this.ctx, id), this.err, landingTree(id, stopped));
  }

  /** `_land_commit <who> <id> <tree> <staging>`: commit the merge in progress, its message naming the conflicts and the resolution. */
  private async commitMerge(who: string, id: string, tree: string, staging: string): Promise<void> {
    const files = readText(this.conflictsFile(id)) ?? "";
    let msg = `Merge ${this.branchOf(id)} into ${staging}\n`;
    if (chomp(files) !== "") {
      msg += "\nConflicts resolved:\n";
      for (const l of chomp(files).split("\n")) msg += `  ${l}\n`;
      const note = readText(this.noteFile(id)) ?? "";
      if (note !== "") msg += `\n${note}`;
    }
    const f = tempFile(this.ctx, "jig-land-msg", msg);
    try {
      const r = await this.landGit(tree, ["commit", "-q", "-F", f]);
      if (r.code !== 0) throw die(`${who}: could not commit the merge in ${tree}: ${firstLine(chomp(r.out + r.err))}`);
    } finally {
      removeQuiet(f);
    }
  }

  /** `_land_stop_conflict <who> <id> <tree> <staging> <moved>`: the conflict is the agent's to resolve, in <tree>, prepared for it unless it is <prepared>. Exit 5. */
  private async stopConflict(who: string, id: string, tree: string, staging: string, moved: boolean, prepared = false): Promise<void> {
    const files = await this.unmerged(tree);
    if (moved && files.length === 0) this.out(`${who}: ${staging} moved while landing; what git made of the earlier resolution there is not what the person agreed to:\n`);
    else if (moved) this.out(`${who}: ${staging} moved while landing; the earlier resolution was replayed, these conflicts are new:\n`);
    this.out(`${who}: ${this.branchOf(id)} conflicts with ${staging}; resolve in ${tree}:\n`);
    if (files.length > 0) for (const f of files) this.out(`  ${f}\n`);
    else this.out("  (none left: an earlier resolution was replayed; check it)\n");
    this.out(
      (await this.needsAsked(id)) === ""
        ? `Resolve every conflict there (any file, the task's or not), git add, then: jig task land ${id} --resolved --note-file <file> (how each conflict was resolved). jig task land ${id} --abort gives up.\n`
        : `Resolve every conflict there (any file, the task's or not), git add and run the tests that cover them. Then show the person how each conflict was resolved and, once they agree: jig task land ${id} --resolved --note-file <file>${ASKED}. jig task land ${id} --abort gives up.\n`,
    );
    this.rc = 5;
    this.keepWord = true;
    if (!prepared) await this.prepare(who, id, tree, true);
  }

  /**
   * Say again which conflict waits for the agent, for a `jig task land` that may not land: false when none is open. It
   * prints and prepares the tree again, as a landing that may does; nothing is sent whatever becomes of the tree meanwhile.
   */
  async showConflict(who: string, id: string): Promise<boolean> {
    const tip = await this.gitIn(this.ctx.root, ["rev-parse", "--verify", "--quiet", `${this.branchOf(id)}^{commit}`]);
    const tree = await this.inProgress(who, id, chomp(tip.out));
    if (tree === "") return false;
    await this.stopConflict(who, id, tree, cfg(this.ctx, this.ctx.keys, "git.staging_branch", ""), false);
    return true;
  }

  /** `land_abort <who> <id>`: give a landing in progress up: every tree of it, then the files kept beside it. */
  async abort(who: string, id: string): Promise<void> {
    const here = this.treePath(id);
    const { own, astray } = await this.trees(who, id);
    if (!own.includes(here) && exists(here)) own.unshift(here);
    for (const tree of own) {
      await this.treeRemove(tree);
      if (exists(tree)) throw die(`${who}: ${tree} is in the way and git will not remove it; delete that directory`);
      this.out(`${who}: ${tree} removed; nothing was sent\n`);
    }
    // The files belong to that landing for as long as it stands.
    if (astray.length > 0) throw this.astray(who, id, astray[0] as string);
    if (own.length === 0) this.out(`${who}: no landing in progress for ${id}\n`);
    this.forget(id);
  }

  /**
   * `_land_approval_gate <who> <id> <pr> <without>`: true when the pull request may land now by git.staging_review. The
   * forge is asked only when the review is not `none`; the verdict is `approvalVerdict`'s.
   */
  async approvalGate(who: string, id: string, f: Pick<LandFacts, "pr" | "review" | "without">): Promise<boolean> {
    const approval = f.review === "none" ? undefined : await new PrdoForge(this.ctx, this.err, this.forge).approval(f.pr);
    const v = approvalVerdict({
      who,
      id,
      pr: f.pr,
      review: f.review,
      approval,
      without: f.without,
      byHuman: this.byHuman,
      nobodyAnswers: f.review === "none" ? false : this.nobodyAnswers(id),
      asked: await this.needsAsked(id),
    });
    if (v.line !== "") this.out(v.line);
    if (v.without !== "") this.without = v.without;
    // Kept for the conflict stop and its `--resolved`: a person's landing has neither.
    if (v.keepWord) putFile(this.withoutFile(id), "", `${this.withoutFile(id)}.tmp`);
    if (!v.land) {
      this.rc = v.rc;
      if (v.code !== "") this.code = v.code;
    }
    return v.land;
  }

  /** `_land_claim <who>`: claim the revision a person's landing was asked against, before the first thing goes to the forge. */
  private claim(who: string): void {
    if (!this.byHuman || this.expected === "") return;
    const c = revisionClaim(this.ctx.root, this.ctx.clock, Number(this.expected));
    if (c === "stale") throw new JigError("stale-revision", `${who}: the clone changed since revision ${this.expected}; read again and retry`);
    if (c === "unwritable") throw die(`${who}: cannot claim the clone revision in ${revisionDir(this.ctx.root)}`);
  }

  /**
   * `land_task <who> <id> <without-review> <resolved> <note-file>`: land <id>'s pull request on the staging branch, or say
   * why not. Refuses (throws) before it sends anything; otherwise leaves the exit code in `rc`.
   */
  async land(who: string, id: string, without0: boolean, resolved: boolean, note: string): Promise<void> {
    this.rc = 0;
    this.without = "";
    this.code = "";
    this.outcome = "";
    let forgetWord = false;
    try {
      forgetWord = await this.landBody(who, id, without0, resolved, note);
    } finally {
      // `_land_word_end`: the person's word is for one attempt, kept only across the conflict stop.
      if (forgetWord && !this.keepWord) removeQuiet(this.withoutFile(id));
    }
  }

  /** The phases of one landing, one after the other; what each decides is its own method's (convention-test-layers). */
  private async landBody(who: string, id: string, without0: boolean, resolved: boolean, note: string): Promise<boolean> {
    const f = await this.gates(who, id, without0, resolved, note);
    if (f === "already") return this.tracked;
    const sha = await this.fetched(who, id, f);
    if (!(await this.approvalGate(who, id, f))) return f.wordTracked;
    if (resolved) await this.resolved(who, id, f, sha, note);
    else await this.send(who, id, f, sha);
    return f.wordTracked;
  }

  /**
   * What a landing refuses before it fetches anything, from the task's state, the settings and what the forge says of the
   * pull request: not the staging flow, an epic's task, an external land, no branch or pull request, another target branch,
   * a `--resolved` without its note, `--without-review` where nobody answers, the person's word standing from the last time,
   * and the pull request's own state. A merged pull request is `"already"` (said, outcome `already-landed`); a closed one a
   * refusal.
   */
  async gates(who: string, id: string, without0: boolean, resolved: boolean, note: string): Promise<LandFacts | "already"> {
    const ctx = this.ctx;
    let without = without0;
    let wordTracked = false;
    const staging = await stagingInUse(ctx);
    if (staging === undefined) {
      const flow = cfg(ctx, ctx.keys, "git.flow", "direct");
      throw this.refuse("wrong-flow", `${who}: ${id} is not on the staging flow (git.flow: ${flow}); a task in this project lands with jig task ship`);
    }
    const base = taskBase(ctx, id);
    const baseBranch = cfg(ctx, ctx.keys, "git.base_branch", "main");
    if (base !== baseBranch) throw this.refuse("wrong-flow", `${who}: ${id} is cut from ${base}, not ${baseBranch}; the staging flow does not apply to it`);
    const land = cfg(ctx, ctx.keys, "git.staging_land", "pr");
    const branch = stateGet(ctx, id, "branch");
    if (land === "external") throw this.refuse("wrong-flow", `${who}: git.staging_land is external, so CI lands ${branch !== "" ? branch : templateBranch(ctx, id)} on ${staging}; Jig merges nothing there`);
    if (branch === "") throw this.refuse("not-shipped", `${who}: ${id} has not been started (no branch); run jig task start ${id} first`);
    const pr = stateGet(ctx, id, "pr_url");
    if (pr === "") throw this.refuse("no-pull-request", `${who}: ${id} has no pull request into ${staging}; run jig task ship ${id} first`);
    // A pull request a ship opened into another branch is not landed here, whoever asks.
    let into = stateGet(ctx, id, "pr_into");
    let recordInto = "";
    if (into !== "" && into !== staging) throw this.refuse("wrong-flow", otherBranchText(who, id, pr, into, staging, baseBranch));
    if (resolved) {
      const t = note !== "" ? readText(note) : undefined;
      if (note === "" || t === undefined || t === "" || !/[^\s]/.test(t)) {
        throw die(`${who}: --resolved needs --note-file with how each conflict was resolved; it goes into the merge commit and the pull request`);
      }
    }
    const review = cfg(ctx, ctx.keys, "git.staging_review", "ask");
    if (without) {
      if (review === "require") throw this.refuse("review-required", `${who}: --without-review: git.staging_review is require, so ${pr} waits for an approval`);
      if (this.nobodyAnswers(id)) {
        throw die(
          `${who}: --without-review: nobody answers in an unattended run, so ${pr} waits for review; the person lands it themselves: jig task land ${id} --by human --without-review`,
        );
      }
    }
    // The person's word given earlier in this landing, still standing while a conflict is resolved.
    if (!without && isFile(this.withoutFile(id)) && review === "ask" && !this.nobodyAnswers(id)) without = true;
    if (without && !this.byHuman) {
      this.keepWord = false;
      wordTracked = true;
    }
    this.tracked = wordTracked;

    let kind: string;
    try {
      kind = await this.forge.forgeKind();
    } catch {
      kind = "";
    }
    // On GitHub, the account this clone writes as, named before the first question to the forge.
    if (kind === "github") await this.forge.ghRequire(who);

    const prdo = new PrdoForge(ctx, this.err, this.forge);
    // A pull request a ship of an older Jig opened has no recorded `pr_into`: the forge says where it goes.
    if (into === "") {
      let why = "";
      let placed = "";
      // The forge asked again, as bash asks it for the view.
      try {
        kind = await this.forge.forgeKind();
      } catch {
        kind = "";
      }
      if (kind === "github" || kind === "gitlab") {
        prdo.kind = kind;
        try {
          placed = (await prdo.view(pr)).base;
        } catch (e) {
          if (!(e instanceof ForgeFailed)) throw e;
          why = e.message;
        }
      }
      if (placed === "") throw this.refuse("forge-unavailable", `${who}: the forge could not say which branch ${pr} goes into${why !== "" ? ` (${why})` : ""}; nothing was merged. Run again`);
      into = placed;
      if (this.byHuman) recordInto = into;
      else await rewriteState(ctx, id, who, "pr_into", into, this.err);
      if (into !== staging) throw this.refuse("wrong-flow", otherBranchText(who, id, pr, into, staging, baseBranch));
    }

    const state = await this.forge.prState(pr);
    if (state === "merged") {
      this.out(`${id} is already on ${staging} (${pr} merged)\n`);
      this.outcome = "already-landed";
      await this.seeStaging(who, staging);
      return "already";
    }
    if (state === "closed") throw this.refuse("pull-request-closed", `${who}: ${pr} is closed; ship ${id} again to open a new pull request into ${staging}`);

    // What leaves this machine from here is a merge, never a commit of the task's.
    if (this.forge.shipSends === "") this.forge.shipSends = "no commit: landing the pull request a ship already sent";
    return { staging, base, baseBranch, branch, pr, into, recordInto, review, without, wordTracked };
  }

  /**
   * Origin as it is now, and the task's own gates before it: the task's route done, the staging branch, the task's branch,
   * its base and the epic branches fetched fresh, origin's copy of the branch is what was shipped, and it carries nothing
   * of the staging branch the base did not bring. The commit it answers is origin's tip of the task's branch.
   */
  async fetched(who: string, id: string, f: LandFacts): Promise<string> {
    const ctx = this.ctx;
    const { staging, branch, base } = f;
    // The task's own gates, as before any merge.
    const refusal = await shipGates(ctx, id, false);
    if (refusal !== "") throw this.refuse("not-ready", `${who}: ${refusal.replace(/^task ship: /, "")}`);

    // Origin as it is now: the staging branch, the task's branch and its base.
    await this.forge.originAccount(who, "read");
    const failed = await this.forge.fetchFresh([staging, branch, base]);
    if (failed !== "") throw this.refuse("forge-unavailable", `${who}: could not fetch ${failed} from origin; a merge into ${staging} needs it fresh. Nothing was merged; run again`);
    const noEpics = await fetchEpics(this.forge);
    if (noEpics !== "") throw this.refuse("forge-unavailable", `${who}: could not fetch the epic branches from origin, so whether ${branch} carries one cannot be told. Nothing was merged; run again\n${noEpics}`);
    const shaR = await this.gitIn(ctx.root, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`]);
    const sha = shaR.code === 0 ? chomp(shaR.out) : "";
    if (sha === "") throw this.refuse("not-shipped", `${who}: origin has no ${branch}; run jig task ship ${id} first`);
    const localR = await this.gitIn(ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
    const localTip = localR.code === 0 ? chomp(localR.out) : "";
    if (localTip !== "" && localTip !== sha) {
      const c = await this.gitIn(ctx.root, ["rev-list", "--count", `${sha}..${localTip}`]);
      const ahead = c.code === 0 ? Number(chomp(c.out)) : 0;
      if (ahead !== 0) throw this.refuse("not-shipped", `${who}: ${branch} has ${ahead} commit(s) origin does not; only what was shipped lands. Run jig task ship ${id} first`);
    }

    // The clean-branch rule: nothing of the staging branch the base did not bring.
    await cleanBranchRefusal(ctx, who, id, sha, base, staging, (code, msg) => this.refuse(code, msg));
    return sha;
  }

  /**
   * What is sent once review allows it: a conflict already waiting for the agent is said again, not started over; a clean
   * pull request is merged on the forge; a draft or one the forge cannot read is not landed; a conflicting one is merged
   * directly in a temporary tree (never for a person), and stops there for the agent unless a resolution is already known.
   */
  async send(who: string, id: string, f: LandFacts, sha: string): Promise<void> {
    const { staging, pr } = f;
    // A conflict already waiting for the agent is said again, not started over.
    const waiting = await this.inProgress(who, id, sha);
    const tree = waiting !== "" ? waiting : this.treePath(id);
    if (waiting !== "") {
      if (this.byHuman) {
        const how = await this.byAgent(id, staging, `the agent lands it: jig task land ${id}`, (c) => `the agent lands it: ${c}`);
        throw this.refuse("conflict", `${who}: ${id} conflicts with ${staging} and the agent is resolving it in ${tree}; ${how}`);
      }
      await this.stopConflict(who, id, tree, staging, false);
      return;
    }

    switch (await this.forge.prMergeable(pr)) {
      case "draft":
        this.out(`not landed: ${pr} is a draft; a draft is never landed\n`);
        this.code = "draft";
        return;
      case "unknown":
        this.out(`not landed: the forge could not say whether ${pr} merges cleanly into ${staging}; run jig task land ${id}${await this.needsAsked(id)} again\n`);
        this.code = "mergeable-unknown";
        return;
      case "clean":
        this.claim(who);
        if (f.recordInto !== "") await rewriteState(this.ctx, id, who, "pr_into", f.recordInto, this.err);
        this.recordAsked(who, id, sha, "land");
        await this.onForge(who, id, pr, sha, staging);
        return;
      default:
        break;
    }
    // A person's landing never starts the direct merge: no temporary tree, nothing sent.
    if (this.byHuman) {
      const how = await this.byAgent(
        id,
        staging,
        `the agent lands it: jig task land ${id}, which merges it in a temporary tree and resolves the conflict`,
        (c) => `ask your agent to land it: ${c} merges it in a temporary tree, where the agent resolves the conflict`,
      );
      throw this.refuse("conflict", `${who}: the pull request conflicts with ${staging}; ${how}`);
    }
    // A conflict: the direct merge.
    this.recordAsked(who, id, sha, "land");
    putFile(this.conflictsFile(id), "", `${this.conflictsFile(id)}.tmp`);
    await this.startMerge(who, id, tree, staging, sha);
    const noteText = readText(this.noteFile(id)) ?? "";
    if ((await this.unmerged(tree)).length > 0 || noteText === "") {
      await this.stopConflict(who, id, tree, staging, false);
      return;
    }
    // Every conflict replayed from a resolution the agent already gave. The tree is prepared before the check: what
    // `worktree.setup` staged goes into the commit too.
    await this.prepare(who, id, tree, false);
    if (!(await this.agreed(id, tree))) {
      await this.stopConflict(who, id, tree, staging, false, true);
      return;
    }
    await this.commitMerge(who, id, tree, staging);
    await this.push(who, id, tree, staging, sha, pr);
  }

  /**
   * Fetch the staging branch a merge at the forge moved, so that the task reads as on it at once; a fetch that fails
   * changes nothing of the landing.
   */
  private async seeStaging(who: string, staging: string): Promise<void> {
    try {
      await this.forge.originAccount(who, "read");
      await this.forge.fetchFresh([staging]);
    } catch {
      // The merge is done either way; the next fetch sees it.
    }
  }

  /** `_land_on_forge <who> <id> <pr> <sha> <staging>`: the forge merges the pull request, with a merge commit. */
  private async onForge(who: string, id: string, pr: string, sha: string, staging: string): Promise<void> {
    let lines = "";
    this.onStep("waits for CI");
    const say = (t: string): void => {
      lines += t;
    };
    const answer = await this.forge.shipMerge(
      who,
      pr,
      sha,
      "merge-commit",
      say,
      async () => {
        this.onStep("merges");
        return "";
      },
      // The branch stays: `jig task promote` judges it.
      true,
    );
    for (const line of nonEmpty(lines)) {
      if (line.startsWith("not merged: ")) {
        this.out(`not landed: ${line.slice("not merged: ".length)}\n`);
        this.code = answer.code;
      } else if (!line.startsWith("merged ")) this.out(`${line}\n`);
    }
    if (answer.merged) {
      this.outcome = "landed";
      removeQuiet(this.agreedFile(id));
      await forgeCacheNote(this.ctx, { state: "merged", url: pr, head: this.branchOf(id), base: staging });
      await this.seeStaging(who, staging);
      this.out(`landed ${pr} on ${staging} (merged on the forge)\n`);
      if (this.without !== "" || this.asked !== "") await this.comment(who, id, pr, staging, "");
    }
  }

  /** `_land_resolved <who> <id> <tree> <staging> <sha> <pr> <note>`: check what the agent left in the tree, commit it and push. */
  async resolved(who: string, id: string, f: LandFacts, sha: string, note: string): Promise<void> {
    const { staging, pr } = f;
    const tree = await this.inProgress(who, id, sha);
    const head = await this.mergeHead(tree);
    if (head === "") throw die(`${who}: nothing to resolve: no landing in progress for ${id}; run jig task land ${id}${await this.needsAsked(id)}`);
    if (head !== sha) {
      const words = await this.needsAsked(id);
      throw die(`${who}: ${this.branchOf(id)} moved since the merge started (${head} -> ${sha}); run jig task land ${id} --abort, then ${words === "" ? "land again" : `jig task land ${id}${words}`}`);
    }
    const left = await this.unmerged(tree);
    const d = await this.gitIn(tree, ["diff", "--name-only"]);
    const unstaged = nonEmpty(d.out);
    if (left.length > 0 || unstaged.length > 0) {
      const all = [...new Set([...left, ...unstaged])].sort(byteOrder);
      throw die(`${who}: ${all.length} path(s) in ${tree} are still unmerged or not added:\n${all.map((p) => `  ${p}`).join("\n")}\nResolve them and git add, then run again; what is no part of the resolution (a file worktree.setup or a check changed) goes back with git restore`);
    }
    const check = await this.gitIn(tree, ["diff", "--cached", "--check"]);
    const markers = nonEmpty(check.out).filter((l) => l.includes("leftover conflict marker"));
    if (markers.length > 0) throw die(`${who}: conflict markers left in ${tree}:\n${markers.map((m) => `  ${m}`).join("\n")}`);
    this.recordAsked(who, id, sha, "resolved");
    if (this.asked === "") removeQuiet(this.agreedFile(id));
    else putFile(this.agreedFile(id), `${await this.mergeChange(tree)}\n`, `${this.agreedFile(id)}.tmp`);
    const nf = this.noteFile(id);
    putFile(nf, readText(note) ?? "", `${nf}.tmp`);
    await this.commitMerge(who, id, tree, staging);
    await this.push(who, id, tree, staging, sha, pr);
  }

  /** `_land_push <who> <id> <tree> <staging> <sha> <pr>`: push the merge to origin's staging branch, never forced. */
  private async push(who: string, id: string, tree: string, staging: string, sha: string, pr: string): Promise<void> {
    await this.forge.originAccount(who, "write");
    let tryN = 1;
    for (;;) {
      const h = await this.gitIn(tree, ["rev-parse", "--verify", "HEAD"]);
      const head = h.code === 0 ? chomp(h.out) : "";
      let output = "";
      if (head !== "") {
        const r = await this.forge.gitOrigin(["push", "origin", `${head}:refs/heads/${staging}`]);
        if (r.code === 0) break;
        output = chomp(`${r.stdout}${r.stderr}`);
      }
      if (pushKind(output) !== "stale") {
        this.out(
          `not landed: origin refused the push to ${staging}: ${firstLine(output)}. Nothing was forced; ${pr} stays open. The merge with the resolution is in ${tree}: a person pushes it with their own rights or lands the pull request on the forge; jig task land ${id} --abort removes it\n`,
        );
        this.code = "forge-refused";
        this.rc = 3;
        return;
      }
      if (tryN >= PUSHES) {
        await this.treeRemove(tree);
        this.out(`not landed: ${staging} moved under ${PUSHES} pushes in a row; ${pr} stays open; run jig task land ${id}${await this.needsAsked(id)} again\n`);
        this.code = "forge-refused";
        this.rc = 3;
        return;
      }
      tryN++;
      this.out(`${who}: origin has moved ${staging} since the merge; merging again from a fresh fetch (push ${tryN} of ${PUSHES})\n`);
      const failed = await this.forge.fetchFresh([staging]);
      if (failed !== "") throw die(`${who}: could not fetch ${failed} from origin; a merge into ${staging} needs it fresh. Nothing was merged; run again`);
      const unprepared = await this.mergeAgain(who, id, tree, staging, sha);
      if ((await this.unmerged(tree)).length > 0) {
        await this.stopConflict(who, id, tree, staging, true);
        return;
      }
      if (unprepared) await this.prepare(who, id, tree, false);
      if (!(await this.agreed(id, tree))) {
        await this.stopConflict(who, id, tree, staging, true, unprepared);
        return;
      }
      await this.commitMerge(who, id, tree, staging);
    }
    const merged = chomp((await this.gitIn(tree, ["rev-parse", "HEAD"])).out);
    this.outcome = "landed";
    await forgeCacheNote(this.ctx, { state: "merged", url: pr, head: this.branchOf(id), base: staging });
    await this.treeRemove(tree);
    // Origin's staging branch, as this push left it.
    await this.gitIn(this.ctx.root, ["update-ref", `refs/remotes/origin/${staging}`, merged]);
    const files = nonEmpty(readText(this.conflictsFile(id)) ?? "");
    this.out(`landed ${pr} on ${staging} by a direct merge ${merged}: the pull request conflicted with ${staging}\n`);
    if (files.length > 0) {
      this.out(`conflicts resolved in: ${files.join(" ")}\n`);
      const note = readText(this.noteFile(id)) ?? "";
      if (note !== "") {
        this.out("resolution:\n");
        for (const l of chomp(note).split("\n")) this.out(`  ${l}\n`);
      }
    }
    await this.comment(who, id, pr, staging, merged);
    if ((await this.forge.prState(pr)) === "open") this.out(`${who}: ${pr} still reads open on the forge though its head is in ${staging}; close it by hand\n`);
    this.forget(id);
  }

  /** `_land_comment <who> <id> <pr> <staging> <merge-sha>`: the comment on the pull request; a failure only says so. */
  private async comment(who: string, id: string, pr: string, staging: string, merged: string): Promise<void> {
    let body = "";
    if (merged !== "") {
      body += `Landed on ${staging} by a direct merge ${merged}: this pull request conflicted with ${staging}.\n`;
      const files = nonEmpty(readText(this.conflictsFile(id)) ?? "");
      if (files.length > 0) {
        body += `Conflicts resolved in: ${files.join(" ")}\n`;
        const note = readText(this.noteFile(id)) ?? "";
        if (note !== "") body += `Resolution:\n\n${note}`;
      }
    } else body += `Landed on ${staging}.\n`;
    if (this.asked !== "") body += "\nLanded at the person's word.\n";
    if (this.without !== "") {
      const why = this.without === "at the person's word" ? "Landed without an approval, at the person's word." : `Landed without an approval: ${this.without}.`;
      body += `\n${why}\n`;
    }
    const f = tempFile(this.ctx, "jig-land-comment", body);
    try {
      const e = await this.forge.prComment(pr, f);
      if (e !== undefined) {
        if (merged !== "") this.out(`${who}: could not comment on ${pr}: ${e}; the resolution is in the merge commit ${merged}\n`);
        else this.out(`${who}: could not comment on ${pr}: ${e}\n`);
      }
    } finally {
      removeQuiet(f);
    }
  }
}

/** `_land_push_kind <output>`: stale when origin moved past what was merged, refused for any other refusal. */
export function pushKind(out: string): "stale" | "refused" {
  if (out.includes("remote rejected") || out.includes("protected branch") || out.includes("hook declined")) return "refused";
  if (/\[rejected\][\s\S]*fetch first/.test(out) || /\[rejected\][\s\S]*non-fast-forward/.test(out) || out.includes("stale info")) return "stale";
  return "refused";
}

/** `_jig_list_words_v`: a comma list as a person reads it, "a, b". */
export function listWords(words: readonly string[]): string {
  return words.join(", ");
}

/** `sort` under LC_ALL=C. */
function byteOrder(a: string, b: string): number {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return Buffer.compare(x, y);
}

/**
 * Which branches are task branches, for the clean-branch rule. bash knows only those under `task/`; here, under the
 * default template, nothing changes. A branch is a task's when git.branch_template names it for a task here; when the
 * template has a prefix before `{id}` (`task/` by default), also any branch under that prefix ending in its suffix, as
 * bash has it for `task/`. A template that starts with `{id}` would take every branch for a task's by pattern, so then
 * only the tasks here count. With git.branch_per_task, the branch a task here records counts too (one started under an
 * earlier template); without it that is the branch the task was started on, a shared one, and does not. The base and
 * the staging branch need no exclusion: the walk settles them before it asks (a merged commit the base has is
 * skipped, one on staging's first-parent line is staging's, and staging holds any other only off that line).
 */
export function taskBranches(ctx: JigCtx): TaskBranch {
  const { pre, suf } = branchTemplate(ctx);
  const perTask = cfgBool(ctx, "git.branch_per_task", true);
  const known = new Set<string>();
  for (const id of taskIdsWithState(ctx)) {
    known.add(`${pre}${id}${suf}`);
    const b = stateGet(ctx, id, "branch");
    if (perTask && b !== "") known.add(b);
  }
  return (name) => known.has(name) || (pre !== "" && name.length > pre.length + suf.length && name.startsWith(pre) && name.endsWith(suf));
}

/**
 * `land_clean_branch_refusal <who> <id> <tip> <base> <staging>`: refuse when the task branch at <tip> carries what it may
 * not — anything but the base and clean task branches merged into it; also when that cannot be told. At HEAD a merge in
 * progress is judged as the commit that will conclude it. `refuse` makes the refusal (coded for a person's landing).
 * A branch that carries an epic must finish it, and what it has of that epic is its own; answers the epics it finishes.
 */
export async function cleanBranchRefusal(
  ctx: JigCtx,
  who: string,
  id: string,
  tip: string,
  base: string,
  staging: string,
  refuse: (code: string, message: string) => Error = (_c, m) => die(m),
): Promise<CarriedEpic[]> {
  const baseR = await baseRef(ctx, base);
  const stagingR = await baseRef(ctx, staging);
  const br = recordedBranch(ctx, id);
  if (stagingR === "") throw refuse("carries-staging", `${who}: cannot tell whether ${br} carries commits of ${staging}: there is no ${staging} here or on origin; fetch it and run again`);
  if (baseR === "") return [];
  const heads: string[] = [];
  if (tip === "HEAD") {
    const r = await git(ctx, ctx.root, ["rev-parse", "--git-path", "MERGE_HEAD"]);
    let file = r.code === 0 ? chomp(text(r.stdout)) : "";
    if (file !== "" && !file.startsWith("/")) file = `${ctx.root}/${file}`;
    if (file !== "" && isFile(file)) for (const h of nonEmpty(readText(file) ?? "")) heads.push(h);
  }
  // Before the commit the spec's removal is in the working tree alone.
  const epics = await epicsCarried(ctx, [tip, ...heads], baseR, tip === "HEAD" ? (spec) => !exists(paths.join(ctx.root, ".ai", "specs", spec)) : undefined);
  const unfinished = epics.find((e) => e.how !== "finishes");
  if (unfinished !== undefined) throw refuse("wrong-flow", `${who}: ${unfinishedText(br, unfinished, base, staging)}`);
  const carried = await branchCarriesStaging(ctx, tip, baseR, stagingR, heads, taskBranches(ctx), epics.map((e) => e.tip));
  if (carried === undefined) {
    throw refuse("carries-staging", `${who}: cannot tell whether ${br} carries commits of ${staging}: ${tip}, ${baseR !== "" ? baseR : base} or ${stagingR} names no commit here`);
  }
  if (carried.length === 0) return epics;
  const n = carried.length;
  const [, merge0 = "", what = ""] = (carried[0] as string).split("\t");
  const merge = merge0 === "the merge in progress" ? "the merge in progress, not committed yet" : merge0;
  if (merge === "-") {
    throw refuse(
      "carries-staging",
      `${who}: ${br} is ${what}, not ${base}: ${n} commit(s) of its first-parent line are on ${staging}'s own. A task branch stays clean until it reaches ${base}: only ${base} and clean task branches may be merged into it. Rebuild it from its own commits on ${base} and ship again; a conflict with ${staging} is resolved on ${staging} when the task lands`,
    );
  }
  throw refuse(
    "carries-staging",
    `${who}: ${br} carries ${n} commit(s) that ${base} does not have, through a merge of ${what} into the branch (${merge}). A task branch stays clean until it reaches ${base}: only ${base} and clean task branches may be merged into it. Rebuild it without that merge (its own commits on ${base}) and ship again; a conflict with ${staging} is resolved on ${staging} when the task lands`,
  );
}

/** `_task_land_refusal_code <text>`: the failure code of a refusal text the guard printed, for a person's landing. */
export function landRefusalCode(t: string): string {
  if (t.includes("is not on the staging flow") || t.includes("is cut from ") || t.includes("git.staging_land is external") || t.includes("; landing is for a pull request into the staging branch")) {
    return "wrong-flow";
  }
  if (t.includes("has no pull request")) return "no-pull-request";
  if (t.includes(" is closed; ")) return "pull-request-closed";
  if (t.includes("runs on autopilot")) return "autopilot-running";
  if (t.includes("jig task ship of ")) return "ship-running";
  return "not-ready";
}

/** What `jig task land` answers: its exit status, and under `--json` the envelope's data. */
export interface LandAnswer {
  readonly rc: number;
  readonly data: string;
}

/** What `jig task land`'s arguments say. */
export interface LandArgs {
  readonly id: string;
  readonly without: boolean;
  readonly resolved: boolean;
  readonly abort: boolean;
  readonly note: string;
  /** `--asked`: the person's words, one line; "" when not given. */
  readonly asked: string;
  /** `--by human`. */
  readonly human: boolean;
  readonly rev: string;
  readonly revGiven: boolean;
}

/** `jig task land`'s arguments on data: every usage refusal, in the order the command makes them, before any task is read. */
export function landArgs(args0: readonly string[], asJson: boolean): LandArgs {
  const args = args0.filter((a) => a !== "--json");
  const usage = (taskUsage("land") as string).replace(/\n+$/, "");
  if (args.length < 1) throw new JigError("usage", usage);
  const id = args[0] as string;
  let without = false;
  let resolved = false;
  let abort = false;
  let note = "";
  let asked = "";
  let human = false;
  let rev = "";
  let revGiven = false;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `task land: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    switch (a) {
      case "--without-review":
        without = true;
        i++;
        break;
      case "--resolved":
        resolved = true;
        i++;
        break;
      case "--abort":
        abort = true;
        i++;
        break;
      case "--note-file":
        note = value();
        break;
      case "--asked": {
        asked = value();
        if (!/\S/.test(asked)) throw new JigError("usage", "task land: --asked must not be empty: the person's words, as they said them");
        if (!validField(asked) || asked.includes("\r")) throw new JigError("usage", "task land: --asked must be a single line with no tab");
        break;
      }
      case "--by": {
        const v = value();
        if (v !== "human") throw new JigError("usage", `task land: --by takes human, not ${v}`);
        human = true;
        break;
      }
      case "--revision":
        rev = value();
        revGiven = true;
        break;
      default:
        throw new JigError("usage", `task land: unknown argument: ${a}`);
    }
  }
  if (revGiven) {
    if (rev === "") throw new JigError("usage", "task land: --revision is empty");
    if (!validRevision(rev)) throw new JigError("usage", `task land: --revision is not a revision: ${rev}`);
  }
  if (asked !== "" && human) throw new JigError("usage", "task land: --asked is the agent's: a person who lands it themselves needs only --by human");
  if (asked !== "" && abort) throw new JigError("usage", "task land: --asked does not go with --abort");
  if (human) {
    if (resolved || note !== "") throw new JigError("usage", "task land: --by human does not resolve a conflict: --resolved and --note-file are the agent's");
    if (abort && asJson) throw new JigError("usage", "task land: --abort has no JSON form");
  } else if (asJson || revGiven) throw new JigError("usage", "task land: --json and --revision are for a person's landing: add --by human");
  return { id, without, resolved, abort, note, asked, human, rev, revGiven };
}

/**
 * `jig task land <id> [--asked <words>] [--without-review] | --resolved --note-file <file> [--asked <words>] | --abort`, and a person's
 * `--by human [--without-review] [--revision <n>] [--json]` (`_task_land_body`). The lines a person reads go to `out`,
 * or under `--json` to `err`; exit 3 a person decides, 5 a conflict waits for the agent.
 */
export async function taskLand(ctx: JigCtx, args0: readonly string[], asJson: boolean, out: Out, err: Say): Promise<LandAnswer> {
  const { id, without, resolved, abort, note, asked, human, rev, revGiven } = landArgs(args0, asJson);
  // The revision this landing is checked against: the caller's, or the one read here before the task is.
  let expected = "";
  if (human) {
    if (revGiven) expected = rev;
    else if (asJson) expected = String(revisionRead(ctx.root));
  }
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  if (!isFile(paths.join(workspaceDir(ctx, id), "state"))) throw new JigError("not-found", `task land: unknown task: ${id}`);
  await guard(ctx, id, "task land");
  if (abort && (resolved || without || note !== "")) throw die((taskUsage("land") as string).replace(/\n+$/, ""));
  if (note !== "" && !resolved) throw die("task land: --note-file goes with --resolved");
  if (note !== "" && !isFile(note)) throw die(`task land: --note-file: no such file: ${note}`);
  const forge = new Forge(ctx, { at: undefined }, err);
  if (abort) {
    await new Landing(ctx, forge, out, err).abort("task land", id);
    return { rc: 0, data: "" };
  }
  if (human) {
    const refusal = await landCommandRefusal(ctx, id, true);
    if (refusal !== "") throw new JigError(asFailureCode(landRefusalCode(refusal)), refusal);
    return landHuman(ctx, forge, id, without, expected, asJson, out, err);
  }
  const refusal = await landCommandRefusal(ctx, id, false, asked !== "");
  if (refusal !== "") {
    if (!/^task land: landing .* needs (agent|autopilot)\.git.*: (pr or )?merge /.test(refusal)) throw die(refusal);
    const g = await shipGit(ctx, id);
    // At `pr` the person's word would do, where there is somebody to give it.
    const word = g.level === "pr" && !runUnattended(ctx, id);
    if (word && resolved) {
      err(`task land: sending the resolution of ${id} to ${cfg(ctx, ctx.keys, "git.staging_branch", "")} needs the person's word (git level ${g.level} (${g.key})); nothing was sent. Show them how each conflict was resolved, then run again with${ASKED}\n`);
      return { rc: 3, data: "" };
    }
    if (word) {
      const open = new Landing(ctx, forge, out, err);
      if (await open.showConflict("task land", id)) return { rc: open.rc, data: "" };
    }
    const pr = stateGet(ctx, id, "pr_url");
    const how = word ? `. When the person asks you to land it, add${ASKED}` : `, the person lands it${asked === "" ? "" : `, or sets ${landKey(ctx, g)}: pr`}`;
    err(`${refusal}; ${pr !== "" ? pr : "its pull request"} stays open${how}\n`);
    return { rc: 3, data: "" };
  }
  const l = new Landing(ctx, forge, out, err, { asked });
  await l.land("task land", id, without, resolved, note);
  return { rc: l.rc, data: "" };
}

/**
 * What a person's landing answers once `Landing.land` has run, on data: a refusal when it did not land (coded when the
 * landing named a code, else a plain one), else the `without_review` of the JSON (`null`, `"person"`, or the reason quoted).
 */
export function humanAnswer(id: string, l: { outcome: string; code: string; without: string }, said: string): { withoutReview: string } | JigError {
  if (l.outcome === "") {
    const lines = said.split("\n");
    let why = "";
    for (const line of lines) {
      if (line.startsWith("not landed: ")) {
        why = line.slice("not landed: ".length);
        break;
      }
    }
    if (why === "") why = lines[0] ?? "";
    if (l.code === "") return die(`task land: ${id} was not landed: ${why !== "" ? why : "no reason given"}`);
    return new JigError(asFailureCode(l.code), `task land: ${why !== "" ? why : `${id} was not landed`}`);
  }
  if (l.without === "") return { withoutReview: "null" };
  if (l.without === "at the person's word") return { withoutReview: '"person"' };
  return { withoutReview: jsonQuote(l.without) };
}

/** `_task_land_human`: a person's landing, CI looked at once, anything but a landing a coded refusal. */
async function landHuman(ctx: JigCtx, forge: Forge, id: string, without: boolean, expected: string, asJson: boolean, out: Out, err: Say): Promise<LandAnswer> {
  forge.ciTimeoutOverride = "0";
  let said = "";
  const l = new Landing(ctx, forge, (t) => {
    said += t;
  }, err, { byHuman: true, expected });
  await l.land("task land", id, without, false, "");
  const a = humanAnswer(id, l, said);
  if (a instanceof JigError) throw a;
  // The landing happened: its own lines, and the revision the write raised.
  if (asJson) err(said);
  else out(said);
  recordChanged(ctx, err);
  if (!asJson) return { rc: 0, data: "" };
  const pr = stateGet(ctx, id, "pr_url");
  const staging = (await stagingInUse(ctx)) ?? "";
  const wr = a.withoutReview;
  const task = await taskJsonOne(ctx, id);
  const land = `{"outcome":${jsonQuote(l.outcome)},"pull_request":${jsonStrOrNull(pr)},"staging":${jsonStrOrNull(staging)},"without_review":${wr}}`;
  return { rc: 0, data: `{"task":${task},"land":${land}}\n` };
}
