// What every subcommand of `jig pr` shares (scripts/lib/pr.sh, "git, with nothing of the head's run", "names",
// "where things live", "the record", "the remote and the forge"): git that runs nothing of the head, the pull request's
// URL read into its parts, where its state and worktree live, and the remote of this clone that reaches it.
//
// bash keeps the pull request in globals (_PR_FORGE, _PR_HOST, _PR_TOKEN, …); here they are the fields of one `Pr`,
// handed to every function, set by the same steps in the same order.

import { absoluteRoot } from "../housekeeping/worktree.ts";
import type { Ctx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import type { ExecOpts, ExecResult } from "../exec.ts";
import { text } from "../exec.ts";
import type { NetDeadline } from "../forge/net.ts";
import { sshAliasHostname } from "../gh/origin.ts";
import { cfg } from "../storage/config.ts";
import type { LocalKeyLists } from "../storage/framework.ts";
import { isFile, physicalDir, recordGet } from "../storage/pr.ts";
import { cloneRoot } from "../storage/revision.ts";
import { paths } from "../os/paths.ts";

/** The usage line every refusal of a word repeats (PR_USAGE). */
export const PR_USAGE =
  "usage: jig pr fetch <url> | jig pr reviewers [--base <branch>] [--json] | jig pr followup <n|url> [--login <login>] | jig pr draft <n|url> [--from <file>] | jig pr comments check <n|url> | jig pr comments post <n|url> --shown <hash> | jig pr list | jig pr cleanup <n|url>";

/** Where `jig pr` runs: the repository it was started in (JIG_PROJECT, physical), with the framework's key lists. */
export interface PrEnv {
  /** `root` is JIG_PROJECT: the top level of the checkout jig runs in, physical. */
  readonly base: Ctx;
  readonly keys: LocalKeyLists;
  readonly lib: string | undefined;
  /** jig_net's deadline: none is set by `jig pr`, so every call is unbounded. */
  readonly deadline: NetDeadline;
  /** Lines a person reads go here (stdout and stderr of the command). */
  readonly out: (t: string) => void;
  readonly err: (t: string) => void;
}

/** The pull request a command works on and the account it reads it as: bash's _PR_* globals. */
export interface Pr {
  forge: "" | "github" | "gitlab";
  forgeName: string;
  host: string;
  owner: string;
  repo: string;
  n: string;
  url: string;
  /** `<owner>/<repo>` (_PR_SLUG). */
  slug: string;
  /** The token the next gh call uses (_PR_TOKEN); empty leaves gh to its own choice. */
  token: string;
  accounts: string;
  active: string;
  tokenEnv: string;
  login: string;
  why: string;
  /** What the account may do (_PR_ACC): comment, read or none. */
  acc: string;
  /** GitLab: the next glab call keeps the environment's token (_PR_GL_ENV). */
  glEnv: boolean;
  /** GitLab: the project's numeric id (_PR_GL_PID). */
  glPid: string;
}

export function newPr(): Pr {
  return { forge: "", forgeName: "", host: "", owner: "", repo: "", n: "", url: "", slug: "", token: "", accounts: "", active: "", tokenEnv: "", login: "", why: "", acc: "", glEnv: false, glPid: "" };
}

// --- git, with nothing of the head's run ------------------------------------------

/**
 * `_pr_git <dir> <args>...`: git in <dir> with hooks pointed at /dev/null, submodules not followed and LFS objects not
 * downloaded.
 */
export function prGit(p: PrEnv, dir: string, args: readonly string[], opts: ExecOpts = {}): Promise<ExecResult> {
  return p.base.exec("git", ["-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", ...args], {
    ...opts,
    env: { GIT_LFS_SKIP_SMUDGE: "1", ...(opts.env ?? {}) },
  });
}

/** `$(_pr_git ...)`: its stdout without trailing newlines, or undefined when git failed. */
export async function prGitOut(p: PrEnv, dir: string, args: readonly string[], opts: ExecOpts = {}): Promise<string | undefined> {
  let r: ExecResult;
  try {
    r = await prGit(p, dir, args, opts);
  } catch {
    return undefined;
  }
  if (r.code !== 0) return undefined;
  return text(r.stdout).replace(/\n+$/, "");
}

/** The project: JIG_PROJECT. */
export function project(p: PrEnv): string {
  return p.base.root;
}

/** `jig_config_clone_root`: the clone's main checkout. */
export function clone(p: PrEnv): string {
  return cloneRoot(project(p));
}

/**
 * `_pr_refuse_inside_a_review_tree`: jig pr runs in the person's own checkout, never in a review tree. A checkout named
 * `.pr-<n>` that is not the clone's main checkout is taken for one.
 */
export function refuseInsideReviewTree(p: PrEnv): void {
  const name = paths.basename(project(p));
  if (!/^\.pr-[0-9]/.test(name)) return;
  const c = clone(p);
  if (c !== project(p)) throw die(`pr: ${project(p)} is a pull request's review tree; run jig pr in your own checkout (${c})`);
}

// --- names --------------------------------------------------------------------------

/** An owner, repository or GitLab path segment: [A-Za-z0-9._-], and never `.` or `..`. */
export function validSlugPart(s: string): boolean {
  return s !== "" && s !== "." && s !== ".." && /^[A-Za-z0-9._-]+$/.test(s);
}

/** A pull request number: digits only, no leading zero, at most nine of them. */
export function validNumber(s: string): boolean {
  return /^[1-9][0-9]{0,8}$/.test(s);
}

/** `${s%%sep*}`. */
function beforeFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/** `${s#*sep}`. */
function afterFirst(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/**
 * `_pr_parse_url <url>`: the forge, host, owner, repository, number and canonical URL of a GitHub pull request or a
 * GitLab merge request, into `pr`; false for anything else (and `pr` then as bash leaves its globals: untouched).
 */
export function parseUrl(pr: Pr, url: string): boolean {
  let rest: string;
  if (url.startsWith("https://")) rest = url.slice(8);
  else if (url.startsWith("http://")) rest = url.slice(7);
  else return false;
  rest = beforeFirst(rest, "#");
  rest = beforeFirst(rest, "?");
  const host = beforeFirst(rest, "/");
  if (host === rest) return false;
  if (host === "" || !/^[A-Za-z0-9.:-]+$/.test(host)) return false;
  let path = afterFirst(rest, "/");
  if (/\/-\/merge_requests\//.test(path)) return parseGitlab(pr, host, path);
  const owner = beforeFirst(path, "/");
  path = afterFirst(path, "/");
  const repo = beforeFirst(path, "/");
  path = afterFirst(path, "/");
  const kind = beforeFirst(path, "/");
  path = afterFirst(path, "/");
  const n = beforeFirst(path, "/");
  if (kind !== "pull") return false;
  if (!validSlugPart(owner) || !validSlugPart(repo) || !validNumber(n)) return false;
  pr.forge = "github";
  pr.forgeName = "GitHub";
  pr.host = host.toLowerCase();
  pr.owner = owner;
  pr.repo = repo;
  pr.n = n;
  pr.url = `https://${pr.host}/${owner}/${repo}/pull/${n}`;
  return true;
}

/** `_pr_parse_gitlab <host> <path>`: the GitLab half of parseUrl. */
function parseGitlab(pr: Pr, host: string, path: string): boolean {
  const marker = "/-/merge_requests/";
  // `${2%%/-/merge_requests/*}` and `${2#*/-/merge_requests/}`.
  const proj = path.slice(0, path.indexOf(marker));
  const rest = path.slice(path.indexOf(marker) + marker.length);
  const n = beforeFirst(rest, "/");
  if (!validNumber(n)) return false;
  if (!proj.includes("/")) return false;
  for (const seg of proj.split("/")) if (!validSlugPart(seg)) return false;
  pr.forge = "gitlab";
  pr.forgeName = "GitLab";
  pr.host = host.toLowerCase();
  pr.owner = proj.slice(0, proj.lastIndexOf("/"));
  pr.repo = proj.slice(proj.lastIndexOf("/") + 1);
  pr.n = n;
  pr.url = `https://${pr.host}/${proj}/-/merge_requests/${n}`;
  return true;
}

/** `_pr_resolve <who> <n|url>`: pr.n from a number or a pull request URL; a URL must be the one recorded for that number. */
export async function resolveArg(p: PrEnv, pr: Pr, who: string, arg: string): Promise<void> {
  if (validNumber(arg)) {
    pr.n = arg;
    return;
  }
  if (!parseUrl(pr, arg)) throw new JigError("usage", `pr ${who}: not a pull request number or URL: ${arg}`);
  const rec = `${await stateDir(p, pr.n)}/record`;
  if (isFile(rec)) {
    const recorded = recordGet(rec, "url");
    if (recorded !== pr.url) throw die(`pr ${who}: pull request ${pr.n} of this clone is ${recorded}, not ${pr.url}`);
  }
}

// --- where things live ----------------------------------------------------------------

/** `_pr_common_dir`: the clone's git directory, physical; undefined when git cannot say. */
export async function commonDir(p: PrEnv): Promise<string | undefined> {
  const d = await prGitOut(p, project(p), ["rev-parse", "--git-common-dir"]);
  if (d === undefined) return undefined;
  const abs = paths.isAbsolute(paths.fromOs(d)) ? paths.fromOs(d) : paths.join(project(p), d);
  return physicalDir(abs);
}

/**
 * `_pr_state_dir <n>`: the clone's own .ai/workspace/pr/<n>/ when Jig is installed there and git ignores that path;
 * otherwise <git-common-dir>/jig/pr/<n>/.
 */
export async function stateDir(p: PrEnv, n: string): Promise<string> {
  if (!validNumber(n)) throw die(`pr: not a pull request number: ${n}`);
  const c = clone(p);
  if (isFile(`${c}/.ai/config.yaml`)) {
    let ignored = false;
    try {
      const r = await prGit(p, c, ["check-ignore", "-q", `.ai/workspace/pr/${n}/record`]);
      ignored = r.code === 0;
    } catch {
      ignored = false;
    }
    if (ignored) return `${c}/.ai/workspace/pr/${n}`;
  }
  const common = await commonDir(p);
  if (common === undefined || common === "") throw die("pr: cannot find this clone's git directory");
  return `${common}/jig/pr/${n}`;
}

/** `_pr_worktree_path <n>`: <git.worktree_root>/.pr-<n>, a relative root joined to the clone's main checkout. */
export function worktreePath(p: PrEnv, n: string): string {
  if (!validNumber(n)) throw die(`pr: not a pull request number: ${n}`);
  const c = clone(p);
  let root = cfg({ root: project(p) }, p.keys, "git.worktree_root", "");
  if (root === "") root = `../${paths.basename(c)}.worktrees`;
  const abs = absoluteRoot(root);
  return abs !== undefined ? `${abs}/.pr-${n}` : `${c}/${root}/.pr-${n}`;
}

/** `_pr_physical <path>`: every link resolved, or "" when it does not exist. */
export function physical(path: string): string {
  return physicalDir(path) ?? "";
}

/**
 * `_pr_worktree_kind <path>`: what git says stands at <path> — `detached`, `locked` (a detached worktree somebody
 * locked), `branch` (a worktree with a branch checked out), or `none`. Compared physically.
 */
export async function worktreeKind(p: PrEnv, path: string): Promise<"detached" | "locked" | "branch" | "none"> {
  const want = physical(path);
  if (want === "") return "none";
  let out = "";
  try {
    const r = await prGit(p, project(p), ["worktree", "list", "--porcelain"]);
    out = text(r.stdout);
  } catch {
    out = "";
  }
  let found = false;
  let kind = "";
  let locked = false;
  const lines = out.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("worktree ")) {
      if (found) break;
      if (physical(paths.fromOs(line.slice("worktree ".length))) === want) found = true;
    } else if (line === "detached") {
      if (found) kind = "detached";
    } else if (line.startsWith("branch ")) {
      if (found) kind = "branch";
    } else if (line === "locked" || line.startsWith("locked ")) {
      if (found) locked = true;
    }
  }
  if (!found) return "none";
  if (kind === "detached" && locked) return "locked";
  return kind === "detached" ? "detached" : "branch";
}

// --- the remote ------------------------------------------------------------------------

/**
 * `_pr_remote_names <remote-url> <host> <owner/repo>`: whether <remote-url> reaches <owner/repo> on <host> — https,
 * ssh:// or scp form, `.git` or not, without regard to case, an SSH alias resolved to the host it stands for.
 */
export async function remoteNames(p: PrEnv, url: string, host: string, slug: string): Promise<boolean> {
  let h: string;
  let path: string;
  if (url.includes("://")) {
    path = afterFirst(url, "://");
    h = beforeFirst(path, "/");
    path = afterFirst(path, "/");
    h = afterFirst(h, "@");
    h = beforeFirst(h, ":");
  } else if (url.includes(":")) {
    h = beforeFirst(url, ":");
    if (h.includes("/")) return false;
    h = afterFirst(h, "@");
    path = afterFirst(url, ":");
  } else {
    return false;
  }
  if (path.startsWith("/")) path = path.slice(1);
  if (path.endsWith("/")) path = path.slice(0, -1);
  if (path.endsWith(".git")) path = path.slice(0, -4);
  if (path.toLowerCase() !== slug.toLowerCase()) return false;
  const bare = beforeFirst(host, ":");
  if (h.toLowerCase() === bare) return true;
  const alias = await sshAliasHostname(p.base, url);
  return alias !== "" && alias.toLowerCase() === bare;
}

/** `_pr_remote_for <host> <owner/repo>`: the first remote of this clone that reaches the repository, as configured. */
export async function remoteFor(p: PrEnv, host: string, slug: string): Promise<string | undefined> {
  const names = (await prGitOut(p, project(p), ["remote"])) ?? "";
  for (const name of names.split("\n")) {
    if (name === "") continue;
    const url = await prGitOut(p, project(p), ["config", "--get", `remote.${name}.url`]);
    if (url === undefined) continue;
    if (await remoteNames(p, url, host, slug)) return name;
  }
  return undefined;
}
