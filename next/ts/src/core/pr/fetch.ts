// `jig pr fetch <url>` (scripts/lib/pr.sh `_pr_fetch` and the issue lookup before it): the pull request's head and base
// into refs of Jig's own, a detached worktree at the head, the record, and what the review starts from — the diff, the
// rules at the base, the head branch and the issue candidates.

import { nowUtc } from "../clock.ts";
import { JigError, die } from "../errors.ts";
import { programOnPath, text } from "../exec.ts";
import { sshFirstWord } from "../forge/forge.ts";
import { net } from "../forge/net.ts";
import { paths } from "../os/paths.ts";
import { configValue } from "../storage/flat.ts";
import { exists, isFile, mkdirs, recordGet, writeAtomic } from "../storage/pr.ts";
import type { Pr, PrEnv } from "./common.ts";
import { PR_USAGE, newPr, parseUrl, physical, prGit, prGitOut, project, remoteFor, stateDir, worktreeKind, worktreePath } from "./common.ts";
import { ghOut, proposeLogin, pullInfo } from "./github.ts";
import { glMrInfo, glProposeLogin } from "./gitlab.ts";
import type { GlMr } from "./gitlab.ts";
import { fetchOpts, methodLines } from "./shared.ts";

// --- the issue a pull request implements ------------------------------------------------

/** `jig_strip_quotes`: one pair of surrounding quotes removed. */
function stripQuotes(v: string): string {
  if (v.length >= 2 && ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))) return v.slice(1, -1);
  return v;
}

/**
 * `_pr_issue_pattern_at_v <var> <sha>`: task.issue_pattern of `.ai/config.yaml` as it is at commit <sha> of the reviewed
 * repository, with one pair of surrounding quotes removed; empty when the commit has no such file or the file no key.
 */
export async function issuePatternAt(p: PrEnv, sha: string): Promise<string> {
  let val = "";
  try {
    const r = await prGit(p, project(p), ["show", `${sha}:.ai/config.yaml`]);
    if (r.code === 0) val = configValue(text(r.stdout), "task.issue_pattern") ?? "";
  } catch {
    val = "";
  }
  return stripQuotes(val);
}

/** awk could not read the pattern (its exit status 2). */
export class PatternUnreadable extends Error {}

const POSIX_CLASSES: Readonly<Record<string, string>> = {
  alpha: "A-Za-z",
  digit: "0-9",
  alnum: "A-Za-z0-9",
  upper: "A-Z",
  lower: "a-z",
  space: " \\t\\n\\r\\f\\v",
  blank: " \\t",
  punct: "!-/:-@\\[-`{-~",
  print: " -~",
  graph: "!-~",
  cntrl: "\\x00-\\x1f\\x7f",
  xdigit: "0-9A-Fa-f",
};

/** A literal character as a JavaScript regular expression takes it. */
function lit(c: string): string {
  if (/^[A-Za-z0-9_ ]$/.test(c)) return c;
  const cp = c.codePointAt(0) as number;
  if (cp < 256) return `\\x${cp.toString(16).padStart(2, "0")}`;
  return c;
}

/** awk's escapes in a regular expression or bracket: `\n`, `\t` and the like; any other character stands for itself. */
function escapeChar(c: string): string {
  switch (c) {
    case "n":
      return "\n";
    case "t":
      return "\t";
    case "r":
      return "\r";
    case "f":
      return "\f";
    case "v":
      return "\v";
    case "a":
      return "\x07";
    case "b":
      return "\b";
    default:
      return c;
  }
}

/**
 * An ERE as awk reads it, as a JavaScript regular expression source. Throws PatternUnreadable where awk would give up
 * (an unterminated bracket or group, a bad range); the dots of awk and JavaScript differ only on a newline, which no
 * record holds.
 */
export function ereToJs(pat: string): string {
  let out = "";
  let i = 0;
  const n = pat.length;
  while (i < n) {
    const c = pat[i] as string;
    i++;
    if (c === "\\") {
      if (i >= n) throw new PatternUnreadable();
      out += lit(escapeChar(pat[i] as string));
      i++;
    } else if (c === "[") {
      let neg = false;
      if (pat[i] === "^") {
        neg = true;
        i++;
      }
      let first = true;
      let closed = false;
      const items: string[] = [];
      while (i < n) {
        const d = pat[i] as string;
        if (d === "]" && !first) {
          closed = true;
          i++;
          break;
        }
        first = false;
        if (d === "[" && pat[i + 1] === ":") {
          const end = pat.indexOf(":]", i + 2);
          if (end < 0) throw new PatternUnreadable();
          const cls = POSIX_CLASSES[pat.slice(i + 2, end)];
          if (cls === undefined) throw new PatternUnreadable();
          items.push(cls);
          i = end + 2;
          continue;
        }
        if (d === "[" && (pat[i + 1] === "." || pat[i + 1] === "=")) throw new PatternUnreadable();
        let ch = d;
        i++;
        if (d === "\\") {
          if (i >= n) throw new PatternUnreadable();
          ch = escapeChar(pat[i] as string);
          i++;
        }
        // A range `a-z`: the dash between two characters, not last before `]`.
        if (pat[i] === "-" && i + 1 < n && pat[i + 1] !== "]") {
          let hi = pat[i + 1] as string;
          i += 2;
          if (hi === "\\") {
            if (i >= n) throw new PatternUnreadable();
            hi = escapeChar(pat[i] as string);
            i++;
          }
          if (ch > hi) throw new PatternUnreadable();
          items.push(`${lit(ch)}-${lit(hi)}`);
        } else items.push(lit(ch));
      }
      if (!closed) throw new PatternUnreadable();
      const body = items.join("");
      out += neg ? `[^${body}]` : `[${body}]`;
    } else if (c === "(") {
      if (pat[i] === "?") throw new PatternUnreadable();
      out += "(";
    } else if (c === "{") {
      const m = /^\{[0-9]+(,[0-9]*)?\}/.exec(pat.slice(i - 1));
      if (m !== null) {
        out += m[0];
        i += m[0].length - 1;
      } else out += "\\{";
    } else if (c === "}") {
      out += "\\}";
    } else {
      out += c;
    }
  }
  try {
    new RegExp(`(?:${out})`, "s");
  } catch {
    throw new PatternUnreadable();
  }
  return out;
}

/** awk's `match`: the longest of the leftmost matches, where JavaScript takes the first it finds. */
class Matcher {
  private find: RegExp | undefined;
  private head: RegExp | undefined;
  private full: RegExp | undefined;
  private readonly complex: boolean;
  private readonly src: string;

  constructor(pat: string) {
    this.src = pat;
    this.complex = pat.includes("|") || pat.includes("(");
  }

  /** awk compiles a dynamic expression where it first uses it; so does this. */
  private compile(): void {
    if (this.find !== undefined) return;
    const js = ereToJs(this.src);
    this.find = new RegExp(`(?:${js})`, "s");
    this.head = new RegExp(`^(?:${js})`, "s");
    this.full = new RegExp(`^(?:${js})$`, "s");
  }

  private longest(s: string, start: number, len: number): number {
    if (!this.complex) return len;
    const full = this.full as RegExp;
    for (let e = s.length; e > start + len; e--) if (full.test(s.slice(start, e))) return e - start;
    return len;
  }

  /** `match(s, "(" pat ")")`: [RSTART - 1, RLENGTH], or undefined. */
  anywhere(s: string): [number, number] | undefined {
    this.compile();
    const m = (this.find as RegExp).exec(s);
    if (m === null) return undefined;
    return [m.index, this.longest(s, m.index, m[0].length)];
  }

  /** `match(s, "^(" pat ")")`: RLENGTH, or undefined. */
  atStart(s: string): number | undefined {
    this.compile();
    const m = (this.head as RegExp).exec(s);
    if (m === null) return undefined;
    return this.longest(s, 0, m[0].length);
  }
}

/**
 * `_pr_issue_candidates <pattern> <head branch> <title> <body>`: one `<issue><TAB><where>` line per distinct candidate,
 * at most five, in the order head branch, title, body; a last line `more<TAB>-` when more matches exist. Throws
 * PatternUnreadable where awk exits 2.
 */
export function issueCandidates(pattern: string, branch: string, title: string, body: string): string[] {
  const m = new Matcher(pattern);
  const idx = new Map<string, number>();
  const val: string[] = [];
  const src: string[] = [];
  const seen = new Set<string>();
  let more = false;
  const add = (v0: string, where: string): void => {
    const v = v0.replace(/[\x00-\x1f\x7f]/g, " ");
    let k = idx.get(v);
    if (k === undefined) {
      if (val.length >= 5) {
        more = true;
        return;
      }
      k = val.length;
      idx.set(v, k);
      val.push(v);
      src.push("");
    }
    const sk = `${k}\u0000${where}`;
    if (!seen.has(sk)) {
      seen.add(sk);
      src[k] = (src[k] === "" ? "" : `${src[k]}, `) + where;
    }
  };
  const word = /[A-Za-z0-9_]/;
  const scan = (t: string, where: string): void => {
    let pos = 0;
    while (pos < t.length) {
      const r = m.anywhere(t.slice(pos));
      if (r === undefined) break;
      const p = pos + r[0];
      const len = r[1];
      if (len < 1) {
        pos = p + 1;
        continue;
      }
      const tok = t.slice(p, p + len);
      const before = p > 0 ? (t[p - 1] as string) : "";
      const after = t.slice(p + len, p + len + 1);
      if (!word.test(before) && !word.test(after) && (!/^[0-9]+$/.test(tok) || before === "#")) {
        add(tok, where);
        pos = p + len;
      } else pos = p + 1;
    }
  };
  // Per segment of `/`: the pattern anchored at its start, kept at the segment's end or before `-`, `_` or `.`.
  const segs = branch === "" ? [] : branch.split("/");
  for (const seg of segs) {
    const len = m.atStart(seg);
    if (len === undefined || len < 1) continue;
    const after = seg.slice(len, len + 1);
    if (after === "" || after === "-" || after === "_" || after === ".") add(seg.slice(0, len), "head branch");
  }
  scan(title, "title");
  for (const line of body.split("\n")) scan(line, "body");
  const lines: string[] = [];
  for (let k = 0; k < val.length; k++) lines.push(`${val[k]}\t${src[k]}`);
  if (more) lines.push("more\t-");
  return lines;
}

/**
 * `_pr_issue_lines <base sha> <head branch> <title> <body> <read>`: the `issue:` lines of the fetch — a candidate a
 * line, or one `issue: ask (…)` that says why there is none. Never fails.
 */
export async function issueLines(p: PrEnv, baseSha: string, branch: string, title: string, body: string, read: boolean): Promise<string> {
  const pattern = await issuePatternAt(p, baseSha);
  if (pattern === "") return "issue: ask (the base sets no task.issue_pattern; ask the person for the issue or where to find it)\n";
  if (!read) return "issue: ask (the forge gave no head branch, title and body to look in; ask the person for the issue or where to find it)\n";
  let found: string[];
  try {
    found = issueCandidates(pattern, branch, title, body);
  } catch (e) {
    if (e instanceof PatternUnreadable) return "issue: ask (the base's task.issue_pattern is not a pattern awk can read; ask the person)\n";
    return "issue: ask (awk failed on the head branch, title and body; ask the person for the issue or where to find it)\n";
  }
  if (found.length === 0) return "issue: ask (the base's task.issue_pattern matches nothing in the head branch, title or body; ask the person)\n";
  let out = "";
  for (const line of found) {
    // `IFS=<tab> read -r cand where`.
    const t = line.indexOf("\t");
    const cand = t < 0 ? line : line.slice(0, t);
    const where = t < 0 ? "" : line.slice(t + 1);
    if (cand === "more" && where === "-") {
      out += "issue: ask (more matches than shown; ask the person which issue the pull request implements)\n";
      continue;
    }
    out += `issue: ${cand} (${where})   (a candidate by the base's task.issue_pattern; confirm it with the person)\n`;
  }
  return out;
}

// --- the text the forge gives -------------------------------------------------------------

/** The head branch, the title and the body of the pull request (_PR_HEAD_BRANCH, _PR_TITLE, _PR_BODY). */
interface PrText {
  branch: string;
  title: string;
  body: string;
}

/** `_pr_gh_text <owner/repo>`: undefined when GitHub does not answer. */
async function ghText(p: PrEnv, pr: Pr, slug: string): Promise<PrText | undefined> {
  const t: PrText = { branch: "", title: "", body: "" };
  const first = await ghOut(p, pr, [`repos/${slug}/pulls/${pr.n}`, "--jq", '.head.ref, .title, (if .body == null then "" else .body end)']);
  if (first === undefined) return undefined;
  const out = first.replace(/\r/g, "").replace(/\n+$/, "");
  const nl = out.indexOf("\n");
  if (nl < 0) {
    t.branch = out;
    return t;
  }
  t.branch = out.slice(0, nl);
  const rest = out.slice(nl + 1);
  const nl2 = rest.indexOf("\n");
  if (nl2 < 0) {
    t.title = rest;
    return t;
  }
  t.title = rest.slice(0, nl2);
  t.body = rest.slice(nl2 + 1);
  return t;
}

/** `IFS=<tab> read -r a b c d _`: the words of a line, runs of tabs one separator; the last name takes the rest. */
function readTabs(line: string, names: number): string[] {
  const first = line.split("\n")[0] as string;
  const words: string[] = [];
  let rest = first.replace(/^\t+/, "");
  while (words.length < names - 1 && rest !== "") {
    const t = rest.indexOf("\t");
    if (t < 0) {
      words.push(rest);
      rest = "";
      break;
    }
    words.push(rest.slice(0, t));
    rest = rest.slice(t).replace(/^\t+/, "");
  }
  if (rest !== "") words.push(rest.replace(/\t+$/, ""));
  while (words.length < names) words.push("");
  return words;
}

// --- git, as fetch runs it ---------------------------------------------------------------

/** What a git call printed that a person sees: its stdout and its stderr, as bash leaves them on the terminal. */
function showGit(p: PrEnv, r: { stdout: Buffer; stderr: Buffer }, stdout = true): void {
  if (stdout && r.stdout.length > 0) p.out(text(r.stdout));
  if (r.stderr.length > 0) p.err(text(r.stderr));
}

/** One `git -C <repo> config --get <key> 2>/dev/null || true`, as `$(jig_git_batch_ssh)` runs it under GIT_TERMINAL_PROMPT=0. */
async function configGet(p: PrEnv, key: string): Promise<string> {
  try {
    const r = await p.base.exec("git", ["-C", project(p), "config", "--get", key], { env: { GIT_TERMINAL_PROMPT: "0" } });
    return r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
  } catch {
    return "";
  }
}

/**
 * `jig_git_batch_ssh <repo>`: GIT_SSH_COMMAND that fails a prompt instead of waiting for it. Its config reads run as
 * bash runs them (no read options, GIT_TERMINAL_PROMPT=0), so the fetch and followup's fetch log the same git calls.
 */
export async function batchSsh(p: PrEnv): Promise<string> {
  const env = p.base.env;
  let base = env["GIT_SSH_COMMAND"] ?? "";
  let prog = "";
  if (base === "") base = await configGet(p, "core.sshCommand");
  if (base === "") {
    const gitSsh = env["GIT_SSH"] ?? "";
    if (gitSsh !== "") {
      base = `'${gitSsh.split("'").join("'\\''")}'`;
      prog = gitSsh;
    } else base = "ssh";
  }
  let variant = env["GIT_SSH_VARIANT"] ?? "";
  if (variant === "") variant = await configGet(p, "ssh.variant");
  if (variant === "" || variant === "auto") {
    if (prog === "") prog = sshFirstWord(base);
    prog = prog.slice(prog.lastIndexOf("/") + 1);
    prog = prog.slice(prog.lastIndexOf("\\") + 1).toLowerCase();
    if (prog === "plink" || prog === "plink.exe") variant = "plink";
    else if (prog === "tortoiseplink" || prog === "tortoiseplink.exe") variant = "tortoiseplink";
    else variant = "ssh";
  }
  if (variant === "plink" || variant === "putty") return ` ${base} `.includes(" -batch ") ? base : `${base} -batch`;
  if (variant === "tortoiseplink" || variant === "simple") return base;
  return `${base} -o BatchMode=yes`;
}

/**
 * `GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="$(jig_git_batch_ssh "$JIG_PROJECT")" jig_net _pr_git "$JIG_PROJECT" fetch -q
 * <opts> <remote> <refspecs>`: the fetch of a network call, never waiting for a prompt. Its stdout is dropped, its
 * stderr shown (unless `quiet`); true when it succeeded.
 */
async function netFetch(p: PrEnv, remote: string, refspecs: readonly string[], quiet: boolean): Promise<boolean> {
  const opts = await fetchOpts(p);
  const ssh = await batchSsh(p);
  const r = await net(p.base, p.deadline, "git", ["-C", project(p), "-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", "fetch", "-q", ...opts, remote, ...refspecs], {
    env: { GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh },
  });
  if (!quiet && r.stderr !== "") p.err(r.stderr);
  return r.code === 0;
}

/**
 * `_pr_keep_pr_base <sha> <remote>`: GitHub's base commit of the pull request made available here — nothing to do when
 * the clone holds it, else fetched by its id into refs/jig/pr/<n>/pr-base, which pins it until cleanup.
 */
async function keepPrBase(p: PrEnv, pr: Pr, sha: string, remote: string): Promise<void> {
  const ref = `refs/jig/pr/${pr.n}/pr-base`;
  if ((await prGit(p, project(p), ["cat-file", "-e", `${sha}^{commit}`])).code === 0) return;
  await netFetch(p, remote, [`+${sha}:${ref}`], true);
  const got = (await prGitOut(p, project(p), ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) ?? "";
  if (got !== sha) {
    throw die(`pr fetch: GitHub's diff of pull request ${pr.n} starts below ${sha}, which this clone does not hold and ${remote} did not give; fetch it again in a moment`);
  }
}

// --- fetch ------------------------------------------------------------------------------

/** `_pr_fetch <url>`. */
export async function prFetch(p: PrEnv, args: readonly string[]): Promise<number> {
  if (args.length !== 1) throw new JigError("usage", `pr fetch: one pull request URL is required; ${PR_USAGE}`);
  const url = args[0] as string;
  const pr = newPr();
  if (!parseUrl(pr, url)) {
    throw new JigError("usage", `pr fetch: not a pull request URL (https://<host>/<owner>/<repo>/pull/<n>, https://<host>/<group>/<project>/-/merge_requests/<n>): ${url}`);
  }
  const slug = `${pr.owner}/${pr.repo}`;
  const remote = await remoteFor(p, pr.host, slug);
  if (remote === undefined) throw die(`pr fetch: no remote of this clone reaches ${slug} on ${pr.host}; run it in a local clone of that repository`);

  const dir = await stateDir(p, pr.n);
  const rec = `${dir}/record`;
  if (isFile(rec)) {
    const recorded = recordGet(rec, "url");
    if (recorded !== pr.url) throw die(`pr fetch: pull request ${pr.n} of this clone is already ${recorded}; jig pr cleanup ${pr.n} first`);
  }
  let wt = worktreePath(p, pr.n);
  const kind = await worktreeKind(p, wt);
  if (kind === "none") {
    if (exists(wt)) throw die(`pr fetch: ${wt} is in the way and is not a worktree of this clone; move it`);
  } else if (kind !== "detached") {
    throw die(`pr fetch: ${wt} is a worktree jig did not make (${kind}); move it`);
  }

  let base: string;
  let apiHead: string;
  let state: string;
  let headRef: string;
  let prBase = "";
  let gl: GlMr | undefined;
  let t: PrText = { branch: "", title: "", body: "" };
  let textOk = false;
  if (pr.forge === "gitlab") {
    if (!programOnPath("glab", p.base.env)) throw die(`pr fetch: the GitLab CLI (glab) is needed to read ${pr.url}`);
    await glProposeLogin(p, pr, slug);
    if (pr.glPid === "") throw die(`pr fetch: GitLab did not show ${slug} on ${pr.host} (glab auth status --hostname ${pr.host})`);
    gl = await glMrInfo(p, pr);
    if (gl === undefined) throw die(`pr fetch: GitLab did not answer for ${pr.url} (glab auth status --hostname ${pr.host})`);
    base = gl.target;
    apiHead = gl.sha;
    state = gl.state;
    headRef = `refs/merge-requests/${pr.n}/head`;
    // `_pr_gl_text`
    t = { branch: gl.src, title: gl.title, body: gl.desc };
    if (gl.src !== "") textOk = true;
  } else {
    if (!programOnPath("gh", p.base.env)) throw die(`pr fetch: the GitHub CLI (gh) is needed to read ${pr.url}`);
    await proposeLogin(p, pr, slug);
    const info = await pullInfo(p, pr, slug);
    if (info === undefined) throw die(`pr fetch: GitHub did not answer for ${pr.url} (gh auth status --hostname ${pr.host})`);
    [base = "", apiHead = "", state = "", prBase = ""] = readTabs(info, 5);
    if (prBase === "" || /[^0-9a-f]/.test(prBase)) throw die(`pr fetch: GitHub named no base commit for ${pr.url}`);
    headRef = `refs/pull/${pr.n}/head`;
    // Not worth a refusal: without the text the review asks the person for the issue.
    const got = await ghText(p, pr, slug);
    if (got !== undefined) {
      t = got;
      if (t.branch !== "") textOk = true;
    }
  }
  const refCheck = await p.base.exec("git", ["check-ref-format", "--branch", base]).then(
    (r) => r.code,
    () => 1,
  );
  if (refCheck !== 0) throw die(`pr fetch: ${pr.forgeName} named no usable base branch for ${pr.url}: ${base}`);
  if (apiHead === "" || /[^0-9a-f]/.test(apiHead)) throw die(`pr fetch: ${pr.forgeName} named no head commit for ${pr.url}`);

  // Only into refs of Jig's own: the person's branches, remote-tracking refs and FETCH_HEAD stay as they are.
  if (!(await netFetch(p, remote, [`+${headRef}:refs/jig/pr/${pr.n}/head`, `+refs/heads/${base}:refs/jig/pr/${pr.n}/base`], false))) {
    throw die(`pr fetch: could not fetch pull request ${pr.n} and ${base} from ${remote}`);
  }
  const head = (await prGitOut(p, project(p), ["rev-parse", "--verify", "--quiet", `refs/jig/pr/${pr.n}/head^{commit}`])) ?? "";
  const baseSha = (await prGitOut(p, project(p), ["rev-parse", "--verify", "--quiet", `refs/jig/pr/${pr.n}/base^{commit}`])) ?? "";
  if (head === "" || baseSha === "") throw die(`pr fetch: the fetch left no head or base for pull request ${pr.n}`);
  if (head !== apiHead) {
    throw die(`pr fetch: pull request ${pr.n} moved while it was fetched (${pr.forgeName} says ${apiHead}, the fetch got ${head}); run it again`);
  }
  let mb: string;
  let extra: string;
  let ownMb = "";
  if (gl !== undefined) {
    // GitLab's diff, which every position is read from, starts at its own base_sha: the review reads from there.
    if (gl.headSha !== head) {
      throw die(`pr fetch: GitLab's diff of merge request ${pr.n} is of ${gl.headSha === "" ? "no commit" : gl.headSha}, not of its head ${head}; run it again in a moment`);
    }
    mb = gl.base;
    if (mb === "" || /[^0-9a-f]/.test(mb)) throw die(`pr fetch: GitLab named no base commit for the diff of ${pr.url}`);
    if ((await prGit(p, project(p), ["merge-base", "--is-ancestor", mb, head])).code !== 0) {
      throw die(`pr fetch: GitLab's diff starts at ${mb}, which this clone does not hold below the head; a shallow clone needs git fetch --unshallow ${remote}`);
    }
    extra = `project_id: ${pr.glPid}\n`;
  } else {
    // GitHub's diff starts at the merge base of the pull request's own base commit, not of today's tip of the base.
    await keepPrBase(p, pr, prBase, remote);
    const got = await prGitOut(p, project(p), ["merge-base", prBase, head]);
    if (got === undefined) {
      throw die(`pr fetch: GitHub's base commit ${prBase} and the head of pull request ${pr.n} share no commit here; a shallow clone needs git fetch --unshallow ${remote}`);
    }
    mb = got;
    // What the author changed against today's base: narrower when the base holds part of the pull request already.
    ownMb = (await prGitOut(p, project(p), ["merge-base", baseSha, head])) ?? "";
    extra = `pr_base_sha: ${prBase}\n`;
  }

  if (kind === "detached") {
    const r = await prGit(p, wt, ["checkout", "-q", "--detach", head]);
    showGit(p, r);
    if (r.code !== 0) throw die(`pr fetch: could not move ${wt} to the new head ${head}; jig pr cleanup ${pr.n}, then fetch again`);
  } else {
    mkdirs(paths.dirname(wt));
    const r = await prGit(p, project(p), ["worktree", "add", "-q", "--detach", wt, head]);
    showGit(p, r, false);
    if (r.code !== 0) throw die(`pr fetch: could not make the worktree ${wt}`);
  }
  wt = physical(wt);

  const { accounts, active, tokenEnv, login, why } = pr;

  mkdirs(dir);
  const now = nowUtc(p.base.clock);
  writeAtomic(
    rec,
    `url: ${pr.url}\nforge: ${pr.forge}\nhost: ${pr.host}\nrepo: ${slug}\n${extra}number: ${pr.n}\nstate: ${state}\nremote: ${remote}\nbase: ${base}\nbase_sha: ${baseSha}\nmerge_base: ${mb}\nhead: ${head}\nworktree: ${wt}\naccounts: ${accounts}\nactive: ${active}\ntoken_env: ${tokenEnv}\nlogin: ${login}\nfetched_at: ${now}\n`,
  );
  let out = "";
  out += `pull request: ${pr.url} (${state === "" ? "unknown" : state})\n`;
  out += `remote: ${remote}\n`;
  out += `base: ${base} at ${baseSha}\n`;
  out += `head: ${head} (the reviewed head)\n`;
  out += `merge base: ${mb}\n`;
  out += `worktree: ${wt} (detached; read it, run nothing in it)\n`;
  out += `state: ${dir}\n`;
  out += login === "ask" ? `login: ask (${why})\n` : `login: ${login}\n`;
  out += `diff: git -C ${project(p)} diff ${mb} ${head}\n`;
  if (ownMb !== "" && ownMb !== mb) {
    out += `own change: git -C ${project(p)} diff ${ownMb} ${head}   (against today's ${base}, which holds part of the pull request; comments go on the diff above)\n`;
  }
  out += `rules: git -C ${project(p)} show ${baseSha}:<path>   (the base, never the head)\n`;
  out += `head branch: ${t.branch === "" ? "unknown" : t.branch}\n`;
  out += await issueLines(p, baseSha, t.branch, t.title, t.body, textOk);
  out += methodLines(p);
  p.out(out);
  return 0;
}
