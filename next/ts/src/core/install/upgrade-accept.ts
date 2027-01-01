// `jig upgrade --accept-commits <sha>` (core/install/upgrade.ts `treeBegin`, `unmerged`): which commits of an upgrade's branch
// are not Jig's, whether they touch Jig's own files, and the words of the refusals and of the commands they name. Nothing here
// writes: a person's commits are read, never rewritten or moved.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { isJigsCommit, jigsPaths, manifestPathsAt, versionAt } from "../housekeeping/branches.ts";

/** A commit on the upgrade's branch that is not Jig's, as a person is shown it. */
export interface ForeignCommit {
  readonly sha: string;
  readonly author: string;
  readonly subject: string;
  /** Its own change: of a merge, only what differs from every parent. */
  readonly files: readonly string[];
  /** Of a merge: each parent that changed files the result holds otherwise, as when one side of a conflict was kept. */
  readonly drops: readonly { readonly sha: string; readonly subject: string; readonly files: readonly string[] }[];
}

/** A commit that reads as Jig's upgrade (`isJigsCommit`). */
export interface JigCommit {
  readonly sha: string;
  readonly subject: string;
  /** A later run of Jig on the branch: it says it upgraded from the version it upgrades to, which its parent records. */
  readonly again: boolean;
}

export interface BranchCommits {
  /** What a person is shown and accepts, newest first: every commit but the one Jig cut the branch with and its later runs. */
  readonly foreign: readonly ForeignCommit[];
  /** Jig's later runs on the branch, newest first: carried with the upgrade, and named. */
  readonly again: readonly ForeignCommit[];
  /** Every commit that reads as Jig's, newest first. */
  readonly jigs: readonly JigCommit[];
  /** The commit Jig cut the branch with: the oldest of `jigs`, "" for none. */
  readonly jig: string;
}

/** A commit's author, subject and file names are a stranger's bytes: no control or formatting character reaches a terminal. */
export const clean = (s: string): string => s.replace(/[\p{Cc}\p{Cf}]/gu, "");

/** A word of a printed command, quoted only when a shell would read it otherwise. */
export const shellWord = (s: string): string => (/^[A-Za-z0-9_/.:@~+-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** A git read that fails refuses the run: an empty answer would read as "no commit" or "no file changed". */
const unread = (cmd: string): Error => die(`upgrade: git ${cmd} failed, so what the upgrade's branch carries cannot be told; nothing was sent`);

async function out(ctx: JigCtx, args: readonly string[]): Promise<string> {
  const r = await git(ctx, ctx.root, args);
  if (r.code !== 0) throw unread(args[0] ?? "");
  return text(r.stdout);
}

/** File names as git prints them with -z. */
const names = (s: string): string[] => s.split("\0").filter((f) => f !== "");

const differ = async (ctx: JigCtx, a: string, b: string): Promise<string[]> => names(await out(ctx, ["diff", "--name-only", "--no-renames", "-z", a, b]));

/** The best common ancestors of two commits, none for histories of their own (git exits 1). */
async function mergeBases(ctx: JigCtx, a: string, b: string): Promise<string[]> {
  const r = await git(ctx, ctx.root, ["merge-base", "--all", a, b]);
  if (r.code !== 0 && r.code !== 1) throw unread("merge-base");
  return text(r.stdout).split("\n").filter((l) => l !== "");
}

/**
 * Of the merge `sha`: per parent, the files that parent changed since it and another parent parted, which the result holds
 * otherwise and the combined diff (`listed`) does not show.
 */
async function drops(ctx: JigCtx, sha: string, parents: readonly string[], listed: ReadonlySet<string>): Promise<ForeignCommit["drops"]> {
  const found: ForeignCommit["drops"][number][] = [];
  for (const p of parents) {
    const changed = new Set<string>();
    for (const other of parents) {
      if (other === p) continue;
      const bases = await mergeBases(ctx, p, other);
      if (bases.length === 0) for (const f of names(await out(ctx, ["ls-tree", "-r", "--name-only", "-z", p]))) changed.add(f);
      for (const b of bases) for (const f of await differ(ctx, b, p)) changed.add(f);
    }
    if (changed.size === 0) continue;
    const files = (await differ(ctx, p, sha)).filter((f) => changed.has(f)).map(clean).filter((f) => !listed.has(f));
    if (files.length > 0) found.push({ sha: p, subject: clean((await out(ctx, ["log", "-1", "--format=%s", p])).replace(/\n$/, "")), files });
  }
  return found;
}

/** The commits of `tips` above `base`. */
export async function branchCommits(ctx: JigCtx, base: string, tips: readonly string[], label: string): Promise<BranchCommits> {
  const shas = (await out(ctx, ["rev-list", "--topo-order", ...tips, "--not", base])).split("\n").filter((l) => l !== "");
  const jigs: JigCommit[] = [];
  for (const sha of shas) {
    const allowed = await jigsPaths(ctx, base, sha);
    const is = allowed === undefined ? undefined : await isJigsCommit(ctx, sha, label, allowed);
    if (is === undefined) throw unread("diff");
    if (!is) continue;
    const subject = (await out(ctx, ["log", "-1", "--format=%s", sha])).replace(/\n$/, "");
    const from = /^Upgrade Jig (.*) -> /.exec(subject)?.[1];
    jigs.push({ sha, subject: clean(subject), again: from === label && (await versionAt(ctx, `${sha}^`)) === label });
  }
  // Newest first, so the last one is the oldest: the commit the branch was cut with, never counted as a later run.
  const jig = jigs.at(-1)?.sha ?? "";
  const later = new Set(jigs.filter((c) => c.again && c.sha !== jig).map((c) => c.sha));
  const foreign: ForeignCommit[] = [];
  const again: ForeignCommit[] = [];
  for (const sha of shas) {
    if (sha === jig) continue;
    const [author = "", subject = "", parents = ""] = (await out(ctx, ["log", "-1", "--format=%an%x00%s%x00%P", sha])).replace(/\n$/, "").split("\0");
    const files = names(await out(ctx, ["diff-tree", "--root", "--no-commit-id", "--name-only", "--no-renames", "-r", "-c", "-z", sha])).map(clean);
    const of = parents.split(" ").filter((p) => p !== "");
    const commit = { sha, author: clean(author), subject: clean(subject), files, drops: of.length > 1 ? await drops(ctx, sha, of, new Set(files)) : [] };
    (later.has(sha) ? again : foreign).push(commit);
  }
  return { foreign, again, jigs, jig };
}

/** Jig's files as `tip` holds them against one of Jig's commits that holds them otherwise. */
export interface Altered {
  readonly commit: JigCommit;
  readonly files: readonly string[];
  /** The commit is not in `tip`: it stands on the other side of tips that parted. */
  readonly absent: boolean;
  /** Jig's commits are one line with one cut and its later runs, so putting the files back as `commit` has them satisfies every one. */
  readonly restorable: boolean;
}

/**
 * The first of Jig's commits whose files `tip` holds otherwise: the paths its manifest records, and the manifest itself.
 * `AGENTS.md` and the runtimes' hook files are the project's and are not among them. The commits `tip` contains are asked
 * before those it does not.
 *
 * A file counts when `tip` changed it since it parted from the commit. A later run of Jig (one made on top of another commit
 * of Jig's) answers only for the files it changed itself, and what it changed is not asked of the commits below it: a file it
 * kept as a person had it stays the person's change. A manifest that cannot be read, or lists nothing, refuses the run.
 */
export async function alteredJigFiles(ctx: JigCtx, jigs: readonly JigCommit[], tip: string): Promise<Altered | undefined> {
  const ancestor = async (a: string, b: string): Promise<boolean> => {
    const r = await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b]);
    if (r.code !== 0 && r.code !== 1) throw unread("merge-base");
    return r.code === 0;
  };
  /** Of each later run: the commits of Jig's it was made on top of. */
  const below = new Map<string, Set<string>>();
  for (const later of jigs.filter((c) => c.again)) {
    const under = new Set<string>();
    for (const c of jigs) if (c.sha !== later.sha && (await ancestor(c.sha, later.sha))) under.add(c.sha);
    if (under.size > 0) below.set(later.sha, under);
  }
  // Later runs made side by side answer to each other too: one line of commits, or no putting back satisfies them all.
  let oneLine = true;
  for (const [i, a] of jigs.entries()) for (const b of jigs.slice(i + 1)) oneLine &&= (await ancestor(a.sha, b.sha)) || (await ancestor(b.sha, a.sha));
  const restorable = oneLine && jigs.length - below.size <= 1;
  const inTip: JigCommit[] = [];
  const outside: JigCommit[] = [];
  for (const c of jigs) ((await ancestor(c.sha, tip)) ? inTip : outside).push(c);
  for (const commit of [...inTip, ...outside]) {
    if (commit.sha === tip) continue;
    const absent = outside.includes(commit);
    const listed = await manifestPathsAt(ctx, commit.sha);
    if (listed === undefined || listed.length === 0) {
      throw die(`upgrade: the manifest of Jig's commit ${commit.sha.slice(0, 12)} ${listed === undefined ? "could not be read" : "lists no file"}, so whether Jig's files were changed after it cannot be told; nothing was sent. Review the branch and merge it yourself`);
    }
    const owned = new Set([...listed, ".ai/manifest"]);
    owned.delete("AGENTS.md");
    let files = (await differ(ctx, commit.sha, tip)).filter((f) => owned.has(f));
    if (below.has(commit.sha)) {
      const own = new Set(await differ(ctx, `${commit.sha}^`, commit.sha));
      files = files.filter((f) => own.has(f));
    }
    // Tips that parted may have several merge bases, each side having merged the other: a file one base holds as the tip
    // does came from there, so the tip's own change differs from every one.
    for (const base of absent ? await mergeBases(ctx, commit.sha, tip) : []) {
      const since = new Set(await differ(ctx, base, tip));
      files = files.filter((f) => since.has(f));
    }
    for (const later of inTip) {
      if (files.length === 0 || !below.get(later.sha)?.has(commit.sha)) continue;
      const placed = new Set(await differ(ctx, `${later.sha}^`, later.sha));
      files = files.filter((f) => !placed.has(f));
    }
    if (files.length > 0) return { commit, files, absent, restorable };
  }
  return undefined;
}

/**
 * Whether the files can be asked back as `altered.commit` has them, with the branch then ending merged: asked only of tips that
 * did not part. Jig's commits are one line, no later run changed one of the files, the commit holds each, and the base changed
 * none since Jig cut its commit `jig`, whatever the branch holds now: its history says, not the contents. Else no such advice.
 */
export async function canPutBack(ctx: JigCtx, base: string, jig: string, jigs: readonly JigCommit[], altered: Altered): Promise<boolean> {
  const { commit, files } = altered;
  if (!altered.restorable) return false;
  for (const c of jigs) if (c.again && c.sha !== jig && (await differ(ctx, `${c.sha}^`, c.sha)).some((f) => files.includes(f))) return false;
  // Along the base's own line: a branch merged into it from before an older change of the file is not a change of the base's.
  if ((await out(ctx, ["rev-list", "-1", "--first-parent", `${jig}^..${base}`, "--", ...files])) !== "") return false;
  return names(await out(ctx, ["ls-tree", "-r", "--name-only", "-z", commit.sha, "--", ...files])).length === files.length;
}

/**
 * Of `files`, those `tip` holds as the merged base has them, where the base changed them after Jig cut its commit: the base's
 * change, not a person's to put back.
 */
export async function changedOnBase(ctx: JigCtx, base: string, jig: string, tip: string, files: readonly string[]): Promise<string[]> {
  const [merged] = await mergeBases(ctx, base, tip);
  if (merged === undefined) return [];
  const own = new Set(await differ(ctx, merged, tip));
  const base2 = new Set(await differ(ctx, `${jig}^`, merged));
  return files.filter((f) => !own.has(f) && base2.has(f));
}

/** The list a person decides on: every commit, its author and subject, its files, and what a merge of it left out. */
export function commitList(commits: readonly ForeignCommit[]): string {
  return commits
    .map((c) => {
      const lines = [`  ${c.sha.slice(0, 12)} ${c.author}: ${c.subject}`];
      if (c.files.length > 0) lines.push(`      ${c.files.join(", ")}`);
      else if (c.drops.length === 0) lines.push("      (no change of its own)");
      for (const d of c.drops) lines.push(`      this merge keeps another version than ${d.sha.slice(0, 12)} "${d.subject}" has of: ${d.files.join(", ")}`);
      return lines.join("\n");
    })
    .join("\n");
}

/** The command of a repeat, with the `--from` and `--unreleased` of the run that says it; accepting the branch at `sha`, "" for none. */
export function retryCommand(sha: string, from: string | undefined, unreleased: boolean): string {
  return `jig upgrade${sha === "" ? "" : ` --accept-commits ${sha}`}${from === undefined ? "" : ` --from ${shellWord(from)}`}${unreleased ? " --unreleased" : ""}`;
}

/** How this clone's branch stands to origin's. `local-only`: origin has no branch of the name. */
export type Tips = "behind" | "ahead" | "diverged" | "local-only";

/** The sentence that brings the two together, with git's own commands; `tree` is the worktree that has the branch, "" for none. */
export function syncWords(tips: Tips, branch: string, tree: string): string {
  const at = tree === "" ? "git" : `git -C ${shellWord(tree)}`;
  const push = `\`git push origin ${branch}\``;
  switch (tips) {
    case "behind":
      return `${branch} here is behind origin's: run \`${tree === "" ? `git fetch origin ${branch}:${branch}` : `${at} pull --ff-only origin ${branch}`}\``;
    case "ahead":
      return `${branch} here has commits origin does not: publish them yourself with ${push}`;
    case "local-only":
      return `${branch} is only here: publish it yourself with \`git push -u origin ${branch}\``;
    default:
      return `${branch} here and on origin have diverged: ${tree === "" ? `\`git checkout ${branch}\`, ` : ""}\`${at} pull --no-rebase origin ${branch}\`, then \`${at} push origin ${branch}\``;
  }
}
