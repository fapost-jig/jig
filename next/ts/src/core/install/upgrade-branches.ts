// Branches left on an older Jig (adr-20261209-upgrade-branches-merges-the-base-into-open-branches). Two things:
//
//   - `behindBranches`: the local branches of open tasks (and the staging branch) whose manifest records a release older
//     than the one an upgrade brings, with the worktree each is out in and, when a commit carrying that release is known,
//     the files a merge of it would conflict in. `jig upgrade` names them after its run; it changes none of them.
//   - `cmdUpgradeBranches` (`jig upgrade --branches`): a person's explicit command that merges each branch's base into it,
//     one commit per branch, locally. It skips, with a reason that says what to do, a branch it must not touch: work going
//     on in its worktree, uncommitted changes, an operation in progress, a conflict, a branch behind origin, one checked
//     out in a checkout that is neither a task worktree nor this one. It never pushes, never forces, never deletes a branch
//     and never switches a checkout; hooks run (no `--no-verify`).

import type { JigCtx } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { firstLine } from "../forge/forge.ts";
import { baseRef, isAncestor, sha } from "../git/refs.ts";
import { versionAt } from "../housekeeping/branches.ts";
import { worktreeRoot } from "../housekeeping/worktree.ts";
import { busySeconds } from "../checkout/record.ts";
import { checkoutSession } from "../checkout/session.ts";
import { OwnTree } from "../owntree/owntree.ts";
import { busyHolder } from "../owntree/lock.ts";
import { paths } from "../os/paths.ts";
import { stagingInUse } from "../staging/parked.ts";
import { byteCompare } from "../storage/bytes.ts";
import { isRegularFile, mtimeSeconds, recordValue } from "../storage/checkout.ts";
import { cfg } from "../storage/config.ts";
import * as fsi from "../storage/install.ts";
import { cloneRoot } from "../storage/revision.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { readDir } from "../storage/status.ts";
import { busyTtl } from "../verify/busy.ts";
import { versionCore, versionNewer } from "../version.ts";

const WHO = "upgrade --branches";
const LEVELS = ["none", "commit", "push", "pr", "merge"];

/** An open branch of this clone and the base it goes into. */
export interface OpenBranch {
  readonly branch: string;
  readonly base: string;
  /** The Jig version its manifest records at its tip, "" for none. */
  readonly version: string;
}

/** A branch on an older Jig than a release asked about. */
export interface Behind {
  readonly branch: string;
  readonly base: string;
  readonly version: string;
  /** The worktree that has it out (physical path), or null. */
  readonly worktree: string | null;
  /** Files a merge of the commit carrying the release would conflict in; empty is clean; null is not known or not checked. */
  readonly conflicts: string[] | null;
}

// --- the worktrees ---------------------------------------------------------------------------------------------------

interface Tree {
  readonly path: string;
  readonly branch: string;
  readonly locked: boolean;
  readonly prunable: boolean;
}

/** `git worktree list --porcelain`, every worktree with its branch (or ""), as git states it. */
async function worktrees(ctx: JigCtx): Promise<Tree[]> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return [];
  const rows: Tree[] = [];
  let cur: { path: string; branch: string; locked: boolean; prunable: boolean } | undefined;
  const flush = (): void => {
    if (cur !== undefined) rows.push(cur);
  };
  for (const line of text(r.stdout).split("\n")) {
    if (line.startsWith("worktree ")) {
      flush();
      cur = { path: line.slice("worktree ".length), branch: "", locked: false, prunable: false };
    } else if (cur === undefined) continue;
    else if (line.startsWith("branch refs/heads/")) cur.branch = line.slice("branch refs/heads/".length);
    else if (line === "locked" || line.startsWith("locked ")) cur.locked = true;
    else if (line === "prunable" || line.startsWith("prunable ")) cur.prunable = true;
  }
  flush();
  return rows;
}

function treeOf(list: readonly Tree[], branch: string): Tree | undefined {
  return list.find((t) => t.branch === branch);
}

// --- which branches --------------------------------------------------------------------------------------------------

/**
 * The local branches to consider: each open task's `branch:` that exists here, then the staging branch when the flow is
 * in use. Staging first, then the tasks by branch name (bytes). A branch of two tasks, or the staging branch, is once.
 */
export async function openBranches(ctx: JigCtx): Promise<OpenBranch[]> {
  const defBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const found = new Map<string, string>();
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status") ?? "";
    if (status === "consolidated" || status === "abandoned" || status === "archived") continue;
    const branch = readStateValue(ctx, id, "branch") ?? "";
    if (branch === "" || found.has(branch)) continue;
    if ((await sha(ctx, `refs/heads/${branch}`)) === "") continue;
    const base = readStateValue(ctx, id, "base_branch") ?? "";
    found.set(branch, base !== "" ? base : defBase);
  }
  const rows: Array<{ branch: string; base: string }> = [];
  const staging = await stagingInUse(ctx);
  if (staging !== undefined && (await sha(ctx, `refs/heads/${staging}`)) !== "") {
    rows.push({ branch: staging, base: defBase });
    found.delete(staging);
  }
  for (const branch of [...found.keys()].sort(byteCompare)) rows.push({ branch, base: found.get(branch) as string });
  const out: OpenBranch[] = [];
  for (const r of rows) out.push({ ...r, version: await versionAt(ctx, `refs/heads/${r.branch}`) });
  return out;
}

type Merge = { readonly state: "clean" } | { readonly state: "conflict"; readonly files: string[] } | { readonly state: "unknown" };

/** `git merge-tree --write-tree`: what merging <other> into <into> would do; writes objects only, no ref and no tree. */
async function mergeTree(ctx: JigCtx, into: string, other: string): Promise<Merge> {
  const m = await git(ctx, ctx.root, ["merge-tree", "--write-tree", "--name-only", "--no-messages", into, other]);
  if (m.code === 0) return { state: "clean" };
  if (m.code === 1) return { state: "conflict", files: [...new Set(text(m.stdout).split("\n").slice(1).filter((l) => l !== ""))].sort(byteCompare) };
  return { state: "unknown" };
}

/**
 * The open branches on a release older than <to>. A branch whose manifest has no version is left out. With <against>, a
 * commit or ref that carries <to>, each branch's conflicts with it are found; without, they are null.
 */
export async function behindBranches(ctx: JigCtx, to: string, against: string): Promise<Behind[]> {
  const list = await worktrees(ctx);
  const out: Behind[] = [];
  for (const b of await openBranches(ctx)) {
    if (b.version === "" || !versionNewer(versionCore(to), versionCore(b.version))) continue;
    const t = treeOf(list, b.branch);
    const worktree = t === undefined ? null : (fsi.physicalDir(t.path) ?? t.path);
    let conflicts: string[] | null = null;
    if (against !== "") {
      const m = await mergeTree(ctx, `refs/heads/${b.branch}`, against);
      if (m.state === "clean") conflicts = [];
      else if (m.state === "conflict") conflicts = m.files;
    }
    out.push({ branch: b.branch, base: b.base, version: b.version, worktree, conflicts });
  }
  return out;
}

// --- `jig upgrade --branches` ----------------------------------------------------------------------------------------

export interface BranchesFlags {
  readonly dryRun: boolean;
  readonly quiet: boolean;
  readonly byHuman: boolean;
}

/** The arguments of `--branches` (`--json` and `--branches` itself taken off): only `--dry-run`, `--quiet` and `--by human`. */
export function parseBranchesFlags(args: readonly string[]): BranchesFlags {
  const usage = (): JigError => new JigError("usage", "upgrade: --branches takes only --dry-run, --quiet, --json and --by human");
  let dryRun = false;
  let quiet = false;
  let byHuman = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--branches") continue;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--quiet") quiet = true;
    else if (a === "--by") {
      if (args[++i] !== "human") throw usage();
      byHuman = true;
    } else throw usage();
  }
  return { dryRun, quiet, byHuman };
}

interface Entry {
  readonly branch: string;
  readonly base: string;
  readonly from: string;
  readonly to: string;
  readonly worktree: string | null;
  readonly action: "merged" | "would-merge" | "skipped";
  readonly commit: string | null;
  readonly code: string | null;
  readonly reason: string | null;
}

/** A refusal to merge here, with the code and the sentence that says what to do. */
class Skip {
  readonly code: string;
  readonly reason: string;
  constructor(code: string, reason: string) {
    this.code = code;
    this.reason = reason;
  }
}

function sameDir(a: string, b: string): boolean {
  return (fsi.physicalDir(a) ?? a) === (fsi.physicalDir(b) ?? b);
}

/** Where a merge of the branch happens: a worktree (path), or Jig's own tree (undefined), or a refusal. */
function placeFor(ctx: JigCtx, branch: string, t: Tree | undefined): string | undefined | Skip {
  if (t === undefined) return undefined;
  const where = fsi.physicalDir(t.path);
  if (t.locked || t.prunable || where === undefined) {
    return new Skip(
      "checked-out-elsewhere",
      `${branch} is checked out in ${t.path}, which is ${t.locked ? "locked" : "missing"}, and Jig never moves a checkout; ${t.locked ? "unlock it (`git worktree unlock`)" : "run `git worktree prune`"}, then run again`,
    );
  }
  // `git.worktree_root` is read from the main checkout, wherever the command runs: from inside a task's worktree a
  // relative root would otherwise name a directory beside that worktree, not the one Jig made the worktrees in.
  const root = worktreeRoot({ ...ctx, root: cloneRoot(ctx.root) });
  const own = fsi.physicalDir(ctx.root) ?? ctx.root;
  const rootDir = fsi.physicalDir(root) ?? root;
  if (where === own || paths.inside(rootDir, where) || paths.inside(root, where)) return where;
  return new Skip(
    "checked-out-elsewhere",
    `${branch} is checked out in ${where}, which is not a worktree of a Jig task, and Jig never moves a checkout; finish the work there or switch it to another branch, then run again`,
  );
}

/** A working record of `jig upgrade --branches` itself: the recorder writes the words in the order they were typed. */
function ownRecord(command: string): boolean {
  const words = command.split(/[ \t]+/).filter((w) => w !== "");
  return words[0] === "upgrade" && words.includes("--branches");
}

const IN_PROGRESS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"];

/** The checks of a worktree before anything is written there: dirty, in-progress, busy. */
async function worktreeSkip(ctx: JigCtx, wt: string, verifyHolder: string | undefined): Promise<Skip | undefined> {
  const st = await git(ctx, wt, ["status", "--porcelain", "--untracked-files=no"]);
  if (st.code !== 0 || text(st.stdout).trim() !== "") {
    return new Skip("dirty", `there are uncommitted changes in ${wt}; commit them, then run again`);
  }
  for (const name of IN_PROGRESS) {
    const p = await git(ctx, wt, ["rev-parse", "--git-path", name]);
    if (p.code !== 0) continue;
    const rel = text(p.stdout).replace(/\n+$/, "");
    const abs = paths.isAbsolute(rel) ? rel : paths.join(wt, rel);
    if (fsi.exists(abs)) return new Skip("in-progress", `a ${name} is in progress in ${wt}; finish or abort it, then run again`);
  }
  const working = paths.join(wt, ".ai", "runtime", "working");
  const self = checkoutSession(ctx);
  const ttl = busySeconds(ctx);
  const now = Math.floor(Date.now() / 1000); // real clock: against a file's mtime
  for (const name of (readDir(working) ?? []).sort(byteCompare)) {
    const f = paths.join(working, name);
    if (!isRegularFile(f) || (self !== "" && name === self)) continue;
    const mtime = mtimeSeconds(f);
    if (mtime === undefined || recordValue(f, "ended") !== undefined) continue;
    const age = now < mtime ? 0 : now - mtime;
    if (age > ttl) continue;
    // This command's own record, which the recorder wrote in the checkout it runs in.
    if (ownRecord(recordValue(f, "command") ?? "")) continue;
    return new Skip("busy", `work is going on in ${wt} (${name}, ${age}s ago); run again when it has finished`);
  }
  if (verifyHolder !== undefined) {
    const checkout = verifyHolder.slice(verifyHolder.indexOf(" ") + 1);
    if (sameDir(checkout, wt)) return new Skip("busy", `\`jig verify\` is running in ${wt}; run again when it has finished`);
  }
  return undefined;
}

/** `git merge` of <base sha> into the branch checked out in <dir>; a failure is aborted and returned as a skip. */
async function mergeIn(ctx: JigCtx, dir: string, msg: string, baseSha: string, known: Merge): Promise<Skip | undefined> {
  const m = await git(ctx, dir, ["merge", "--no-edit", "-m", msg, baseSha]);
  if (m.code === 0) return undefined;
  const said = text(m.stdout) + text(m.stderr);
  let files: string[] = [];
  const u = await git(ctx, dir, ["diff", "--name-only", "--diff-filter=U"]);
  if (u.code === 0) files = text(u.stdout).split("\n").filter((l) => l !== "");
  const merging = (await git(ctx, dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).code === 0;
  if (merging && (await git(ctx, dir, ["merge", "--abort"])).code !== 0) {
    return new Skip("merge-left", `git did not merge (${firstLine(said)}), and \`git merge --abort\` failed too, so ${dir} is left in the middle of a merge; finish or abort it there yourself`);
  }
  if (files.length > 0 && known.state === "unknown") {
    return new Skip("conflict", `merging ${baseSha.slice(0, 7)} conflicts in ${files.join(", ")}; the merge was undone; merge the base into the branch yourself and resolve them`);
  }
  return new Skip("merge-refused", `git did not merge: ${firstLine(said)}; nothing was changed in the branch`);
}

/**
 * `jig upgrade --branches`: merge each behind branch's base into it, or say why not. Returns the JSON data object. The
 * text goes to `io.out` unless quiet.
 */
export async function cmdUpgradeBranches(
  ctx: JigCtx,
  io: { out(text: string): void; err(text: string): void },
  f: BranchesFlags,
): Promise<string> {
  const say = (line: string): void => {
    if (!f.quiet) io.out(`${line}\n`);
  };
  const level = cfg(ctx, ctx.keys, "agent.git", "none");
  if (!f.dryRun && !f.byHuman) {
    if (!LEVELS.includes(level)) throw die(`${WHO}: invalid agent.git: ${level} (expected none|commit|push|pr|merge); nothing was changed`);
    if (level === "none") {
      throw new JigError(
        "git-level",
        `${WHO}: agent.git is ${level} in this clone, so Jig commits nothing on its own; a person runs \`jig upgrade --branches --by human\`, or set agent.git to commit or higher. Nothing was changed`,
      );
    }
  }
  const defBase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const topRef = await baseRef(ctx, defBase);
  const top = topRef === "" ? "" : await versionAt(ctx, topRef);
  const entries: Entry[] = [];
  const open = (await openBranches(ctx)).filter((b) => top !== "" && b.version !== "" && versionNewer(versionCore(top), versionCore(b.version)));
  if (open.length > 0) {
    const verifyTtl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
    const verifyHolder = verifyTtl > 0 ? busyHolder(paths.join(cloneRoot(ctx.root), ".ai", "runtime", "verify"), verifyTtl) : undefined;
    const err = (t: string): void => io.err(t);
    {
      const list = await worktrees(ctx);
      for (const b of open) {
        const t = treeOf(list, b.branch);
        let e: Entry;
        try {
          e = await oneBranch(ctx, b, top, t, f, err, verifyHolder);
        } catch (x) {
          // One branch that could not be handled is a skip of its own: the branches merged before it stay reported.
          if (!(x instanceof JigError)) throw x;
          e = { branch: b.branch, base: b.base, from: b.version, to: "", worktree: null, action: "skipped", commit: null, code: x.code, reason: x.message };
        }
        entries.push(e);
        if (e.action === "merged") say(`merged ${b.base} into ${b.branch} (${(e.commit ?? "").slice(0, 7)})${e.worktree !== null ? ` in ${e.worktree}` : ""}`);
        else if (e.action === "would-merge") say(`would merge ${b.base} into ${b.branch}${e.worktree !== null ? ` in ${e.worktree}` : ""}`);
        else say(`skipped ${b.branch} (${e.code ?? ""}): ${e.reason ?? ""}`);
      }
    }
  }
  const done = entries.filter((e) => e.action !== "skipped").length;
  const skipped = entries.length - done;
  let outcome: string;
  if (entries.length === 0) {
    outcome = "nothing-to-do";
    say(top === "" ? `jig upgrade --branches: ${defBase} carries no Jig version here; nothing to do` : `jig upgrade --branches: every open branch carries Jig ${top}; nothing to do`);
  } else if (f.dryRun) {
    outcome = "planned";
    say(`jig upgrade --branches: ${done} would be merged, ${skipped} skipped; nothing was changed`);
  } else {
    outcome = done > 0 ? "merged" : "skipped";
    say(`jig upgrade --branches: ${done} merged, ${skipped} skipped; nothing was pushed`);
  }
  const q = (s: string | null): string => (s === null ? "null" : JSON.stringify(s));
  const rows = entries.map(
    (e) =>
      `{"branch":${q(e.branch)},"base":${q(e.base)},"from":${q(e.from)},"to":${q(e.to)},"worktree":${q(e.worktree)},"action":${q(e.action)},"commit":${q(e.commit)},"code":${q(e.code)},"reason":${q(e.reason)}}`,
  );
  return `{"mode":"branches","dry_run":${f.dryRun ? "true" : "false"},"to":${q(top === "" ? null : top)},"outcome":${q(outcome)},"branches":[${rows.join(",")}]}`;
}

/** One branch: the checks in order, then the merge (or, in a dry run, the word for it). */
async function oneBranch(
  ctx: JigCtx,
  b: OpenBranch,
  top: string,
  t: Tree | undefined,
  f: BranchesFlags,
  err: (t: string) => void,
  verifyHolder: string | undefined,
): Promise<Entry> {
  const entry = (worktree: string | null, action: Entry["action"], extra: { commit?: string; skip?: Skip; to?: string }): Entry => ({
    branch: b.branch,
    base: b.base,
    from: b.version,
    to: extra.to ?? "",
    worktree,
    action,
    commit: extra.commit ?? null,
    code: extra.skip?.code ?? null,
    reason: extra.skip?.reason ?? null,
  });
  const skip = (worktree: string | null, s: Skip, to = ""): Entry => entry(worktree, "skipped", { skip: s, to });
  const wtOf = t === undefined ? null : (fsi.physicalDir(t.path) ?? t.path);

  const bref = await baseRef(ctx, b.base);
  const baseVersion = bref === "" ? "" : await versionAt(ctx, bref);
  if (bref === "" || baseVersion === "" || !versionNewer(versionCore(baseVersion), versionCore(b.version)) || versionNewer(versionCore(top), versionCore(baseVersion))) {
    const why = bref === "" ? `${b.base} is neither here nor on origin; fetch it` : `${b.base} is on Jig ${baseVersion !== "" ? baseVersion : "unknown"}, not ${top}`;
    return skip(wtOf, new Skip("base-behind", `${why}; bring the upgrade into ${b.base} first (by its pull request), then run again`), baseVersion);
  }
  const to = baseVersion;
  const origin = await sha(ctx, `refs/remotes/origin/${b.branch}`);
  if (origin !== "" && !(await isAncestor(ctx, origin, `refs/heads/${b.branch}`))) {
    return skip(wtOf, new Skip("behind-origin", `origin/${b.branch} has commits ${b.branch} here does not, so a merge commit on top would make the push a non-fast-forward; update ${b.branch} from origin first, then run again`), to);
  }
  const place = placeFor(ctx, b.branch, t);
  if (place instanceof Skip) return skip(wtOf, place, to);
  if (place !== undefined) {
    const s = await worktreeSkip(ctx, place, verifyHolder);
    if (s !== undefined) return skip(place, s, to);
  }
  const baseSha = await sha(ctx, bref);
  const known = await mergeTree(ctx, `refs/heads/${b.branch}`, baseSha);
  if (known.state === "conflict") {
    return skip(place ?? null, new Skip("conflict", `merging ${b.base} conflicts in ${known.files.join(", ")}; merge ${b.base} into ${b.branch} yourself and resolve them`), to);
  }
  if (f.dryRun) return entry(place ?? null, "would-merge", { to });
  const msg = `Merge ${b.base} into ${b.branch}: Jig ${b.version} -> ${to}`;
  if (place !== undefined) return merged(ctx, b, to, place, place, msg, baseSha, known);
  // Jig's tree, under the clone's lock held for this one merge only, so that a hold stays inside the lock's ttl
  // (adr-20261104-a-write-goes-in-jigs-own-tree) however many branches the run goes through.
  const ot = new OwnTree(ctx, err);
  try {
    await ot.lockAndSweep(WHO);
    try {
      await ot.treeAdd("", b.branch);
    } catch (e) {
      if (e instanceof JigError && e.code === "branch-checked-out") {
        return skip(null, new Skip("checked-out-elsewhere", `${b.branch} was checked out elsewhere just now, and Jig never moves a checkout; run again`), to);
      }
      throw e;
    }
    return await merged(ctx, b, to, ot.tree, null, msg, baseSha, known);
  } finally {
    await ot.close();
  }
}

async function merged(ctx: JigCtx, b: OpenBranch, to: string, dir: string, shown: string | null, msg: string, baseSha: string, known: Merge): Promise<Entry> {
  let s = await mergeIn(ctx, dir, msg, baseSha, known);
  // In Jig's own tree a merge left half-done goes with the tree, which is removed right after; the branch never moved.
  if (s !== undefined && s.code === "merge-left" && shown === null) {
    s = new Skip("merge-refused", `${s.reason.replace(/, and `git merge --abort` failed too, so .*$/, "")}; Jig's tree it ran in was removed, and the branch is as it was`);
  }
  if (s !== undefined) {
    return { branch: b.branch, base: b.base, from: b.version, to, worktree: shown, action: "skipped", commit: null, code: s.code, reason: s.reason };
  }
  const head = await git(ctx, dir, ["rev-parse", "HEAD"]);
  return { branch: b.branch, base: b.base, from: b.version, to, worktree: shown, action: "merged", commit: text(head.stdout).replace(/\n+$/, ""), code: null, reason: null };
}
