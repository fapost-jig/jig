// What a write asks origin and the forge (scripts/lib/common.sh): origin through git as the clone's account and never
// waiting for a prompt (jig_git_origin, jig_git_origin_account, jig_fetch_branches), which forge this checkout uses
// (jig_forge_kind), the GitHub account of this clone (jig_gh_resolve, jig_gh), and the steps of a ship that leave the
// machine (jig_ship_require_commits, jig_ship_account, jig_ship_push, jig_ship_pr, jig_ship_merge, jig_pr_state).
//
// One `Forge` per command: like bash's process globals, the account is resolved once and what it found is kept. A ship
// step "dies" by throwing JigError; what it prints goes to `Lines`, so that a caller which turns a failure into an
// answer (owntree's _ot_capture) keeps it all.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, ownPid, programOnPath, text, waitSeconds } from "../exec.ts";
import { batchSsh } from "../git/ssh.ts";
import { cfg } from "../storage/config.ts";
import { readText } from "../storage/files.ts";
import { ghMemoFile, readLines, writeGhMemo } from "../storage/owntree.ts";
import { both, chomp, net, realNow } from "./net.ts";
import type { NetDeadline, NetResult } from "./net.ts";

/** Where a step prints, as its `printf` lines would go. */
export type Lines = (text: string) => void;

const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

/** `_jig_forge_by_name`. */
export function forgeByName(s: string): "github" | "gitlab" | "none" {
  if (s.includes("github.com")) return "github";
  if (s.includes("gitlab.com") || s.includes("gitlab.")) return "gitlab";
  return "none";
}

/** `jig_gh_dotcom_kind`. */
function dotcom(host: string): boolean {
  return host === "github.com" || host.endsWith(".ghe.com");
}

/** `_jig_ship_first_line`: the first line that is not blank. */
export function firstLine(s: string): string {
  for (const l of s.split("\n")) if (/[^\s]/.test(l)) return l;
  return "";
}

/**
 * The reason in what a forge CLI printed. glab frames its error: the word `ERROR` on a line of its own, then the text,
 * wrapped. Anything else is `firstLine`.
 */
export function errorLine(s: string): string {
  const lines = s.split("\n").map((l) => l.trim());
  const at = lines.indexOf("ERROR");
  if (at < 0) return firstLine(s);
  const said: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l !== "") said.push(l);
    else if (said.length > 0) break;
  }
  return said.length > 0 ? said.join(" ") : firstLine(s);
}

/** A value of GitLab's `detailed_merge_status` that holds a merge back: the blocker it is, and why, in words. */
export interface GlabHold {
  readonly code: "merge-blocked" | "not-approved";
  readonly why: string;
}

const blocked = (why: string): GlabHold => ({ code: "merge-blocked", why });
const unapproved = (why: string): GlabHold => ({ code: "not-approved", why });

// Listed one by one: a status this Jig does not know holds nothing back. Conflicts and drafts have codes of their own, and
// the passing states (checking, unchecked, preparing, approvals_syncing) are a mergeability not known yet.
const GL_HOLDS: ReadonlyMap<string, GlabHold> = new Map([
  ["need_rebase", blocked("the branch is behind its base and the project merges only a rebased one; rebase it")],
  ["discussions_not_resolved", blocked("it has unresolved discussions; resolve them on the merge request")],
  ["ci_must_pass", blocked("the project requires a successful pipeline")],
  ["ci_still_running", blocked("its pipeline is still running")],
  ["status_checks_must_pass", blocked("external status checks have not passed")],
  ["merge_request_blocked", blocked("another merge request blocks it")],
  ["merge_time", blocked("it may not be merged before its set time")],
  ["security_policy_violations", blocked("a security policy is not satisfied")],
  ["security_policy_pipeline_check", blocked("a security policy waits for the pipelines of the head commit")],
  ["jira_association_missing", blocked("its title or description names no Jira issue")],
  ["title_regex", blocked("its title does not match the project's pattern")],
  ["locked_paths", blocked("it changes files another user locked")],
  ["locked_lfs_files", blocked("it changes LFS files another user locked")],
  ["commits_status", blocked("its source branch is missing or has no commits")],
  ["not_approved", unapproved("it still needs an approval")],
  ["requested_changes", unapproved("a reviewer requested changes")],
]);

/** What GitLab's status says holds the merge back, or undefined. */
export function glabHold(status: string): GlabHold | undefined {
  return GL_HOLDS.get(status);
}

/**
 * CI of the commit <sha> as the `head_pipeline` of a merge request's JSON says it. A pipeline of another commit is not the
 * head's yet: pending.
 */
export function glabPipeline(view: string, sha: string): "green" | "red" | "pending" | "none" {
  const obj = /"head_pipeline":\s*\{([^}]*)/.exec(view.replace(/\n/g, " "))?.[1];
  if (obj === undefined) return "none";
  const status = /"status":\s*"([^"]*)"/.exec(obj)?.[1] ?? "unknown";
  if ((/"sha":\s*"([^"]*)"/.exec(obj)?.[1] ?? "-") !== sha) return "pending";
  if (status === "success") return "green";
  if (status === "failed" || status === "canceled" || status === "canceling") return "red";
  return status === "skipped" ? "none" : "pending";
}

/** How a forge that has not worked an answer out yet is asked again: seconds between looks, and how many looks more. */
export interface MergeWait {
  readonly step: number;
  readonly tries: number;
}

/** GitLab works mergeability out only once asked, in about a second. */
export const MERGE_WAIT: MergeWait = { step: 1, tries: 10 };

/** What a ship's pull request carries besides its title and body (`jig_ship_pr`'s <draft>, <match-base>, <reviewers>). */
export interface ShipPrOpts {
  readonly draft?: boolean;
  /** A ship's own pull request: one already open is given the ship's draft state and body. */
  readonly syncDraft?: boolean;
  /** Only a pull request from the head into the base counts as already open. */
  readonly match?: boolean;
  /** GitLab: a merge request opened now keeps its source branch after the merge, whatever the project's setting says. */
  readonly keepSource?: boolean;
  /** Logins, comma-separated, already resolved: requested on a pull request this call opens, never on one already open. */
  readonly reviewers?: string;
  /** Told when the pull request was already open: `reviewers` were not requested, and the caller asks them itself. */
  readonly onOpen?: () => void;
  /** Told when the pull request already open was given the body file's content (`syncDraft`); otherwise it keeps its own. */
  readonly onReplaced?: () => void;
}

/** A check asked once more after CI is green, right before the merge: why the merge must not happen now, or "". */
export type LastCheck = () => Promise<string>;

export interface MergeAnswer {
  readonly merged: boolean;
  /** The failure code beside a `not merged:` line; empty when merged. */
  readonly code: string;
}

export class Forge {
  /** Where a warning goes: stderr, or what a capture collects. */
  sink: Lines;
  private ghState: "" | "ready" | "refused" = "";
  private ghHost = "";
  private ghSlug = "";
  private ghOriginUrl = "";
  ghLogin = "";
  ghHow = "";
  private ghToken = "";
  ghWhy = "";
  private gitWarned = false;
  /** `_JIG_SHIP_SENDS`: what this ship sends, as a sentence; empty until the ship has said. */
  shipSends = "";
  /** `JIG_SHIP_LAST_CHECK`: asked once more after CI is green, right before the merge command; "" lets it merge. */
  private lastCheck: LastCheck | undefined;

  readonly ctx: JigCtx;
  readonly deadline: NetDeadline;
  mergeWait: MergeWait = MERGE_WAIT;

  constructor(ctx: JigCtx, deadline: NetDeadline, sink: Lines) {
    this.ctx = ctx;
    this.deadline = deadline;
    this.sink = sink;
  }

  warn(msg: string): void {
    this.sink(`jig: warning: ${msg}\n`);
  }

  private cfg(key: string, fallback: string): string {
    return cfg(this.ctx, this.ctx.keys, key, fallback);
  }

  private async git(args: readonly string[]): Promise<{ code: number; out: string }> {
    const r = await git(this.ctx, this.ctx.root, args);
    return { code: r.code, out: text(r.stdout) };
  }

  /** A program on PATH (`command -v`): looked up, never started, so a stub's log sees no call bash does not make. */
  private has(cmd: "gh" | "glab"): boolean {
    return programOnPath(cmd, this.ctx.env);
  }

  // --- origin ---------------------------------------------------------------------------------------------------

  /** `git remote get-url origin` succeeds. */
  async hasOrigin(): Promise<boolean> {
    return (await this.git(["remote", "get-url", "origin"])).code === 0;
  }

  /** `_jig_git_origin_url <verb>`: the push URL for a push, the fetch URL otherwise; "" when there is none. */
  async originUrl(verb = "fetch"): Promise<string> {
    const r = await this.git(verb === "push" ? ["remote", "get-url", "--push", "origin"] : ["remote", "get-url", "origin"]);
    return r.code === 0 ? chomp(r.out) : "";
  }

  /** `_jig_git_https_github <url>`. */
  private async httpsGithub(url: string): Promise<boolean> {
    if (!url.startsWith("https://")) return false;
    const want = this.cfg("forge", "auto");
    if (want === "auto") {
      if (forgeByName(url) !== "github") return false;
    } else if (want !== "github") return false;
    return this.has("gh");
  }

  /** `_jig_git_cred <url>`: the `-c` options that make git ask gh for the clone's account, or none. */
  private async gitCred(url: string): Promise<string[]> {
    if (!(await this.httpsGithub(url))) return [];
    if (!(await this.ghResolve())) return [];
    if (!["config", "detected", "only"].includes(this.ghHow)) return [];
    const scheme = url.slice(0, url.indexOf("://"));
    let authority = url.slice(url.indexOf("://") + 3);
    authority = authority.split("/", 1)[0] as string;
    const at = authority.lastIndexOf("@");
    if (at >= 0) authority = authority.slice(at + 1);
    authority = authority.toLowerCase();
    const host = authority.split(":", 1)[0] as string;
    if (host !== this.ghHost) return [];
    const login = this.ghLogin;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(login)) return [];
    if (authority === "" || /[^a-z0-9.:-]/.test(authority)) return [];
    const helper =
      '!f() { cat >/dev/null; test "$1" = get || return 0; t=$(unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN; gh auth token --hostname ' +
      host +
      " --user " +
      login +
      ' 2>/dev/null </dev/null) || return 0; test -n "$t" || return 0; echo username=' +
      login +
      '; echo "password=$t"; }; f';
    return ["-c", `credential.${scheme}://${authority}.helper=`, "-c", `credential.${scheme}://${authority}.helper=${helper}`];
  }

  /** `jig_net jig_git_origin <args>`: git against origin, as the clone's account, never waiting for a prompt. */
  async gitOrigin(args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<NetResult> {
    const cred = await this.gitCred(await this.originUrl(args[0] ?? ""));
    const ssh = await batchSsh(this.ctx, this.ctx.root);
    return net(this.ctx, this.deadline, "git", [...cred, "-c", "core.fsmonitor=false", "-C", this.ctx.root, ...args], {
      env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh },
    });
  }

  /** `jig_git_origin_account <who> <write|read> [<verb>]`. */
  async originAccount(who: string, mode: "write" | "read", verb = "fetch"): Promise<void> {
    const url = await this.originUrl(verb);
    if (!(await this.httpsGithub(url))) return;
    if (await this.ghResolve()) return;
    if (mode === "write") throw die(`${who}: ${this.ghWhy}\nNothing was pushed; the commit is on this machine, and running this again goes on from it.`);
    if (this.gitWarned) return;
    this.gitWarned = true;
    this.warn(`${who}: ${this.ghWhy}; reaching origin with git's own credentials`);
  }

  /** `jig_fetch_branches <who> <name>...`: origin/<name> refreshed one at a time; a failure is a warning. */
  async fetchBranches(who: string, names: readonly string[]): Promise<void> {
    if (!(await this.hasOrigin())) return;
    await this.originAccount(who, "read");
    for (const name of names) {
      if (name === "") continue;
      const r = await this.gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`]);
      if (r.code !== 0) this.warn(`${who}: could not fetch ${name} from origin; using the refs this checkout has`);
    }
  }

  // --- which forge ----------------------------------------------------------------------------------------------

  /** `_jig_ssh_alias_hostname <url>`: the host an SSH alias reaches (`ssh -G`), or "". */
  async sshAlias(url: string): Promise<string> {
    let host: string;
    if (url.startsWith("ssh://")) {
      host = url.slice(6);
      host = host.split("/", 1)[0] as string;
      const at = host.indexOf("@");
      if (at >= 0) host = host.slice(at + 1);
      host = host.split(":", 1)[0] as string;
    } else if (url.includes("://")) return "";
    else if (url.includes(":")) {
      host = url.slice(0, url.indexOf(":"));
      if (host.includes("/")) return "";
      const at = host.indexOf("@");
      if (at >= 0) host = host.slice(at + 1);
    } else return "";
    if (host === "") return "";
    try {
      const r = await this.ctx.exec("ssh", ["-G", host], { input: "" });
      for (const l of text(r.stdout).split("\n")) if (l.startsWith("hostname ")) return l.slice(9);
      return "";
    } catch {
      return "";
    }
  }

  /** The forge the project has, by its `forge` key and origin, whether or not it can be asked now; none for a project without one. */
  async configuredKind(): Promise<"github" | "gitlab" | "none"> {
    let want = this.cfg("forge", "auto");
    if (want === "none") return "none";
    if (!["auto", "github", "gitlab"].includes(want)) throw die(`invalid forge: ${want} (expected auto|github|gitlab|none)`);
    const origin = await this.originUrl();
    if (origin === "") return "none";
    if (want === "auto") {
      want = forgeByName(origin);
      if (want === "none") want = forgeByName(await this.sshAlias(origin));
    }
    return want as "github" | "gitlab" | "none";
  }

  /** `jig_forge_kind`: github, gitlab or none, which is also the answer for a forge nobody is signed in to; throws only on an unrecognised `forge` value. */
  async forgeKind(): Promise<"github" | "gitlab" | "none"> {
    const want = await this.configuredKind();
    if (want === "none") return "none";
    const r = await net(this.ctx, this.deadline, want === "github" ? "gh" : "glab", ["auth", "status"]);
    return r.code === 0 ? want : "none";
  }

  /** `_jig_pr_state_no_forge`: why jig_forge_kind answered none, worked out without asking the forge. */
  async noneWhy(): Promise<string> {
    let want = this.cfg("forge", "auto");
    if (want === "none") return "no forge configured (forge: none)";
    const origin = await this.originUrl();
    if (origin === "") return "no forge configured: this clone has no origin remote";
    if (want === "auto") {
      want = forgeByName(origin);
      if (want === "none") want = forgeByName(await this.sshAlias(origin));
    }
    let cli: "gh" | "glab";
    if (want === "github") cli = "gh";
    else if (want === "gitlab") cli = "glab";
    else return "no forge configured: origin is on no forge Jig knows; set forge to github or gitlab";
    if (!programOnPath(cli, this.ctx.env)) return `${cli} is not on PATH`;
    return `${cli} is not signed in: ${cli} auth status failed`;
  }

  /** `jig_net glab <args>`: glab from the project's root, bounded by the deadline when one stands. */
  glab(args: readonly string[]): Promise<NetResult> {
    return net(this.ctx, this.deadline, "glab", args, { cwd: this.ctx.root });
  }

  // --- the GitHub account ---------------------------------------------------------------------------------------

  /** `_jig_gh_origin`: host, `owner/repo` and the URL of origin; false when origin names no repository. */
  private async ghOrigin(): Promise<boolean> {
    const url = await this.originUrl();
    if (url === "") return false;
    let h: string;
    let path: string;
    if (url.includes("://")) {
      path = url.slice(url.indexOf("://") + 3);
      h = path.split("/", 1)[0] as string;
      path = path.includes("/") ? path.slice(path.indexOf("/") + 1) : path;
      const at = h.lastIndexOf("@");
      if (at >= 0) h = h.slice(at + 1);
      h = h.split(":", 1)[0] as string;
    } else if (url.includes(":")) {
      h = url.slice(0, url.indexOf(":"));
      if (h.includes("/")) return false;
      const at = h.lastIndexOf("@");
      if (at >= 0) h = h.slice(at + 1);
      path = url.slice(url.indexOf(":") + 1);
    } else return false;
    if (path.startsWith("/")) path = path.slice(1);
    if (path.endsWith("/")) path = path.slice(0, -1);
    if (path.endsWith(".git")) path = path.slice(0, -4);
    const parts = path.split("/");
    if (path.startsWith("/") || path.endsWith("/") || parts.length !== 2) return false;
    h = h.toLowerCase();
    if (forgeByName(h) !== "github") {
      const alias = await this.sshAlias(url);
      if (alias !== "") h = alias.toLowerCase();
    }
    if (h === "ssh.github.com") h = "github.com";
    if (h === "") return false;
    this.ghOriginUrl = url;
    this.ghHost = h;
    this.ghSlug = path;
    return true;
  }

  /** `jig_gh_token_env <host>`: the token variables set that gh would use for <host>. */
  private tokenEnv(host: string): string[] {
    const vars = dotcom(host) ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
    return vars.filter((v) => (this.ctx.env[v] ?? "") !== "");
  }

  /** The environment that makes <token> the one gh uses for the host (`_jig_gh_token_export`). */
  private tokenOverlay(token: string): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = {};
    for (const v of TOKEN_VARS) env[v] = undefined;
    env[dotcom(this.ghHost) ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"] = token;
    return env;
  }

  /** `jig_gh_stored_token <host> <login>`. */
  private async storedToken(host: string, login: string): Promise<string | undefined> {
    const env: Record<string, string | undefined> = {};
    for (const v of TOKEN_VARS) env[v] = undefined;
    try {
      const r = await this.ctx.exec("gh", ["auth", "token", "--hostname", host, "--user", login], { env, input: "", cwd: this.ctx.root });
      if (r.code !== 0) return undefined;
      const t = text(r.stdout).replace(/[\r\n]/g, "");
      return t === "" ? undefined : t;
    } catch {
      return undefined;
    }
  }

  /** `jig_gh_accounts <host>`: the logins gh holds there, and the active one. */
  private async accounts(host: string): Promise<{ accounts: string[]; active: string }> {
    const r = await net(this.ctx, this.deadline, "gh", ["auth", "status", "--hostname", host]);
    const names: string[] = [];
    let last = "";
    let active = "";
    for (const line of both(r).split("\n")) {
      if (line.includes("Logged in to ") && !line.includes("Failed")) {
        const f = line.trim().split(/\s+/);
        let login = "";
        for (let i = 0; i < f.length - 1; i++) {
          if (f[i] === "account" || f[i] === "as") {
            login = f[i + 1] as string;
            break;
          }
        }
        login = login.replace(/[()]/g, "");
        if (login !== "") {
          names.push(login);
          last = login;
        }
        continue;
      }
      if (line.includes("Active account: true") && last !== "") active = last;
    }
    if (active === "" && names.length === 1) active = last;
    return { accounts: names, active };
  }

  /** `_jig_gh_may_push <token>`. */
  private async mayPush(token: string): Promise<boolean> {
    const r = await net(
      this.ctx,
      this.deadline,
      "gh",
      ["api", "--hostname", this.ghHost, `repos/${this.ghSlug}`, "--jq", "[.permissions.push, .permissions.maintain, .permissions.admin] | map(tostring) | join(\" \")"],
      { env: this.tokenOverlay(token), cwd: this.ctx.root },
    );
    if (r.code !== 0) return false;
    return ` ${r.stdout.replace(/\r/g, "")} `.includes(" true ");
  }

  private memoWrite(login: string, how: string): void {
    writeGhMemo(ghMemoFile(this.ctx.root), `${this.ghOriginUrl}\t${login}\t${how}\n`, ownPid());
  }

  /** `jig_gh_resolve`: name the account of this clone, once per command; false with `ghWhy` on a refusal. */
  async ghResolve(): Promise<boolean> {
    if (this.ghState === "ready") return true;
    if (this.ghState === "refused") return false;
    this.ghState = "ready";
    this.ghLogin = "";
    this.ghHow = "gh";
    this.ghToken = "";
    this.ghWhy = "";
    if (!(await this.ghOrigin())) return true;
    if (this.tokenEnv(this.ghHost).length > 0) {
      this.ghHow = "env";
      return true;
    }
    const want = this.cfg("github.account", "");
    if (want !== "") {
      const t = await this.storedToken(this.ghHost, want);
      if (t !== undefined) {
        this.ghLogin = want;
        this.ghHow = "config";
        this.ghToken = t;
        return true;
      }
      const { accounts } = await this.accounts(this.ghHost);
      this.ghState = "refused";
      this.ghWhy = `github.account is ${want}, and gh gives no token for it on ${this.ghHost} (accounts gh holds: ${accounts.length > 0 ? accounts.join(" ") : "none"}; gh auth login --hostname ${this.ghHost}, or jig config set --local github.account <login>; gh auth token --user needs gh 2.40 or later)`;
      return false;
    }
    const memo = readLines(ghMemoFile(this.ctx.root));
    if (memo !== undefined && memo.length > 0) {
      const [mOrigin = "", mLogin = "", mHow = ""] = (memo[0] as string).split("\t");
      if (mOrigin === this.ghOriginUrl && mLogin !== "") {
        const t = await this.storedToken(this.ghHost, mLogin);
        if (t !== undefined) {
          this.ghLogin = mLogin;
          this.ghHow = mHow !== "" ? mHow : "detected";
          this.ghToken = t;
          return true;
        }
      }
    }
    const { accounts, active } = await this.accounts(this.ghHost);
    if (accounts.length === 0) return true;
    if (accounts.length === 1) {
      const only = accounts[0] as string;
      const t = await this.storedToken(this.ghHost, only);
      if (t === undefined) return true;
      this.ghLogin = only;
      this.ghHow = "only";
      this.ghToken = t;
      this.memoWrite(only, "only");
      return true;
    }
    const writers: string[] = [];
    let firstT = "";
    for (const a of accounts) {
      const t = await this.storedToken(this.ghHost, a);
      if (t === undefined) continue;
      if (!(await this.mayPush(t))) continue;
      writers.push(a);
      if (firstT === "") firstT = t;
      if (a === active) {
        this.ghLogin = a;
        this.ghToken = t;
      }
    }
    if (writers.length === 0) return true;
    if (writers.length === 1) {
      this.ghLogin = writers[0] as string;
      this.ghToken = firstT;
    } else if (this.ghLogin === "") {
      this.ghState = "refused";
      this.ghWhy = `several gh accounts may push to ${this.ghSlug} (${writers.join(" ")}) and the active one (${active !== "" ? active : "none"}) is not among them; name this clone's: jig config set --local github.account <login>`;
      return false;
    }
    this.ghHow = "detected";
    this.memoWrite(this.ghLogin, "detected");
    return true;
  }

  /** `jig_gh_require <who>`. */
  async ghRequire(who: string): Promise<void> {
    if (!(await this.ghResolve())) throw die(`${who}: ${this.ghWhy}`);
  }

  /** `jig_gh_prepare <who>`: a refusal is a warning, and gh is run as it is. */
  async ghPrepare(who: string): Promise<void> {
    if (!(await this.ghResolve())) this.warn(`${who}: ${this.ghWhy}; asking GitHub as gh's active account`);
  }

  /** `jig_gh <args>` (bounded: `jig_net jig_gh <args>`): gh as the account of this clone, from the project's root. */
  async gh(args: readonly string[], bounded: boolean): Promise<NetResult> {
    await this.ghResolve();
    const env = this.ghToken !== "" ? this.tokenOverlay(this.ghToken) : {};
    return net(this.ctx, bounded ? this.deadline : { at: undefined }, "gh", args, { env, cwd: this.ctx.root });
  }

  /** `jig_gh_asked_as`: one sentence naming the account a failed GitHub call went as; "" when there is nothing to name. */
  async ghAskedAs(): Promise<string> {
    await this.ghResolve();
    switch (this.ghHow) {
      case "config":
        return `It asked GitHub as ${this.ghLogin} (github.account).`;
      case "detected":
        return `It asked GitHub as ${this.ghLogin} (found: the gh account that may push here; jig config set --local github.account <login> names another).`;
      case "only":
        return `It asked GitHub as ${this.ghLogin} (the only account gh holds).`;
      case "env": {
        const v = this.tokenEnv(this.ghHost)[0] ?? "";
        const r = await net(this.ctx, this.deadline, "gh", ["api", "--hostname", this.ghHost, "user", "--jq", ".login"], { cwd: this.ctx.root });
        let login = (r.stdout.replace(/\r/g, "").split("\n")[0] ?? "").trim();
        if (login === "" || login.startsWith("-") || /[^A-Za-z0-9-]/.test(login)) login = "the account of that token";
        return `It asked GitHub as ${login}: ${v} is set in the environment Jig runs in, and a token there comes before github.account and the accounts gh holds. Remove ${v} from that environment (a shell, a direnv .envrc, a service started from one) to ask as this clone's account.`;
      }
      default: {
        if (this.ghHost === "") return "";
        const { active } = await this.accounts(this.ghHost);
        return active !== "" ? `It asked GitHub as ${active}, gh's active account: nothing names this clone's (jig config set --local github.account <login>).` : "";
      }
    }
  }

  // --- the steps of a ship ----------------------------------------------------------------------------------------

  /** `_jig_ship_last_check`: why the merge must not happen now (the last check's answer), or "". */
  private async askLastCheck(): Promise<string> {
    if (this.lastCheck === undefined) return "";
    try {
      return chomp(await this.lastCheck());
    } catch {
      return "the last check before the merge failed";
    }
  }

  /** `_jig_ship_outward`. */
  private outward(who: string): void {
    if (this.shipSends === "") throw die(`${who}: internal: a step that leaves this machine was reached before the ship checked what it has to send`);
  }

  /** `jig_ship_require_commits <who> <head> <base>`. */
  async shipRequireCommits(who: string, head: string, base: string, baseRef: (name: string) => Promise<string>): Promise<void> {
    if ((await this.git(["rev-parse", "--verify", "--quiet", `${head}^{commit}`])).code !== 0) throw die(`${who}: ${head} names no commit in this checkout`);
    const bref = await baseRef(base);
    if (bref === "") throw die(`${who}: no branch ${base} here or on origin, so what ${head} would add cannot be told; fetch it and run again`);
    const r = await this.git(["rev-list", "--count", `${bref}..${head}`]);
    const count = r.code === 0 ? chomp(r.out) : "";
    if (count === "") throw die(`${who}: cannot tell what ${head} adds to ${bref}`);
    if (Number(count) === 0) {
      throw die(
        `${who}: nothing to ship: ${head} has no commit ${bref} does not have.\nThe index was empty and no earlier run committed, so the branch carries no work.\nNothing has been pushed and no pull request opened: stage the change and run again.`,
      );
    }
    this.shipSends = `${count} commit(s) on ${head}`;
  }

  /** `jig_ship_account <who> <level>`: name the GitHub account before the push, or refuse with nothing sent. */
  async shipAccount(who: string, level: string): Promise<void> {
    if (level !== "pr" && level !== "merge") return;
    let kind: string;
    try {
      kind = await this.forgeKind();
    } catch {
      kind = "";
    }
    if (kind !== "github") return;
    if (!(await this.ghResolve())) throw die(`${who}: ${this.ghWhy}\nNothing was sent; the commit is on this machine, and running this again goes on from it.`);
  }

  /**
   * `jig_ship_push <who> <branch>`. With `sha`, that commit is what goes to the branch, whatever the local one has gained
   * since it was judged; git sets no upstream for a push by commit id, so it is set here.
   */
  async shipPush(who: string, branch: string, p: Lines, sha?: string): Promise<void> {
    this.outward(who);
    if (sha === "") throw die(`${who}: no commit to push for ${branch}`);
    await this.originAccount(who, "write", "push");
    const r = await this.gitOrigin(sha === undefined ? ["push", "-u", "origin", branch] : ["push", "origin", `${sha}:refs/heads/${branch}`]);
    if (r.code !== 0) throw die(`${who}: git push failed:\n${chomp(both(r))}`);
    if (sha !== undefined) await this.git(["branch", "-q", `--set-upstream-to=origin/${branch}`, branch]);
    p(`pushed ${branch}\n`);
  }

  /**
   * `jig_ship_pr <who> <head> <base> <message-file> <title> <body-file>`: open the pull request, or report the one
   * already open from <head>; the URL, or "" with no forge. With `o.syncDraft`, a pull request already open is given the
   * ship's draft state: a draft ship makes it a draft again, and a ship that is not a draft makes a draft one ready for
   * review; either way its description becomes the body file's content (a blank body leaves the description as it is). A
   * forge that refuses dies, the commit being pushed. Otherwise an open pull request is only reported.
   */
  async shipPr(who: string, head: string, base: string, title: string, bodyFile: string, p: Lines, o: ShipPrOpts = {}): Promise<string> {
    this.outward(who);
    const extra = [...(o.draft === true ? ["--draft"] : []), ...(o.reviewers !== undefined && o.reviewers !== "" ? ["--reviewer", o.reviewers] : [])];
    const reviewers = o.reviewers ?? "";
    const requested = (): void => {
      if (reviewers !== "") p(`${who}: review requested from ${reviewers.split(",").join(", ")}\n`);
    };
    const kind = await this.forgeKind();
    if (kind === "none") {
      p("no forge available; the pull request is the human's\n");
      return "";
    }
    if (kind === "github") {
      await this.ghRequire(who);
      const only = o.match === true ? ["--base", base] : [];
      const listed = await this.gh(["pr", "list", "--head", head, ...only, "--state", "open", "--json", "url", "--jq", ".[0].url"], true);
      let url = chomp(listed.stdout);
      if (url === "null") url = "";
      if (url !== "") {
        p(`pr ${url} (already open)\n`);
        o.onOpen?.();
        const replace = (readText(bodyFile) ?? "").trim() !== "";
        const refused = async (what: string, r: NetResult): Promise<Error> =>
          die(`${who}: ${what} failed on ${url}:\n${chomp(both(r))}\nThe commit is pushed; running the ship again goes on from it.\n${await this.ghAskedAs()}`);
        if (o.syncDraft === true && o.draft === true) {
          const ready = await this.gh(["pr", "ready", url, "--undo"], true);
          if (ready.code !== 0) throw await refused("gh pr ready --undo", ready);
          if (replace) {
            const edit = await this.gh(["pr", "edit", url, "--body-file", bodyFile], true);
            if (edit.code !== 0) throw await refused("gh pr edit", edit);
          }
          if (replace) o.onReplaced?.();
          p(`${who}: ${url} is now a draft${replace ? ", its body replaced" : ""}\n`);
        } else if (o.syncDraft === true) {
          // The same read the merge step makes, so the run's memory can answer it. A read that fails touches nothing.
          const view = await this.gh(["pr", "view", url, "--json", "isDraft,headRefOid", "--jq", '"\\(.isDraft) \\(.headRefOid)"'], true);
          if (view.code === 0 && words(view.stdout)[0] === "true") {
            // The body first: the pull request is never ready with the old one, and a draft is never merged.
            if (replace) {
              const edit = await this.gh(["pr", "edit", url, "--body-file", bodyFile], true);
              if (edit.code !== 0) throw await refused("gh pr edit", edit);
            }
            const ready = await this.gh(["pr", "ready", url], true);
            if (ready.code !== 0) throw await refused("gh pr ready", ready);
            if (replace) o.onReplaced?.();
            p(`${who}: ${url} is ready for review now${replace ? ", its body replaced" : ""}\n`);
          }
        }
        return url;
      }
      const r = await this.gh(["pr", "create", "--base", base, "--head", head, "--title", title, "--body-file", bodyFile, ...extra], true);
      const out = chomp(both(r));
      if (r.code !== 0) throw die(`${who}: gh pr create failed:\n${out}\n${await this.ghAskedAs()}`);
      const lines = out.split("\n");
      url = lines[lines.length - 1] as string;
      p(`pr ${url}\n`);
      requested();
      return url;
    }
    const onlyGl = o.match === true ? ["--target-branch", base] : [];
    const list = await net(this.ctx, this.deadline, "glab", ["mr", "list", "--source-branch", head, ...onlyGl, "--output", "json"], { cwd: this.ctx.root });
    const first = glabFirst(list.stdout);
    let url = first.url;
    const desc = chomp(readText(bodyFile) ?? "");
    if (url !== "") {
      p(`pr ${url} (already open)\n`);
      o.onOpen?.();
      if (o.syncDraft === true && (o.draft === true || first.draft)) {
        const replace = (readText(bodyFile) ?? "").trim() !== "";
        const upd = await this.glab(["mr", "update", glabIid(url), o.draft === true ? "--draft" : "--ready", ...(replace ? ["--description", desc] : [])]);
        if (upd.code !== 0) throw die(`${who}: glab mr update failed on ${url}:\n${chomp(both(upd))}\nThe commit is pushed; running the ship again goes on from it.`);
        if (replace) o.onReplaced?.();
        p(`${who}: ${url} is ${o.draft === true ? "now a draft" : "ready for review now"}${replace ? ", its description replaced" : ""}\n`);
      }
      return url;
    }
    const r = await net(this.ctx, this.deadline, "glab", ["mr", "create", "--target-branch", base, "--source-branch", head, "--title", title, "--description", desc, ...extra, ...(o.keepSource === true ? ["--remove-source-branch=false"] : [])], {
      cwd: this.ctx.root,
    });
    const out = chomp(both(r));
    if (r.code !== 0) throw die(`${who}: glab mr create failed:\n${out}`);
    const urls = out.match(/https:\/\/[^\s]+/g) ?? [];
    url = urls.length > 0 ? (urls[urls.length - 1] as string) : "";
    p(`pr ${url !== "" ? url : out}\n`);
    requested();
    return url;
  }

  /** `JIG_SHIP_CI_TIMEOUT`: minutes that stand in for agent.ci_timeout (a person's landing looks at CI once: "0"). */
  ciTimeoutOverride: string | undefined;

  /** `jig_ci_timeout`, or JIG_SHIP_CI_TIMEOUT when a caller set it: minutes, or the raw value when invalid. */
  private ciTimeout(): { ok: boolean; value: string } {
    if (this.ciTimeoutOverride !== undefined) return { ok: true, value: this.ciTimeoutOverride };
    const v = this.cfg("agent.ci_timeout", "30");
    if (!/^[0-9]{1,4}$/.test(v)) return { ok: false, value: v };
    return { ok: true, value: String(Number(v)) };
  }

  /**
   * `jig_ship_merge <who> <url> <sha> <any|merge-commit>`: merge the pull request only as <sha>, once its checks passed
   * within agent.ci_timeout minutes. Prints `merged <url>` or `not merged: <reason>`. On GitLab the merge request's own
   * settings win over the merge command's flags, so one that would squash a merge that keeps its ancestry, or with
   * <keepSource> remove the branch, is set right first.
   */
  async shipMerge(who: string, url: string, sha: string, policy: "any" | "merge-commit", p: Lines, lastCheck?: LastCheck, keepSource = false): Promise<MergeAnswer> {
    this.lastCheck = lastCheck;
    this.outward(who);
    const t = this.ciTimeout();
    if (!t.ok) throw die(`${who}: invalid agent.ci_timeout: ${t.value} (expected whole minutes)`);
    const timeout = Number(t.value);
    const kind = await this.forgeKind();
    if (kind === "none") {
      p("not merged: no forge available; the merge is the human's\n");
      return { merged: false, code: "forge-unavailable" };
    }
    if (url === "") {
      p("not merged: no pull request to merge\n");
      return { merged: false, code: "no-pull-request" };
    }
    if (kind === "github") {
      await this.ghRequire("merge");
      return this.mergeGithub(url, sha, policy, timeout, p);
    }
    return this.mergeGitlab(url, sha, policy, timeout, p, keepSource);
  }

  private async mergeGithub(url: string, sha: string, policy: string, timeout: number, p: Lines): Promise<MergeAnswer> {
    const view = await this.gh(["pr", "view", url, "--json", "isDraft,headRefOid", "--jq", '"\\(.isDraft) \\(.headRefOid)"'], false);
    if (view.code !== 0) {
      p("not merged: could not read the pull request\n");
      return { merged: false, code: "forge-unavailable" };
    }
    const [draft = "", head = ""] = words(view.stdout);
    if (draft !== "false") {
      p("not merged: the pull request is a draft\n");
      return { merged: false, code: "draft" };
    }
    if (head !== sha) {
      p(`not merged: the pull request is at ${head !== "" ? head : "an unknown commit"}, not at the shipped ${sha}\n`);
      return { merged: false, code: "forge-refused" };
    }
    const a = await this.gh(["repo", "view", "--json", "mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed", "--jq", '"\\(.mergeCommitAllowed) \\(.squashMergeAllowed) \\(.rebaseMergeAllowed)"'], false);
    const allowed = a.code === 0 ? chomp(a.stdout) : "";
    const [m = "", s = "", r = ""] = words(allowed);
    let method = "";
    if (m === "true") method = "merge";
    else if (policy === "any" && s === "true") method = "squash";
    else if (policy === "any" && r === "true") method = "rebase";
    if (method === "") {
      if (policy === "merge-commit" && allowed !== "") p("not merged: the repository does not allow merge commits, and this merge keeps its ancestry only with one\n");
      else p("not merged: could not tell which merge method the repository allows\n");
      return { merged: false, code: "forge-refused" };
    }
    const state = await ciWait(timeout, () => this.checksGithub(url));
    if (state !== "green") {
      p(`not merged: ${ciReason(state, timeout)}\n`);
      return { merged: false, code: ciCode(state) };
    }
    const stale = await this.askLastCheck();
    if (stale !== "") {
      p(`not merged: ${stale}\n`);
      return { merged: false, code: "notes-stale" };
    }
    const out = await this.gh(["pr", "merge", url, "--match-head-commit", sha, `--${method}`], false);
    if (out.code !== 0) {
      p(`not merged: the forge refused: ${firstLine(both(out))}\n`);
      return { merged: false, code: "forge-refused" };
    }
    p(`merged ${url}\n`);
    return { merged: true, code: "" };
  }

  private async mergeGitlab(url: string, sha: string, policy: string, timeout: number, p: Lines, keepSource: boolean): Promise<MergeAnswer> {
    const iid = glabIid(url);
    if (iid === "") {
      p(`not merged: could not read the merge request from ${url}\n`);
      return { merged: false, code: "forge-unavailable" };
    }
    const glab = async (args: readonly string[]): Promise<NetResult> => net(this.ctx, { at: undefined }, "glab", args, { cwd: this.ctx.root });
    const v = await glab(["mr", "view", iid, "--output", "json"]);
    if (v.code !== 0) {
      p("not merged: could not read the merge request\n");
      return { merged: false, code: "forge-unavailable" };
    }
    const compact = v.stdout.replace(/[ \n]/g, "");
    if (compact.includes('"draft":true') || compact.includes('"work_in_progress":true')) {
      p("not merged: the merge request is a draft\n");
      return { merged: false, code: "draft" };
    }
    const pr = await glab(["api", "projects/:id"]);
    const project = pr.code === 0 ? pr.stdout.replace(/\n/g, " ") : "";
    const mm = /"merge_method":\s*"([^"]*)"/.exec(project)?.[1] ?? "";
    const so = /"squash_option":\s*"([^"]*)"/.exec(project)?.[1] ?? "";
    let squash = false;
    if (policy === "merge-commit" && mm === "merge" && (so === "never" || so === "default_off")) {
      // a merge commit, no squash
    } else if (policy === "merge-commit" && mm !== "" && so !== "") {
      p("not merged: the project does not merge with a merge commit, and this merge keeps its ancestry only with one\n");
      return { merged: false, code: "forge-refused" };
    } else if (policy === "any" && mm !== "" && (so === "always" || so === "default_on")) squash = true;
    else if (policy === "any" && mm !== "" && so !== "") {
      // as the project merges
    } else {
      p("not merged: could not tell which merge method the project allows\n");
      return { merged: false, code: "forge-refused" };
    }
    const state = await ciWait(timeout, () => this.checksGitlab(iid, sha));
    if (state !== "green") {
      p(`not merged: ${ciReason(state, timeout)}\n`);
      return { merged: false, code: ciCode(state) };
    }
    const stale = await this.askLastCheck();
    if (stale !== "") {
      p(`not merged: ${stale}\n`);
      return { merged: false, code: "notes-stale" };
    }
    // Not the answer the run remembers from the look at CI: a person may have ticked a box or the forge stopped answering.
    await waitSeconds(0);
    const last = await glab(["mr", "view", iid, "--output", "json"]);
    if (last.code !== 0) {
      p("not merged: could not read the merge request\n");
      return { merged: false, code: "forge-unavailable" };
    }
    const now = last.stdout.replace(/[ \n]/g, "");
    const set = [
      ...(keepSource && now.includes('"force_remove_source_branch":true') ? ["remove_source_branch=false"] : []),
      ...(policy === "merge-commit" && now.includes('"squash":true') ? ["squash=false"] : []),
    ];
    if (set.length > 0) {
      const put = await glab(["api", "-X", "PUT", `projects/:id/merge_requests/${iid}`, ...set.flatMap((s) => ["-F", s])]);
      if (put.code !== 0) {
        p(`not merged: could not set ${set.join(" and ")} on the merge request: ${errorLine(both(put))}\n`);
        return { merged: false, code: "forge-refused" };
      }
    }
    const out = await glab(["mr", "merge", iid, "--sha", sha, "--yes", "--auto-merge=false", ...(squash ? ["--squash"] : [])]);
    if (out.code !== 0) {
      // glab says only the status (405); the merge request says why.
      const after = await glab(["mr", "view", iid, "--output", "json"]);
      const held = glabHold(/"detailed_merge_status":"([^"]*)"/.exec(after.stdout.replace(/[ \n]/g, ""))?.[1] ?? "");
      p(`not merged: the forge refused: ${held !== undefined ? held.why : errorLine(both(out))}\n`);
      return { merged: false, code: "forge-refused" };
    }
    p(`merged ${url}\n`);
    return { merged: true, code: "" };
  }

  /** `_jig_ship_checks_github <url>`: how many checks passed, failed and wait, as `[passed, failed, pending]`. */
  private async checksGithub(url: string): Promise<number[]> {
    const c = await this.gh(["pr", "checks", url, "--json", "bucket", "--jq", ".[].bucket"], false);
    let passed = 0;
    let failed = 0;
    let pending = 0;
    for (const l of c.stdout.split("\n")) {
      const b = l.trim().split(/\s+/)[0] ?? "";
      if (b === "pass") passed++;
      else if (b === "fail" || b === "cancel") failed++;
      else if (b === "pending") pending++;
    }
    return [passed, failed, pending];
  }

  /** `_jig_ship_checks_gitlab <iid> <sha>`: the head pipeline at <sha>, as `[passed, failed, pending]`. */
  private async checksGitlab(iid: string, sha: string): Promise<number[]> {
    const j = await net(this.ctx, { at: undefined }, "glab", ["mr", "view", iid, "--output", "json"], { cwd: this.ctx.root });
    const state = glabPipeline(j.code === 0 ? j.stdout : "", sha);
    if (state === "green") return [1, 0, 0];
    if (state === "red") return [0, 1, 0];
    return state === "pending" ? [0, 0, 1] : [0, 0, 0];
  }

  /**
   * `_jig_ship_ci_wait 0 _jig_ship_checks_<forge> ...`: the checks of the pull request at <url> looked at once, no wait —
   * green, red, none or timeout (still running). On GitLab <ref> is the merge request's iid, read at <sha>.
   */
  ciOnce(kind: "github" | "gitlab", ref: string, sha: string): Promise<string> {
    if (kind === "github") return ciWait(0, () => this.checksGithub(ref));
    return ciWait(0, () => this.checksGitlab(ref, sha));
  }

  /**
   * `jig_pr_mergeable <url>`: clean, conflict, draft or unknown, as the forge computes it. An unknown is asked again
   * every 15 seconds for up to a minute, no longer than agent.ci_timeout allows, and once at a timeout of 0. GitLab is
   * first asked again by `mergeWait`, whatever the timeout: it works the answer out only once asked.
   */
  async prMergeable(url: string): Promise<string> {
    if (url === "") return "unknown";
    const kind = await this.forgeKind();
    const t = this.ciTimeout();
    const timeout = t.ok ? Number(t.value) : 0;
    let limit = 60;
    if (timeout * 60 < limit) limit = timeout * 60;
    const start = realNow();
    let short = kind === "gitlab" ? this.mergeWait.tries : 0;
    for (;;) {
      const state = await this.mergeableOnce(kind, url);
      if (state !== "unknown") return state;
      if (short > 0) {
        short--;
        await waitSeconds(this.mergeWait.step);
        continue;
      }
      if (realNow() - start + CI_POLL > limit) return state;
      await waitSeconds(CI_POLL);
    }
  }

  /** `_jig_pr_mergeable_once <kind> <url>`. */
  private async mergeableOnce(kind: string, url: string): Promise<string> {
    if (kind === "github") {
      const r = await this.gh(["pr", "view", url, "--json", "isDraft,mergeable", "--jq", '"\\(.isDraft) \\(.mergeable)"'], false);
      if (r.code !== 0) return "unknown";
      const [draft = "", state = ""] = words(r.stdout);
      if (draft === "true") return "draft";
      if (state === "MERGEABLE") return "clean";
      if (state === "CONFLICTING") return "conflict";
      return "unknown";
    }
    if (kind === "gitlab") {
      const iid = glabIid(url);
      if (iid === "") return "unknown";
      const r = await this.glab(["mr", "view", iid, "--output", "json"]);
      // `| tr -d ' \n'`: tr's status, so a failed call reads as an empty answer.
      const out = r.stdout.replace(/[ \n]/g, "");
      if (out.includes('"draft":true') || out.includes('"work_in_progress":true')) return "draft";
      const state = /.*"detailed_merge_status":"([^"]*)".*/.exec(out)?.[1] ?? "";
      if (out.includes('"has_conflicts":true')) return "conflict";
      // `conflict` with no conflict behind it: GitLab's first second after a push.
      if (["conflict", "checking", "unchecked", "preparing", "approvals_syncing"].includes(state)) return "unknown";
      if (out.includes('"has_conflicts":false')) return "clean";
      return "unknown";
    }
    return "unknown";
  }

  /**
   * `jig_pr_comment <url> <body-file>`: comment on the pull request; undefined when it was, else the forge's first line.
   */
  async prComment(url: string, bodyFile: string): Promise<string | undefined> {
    const kind = await this.forgeKind();
    if (kind === "github") {
      const r = await this.gh(["pr", "comment", url, "--body-file", bodyFile], false);
      return r.code === 0 ? undefined : errorLine(both(r));
    }
    if (kind === "gitlab") {
      const iid = glabIid(url);
      if (iid === "") return `not a merge request: ${url}`;
      const r = await this.glab(["mr", "note", iid, "--message", chomp(readText(bodyFile) ?? "")]);
      return r.code === 0 ? undefined : errorLine(both(r));
    }
    return "no forge available";
  }

  /**
   * `jig_fetch_fresh <name>...`: fetch each branch from origin, stopping at the first that cannot be; the name that
   * failed (origin's first name when there is no origin), or "" when all were fetched.
   */
  async fetchFresh(names: readonly string[]): Promise<string> {
    if (!(await this.hasOrigin())) return names[0] !== undefined && names[0] !== "" ? names[0] : "origin";
    for (const name of names) {
      if (name === "") continue;
      const r = await this.gitOrigin(["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`]);
      if (r.code !== 0) return name;
    }
    return "";
  }

  /**
   * `jig_pr_state_v <url>`: the state as `jig_pr_state` reads it, and why the forge could not be asked when it is
   * `unknown` — the first line of gh's or glab's error, the account gh could not be given, the forge this clone has none
   * of, or what the forge answered that is not a state. The warning `jig_gh_prepare` gives goes to the sink.
   */
  async prStateWhy(url: string): Promise<{ state: string; why: string }> {
    if (url === "") return { state: "unknown", why: "" };
    const kind = await this.forgeKind();
    if (kind === "github") {
      await this.ghPrepare("pull request state");
      const a = await this.prStateAsk("gh", url);
      let why = a.why;
      if (a.state === "unknown" && this.ghState === "refused" && this.ghWhy !== "") why = `${why !== "" ? `${why}; ` : ""}gh account: ${this.ghWhy}`;
      return { state: a.state, why };
    }
    if (kind === "gitlab") return this.prStateAsk("glab", url);
    return { state: "unknown", why: await this.noneWhy() };
  }

  /** `_jig_pr_state_ask <forge> <url>`. */
  private async prStateAsk(cli: "gh" | "glab", url: string): Promise<{ state: string; why: string }> {
    let r: NetResult;
    let raw: string;
    if (cli === "gh") {
      r = await this.gh(["pr", "view", url, "--json", "state", "--jq", ".state"], true);
      raw = chomp(r.stdout).toLowerCase();
    } else {
      const iid = glabIid(url);
      if (iid === "") return { state: "unknown", why: `no merge request number in ${url}` };
      r = await this.glab(["mr", "view", iid, "--output", "json"]);
      raw = /"state":"([^"]*)"/.exec(r.stdout.replace(/[ \n]/g, ""))?.[1] ?? "";
      if (raw === "opened") raw = "open";
    }
    if (r.code !== 0) {
      let why = errorLine(chomp(r.stderr));
      if (why === "") why = `${cli} exited ${r.code} with no message`;
      if (!why.startsWith(cli)) why = `${cli}: ${why}`;
      return { state: "unknown", why };
    }
    if (raw === "merged" || raw === "open" || raw === "closed") return { state: raw, why: "" };
    return { state: "unknown", why: `${cli} answered '${raw !== "" ? raw : "nothing"}', which is no pull request state` };
  }

  /**
   * `_task_branch_pr_rows <branch> <open|merged>`: one `[target, url, merged_at]` per pull request of the forge from
   * <branch>, newest first; undefined when there is no forge or it could not be asked.
   */
  async branchPrRows(branch: string, state: "open" | "merged"): Promise<string[] | undefined> {
    let kind: string;
    try {
      kind = await this.forgeKind();
    } catch {
      return undefined;
    }
    let out: string;
    if (kind === "github") {
      if (!(await this.ghResolve())) return undefined;
      const r = await this.gh(["pr", "list", "--head", branch, "--state", state, "--json", "url,baseRefName,mergedAt", "--jq", '.[] | [.baseRefName, .url, .mergedAt] | join("\\t")'], true);
      if (r.code !== 0) return undefined;
      out = chomp(r.stdout);
    } else if (kind === "gitlab") {
      const r = await this.glab(["mr", "list", "--source-branch", branch, ...(state === "merged" ? ["--merged"] : []), "--output", "json"]);
      if (r.code !== 0) return undefined;
      out = glabFields(chomp(r.stdout), ["target_branch", "web_url@/merge_requests/", "merged_at"]).join("\n");
    } else return undefined;
    return out
      .split("\n")
      .map((l) => l.replace(/\r$/, ""))
      .filter((l) => l !== "");
  }

  /** Whether auto-merge is on for the pull request at <url>; undefined when the forge does not say. */
  async autoMergeOn(url: string): Promise<boolean | undefined> {
    if ((await this.forgeKind()) === "github") {
      const r = await this.gh(["pr", "view", url, "--json", "autoMergeRequest", "--jq", 'if .autoMergeRequest then "on" else "off" end'], true);
      const said = chomp(r.stdout);
      return r.code === 0 && (said === "on" || said === "off") ? said === "on" : undefined;
    }
    const iid = glabIid(url);
    if (iid === "") return undefined;
    const r = await this.glab(["mr", "view", iid, "--output", "json"]);
    if (r.code !== 0 || glabFields(r.stdout, ["state"]).join("") !== "opened") return undefined;
    return /"(merge_when_pipeline_succeeds|auto_merge_enabled)":true/.test(r.stdout.replace(/[ \n]/g, ""));
  }

  /** `_task_pr_created_v <url>`: when the pull request was opened, as the forge says it; "" when it cannot. */
  async prCreated(url: string): Promise<string> {
    let kind: string;
    try {
      kind = await this.forgeKind();
    } catch {
      kind = "";
    }
    let out = "";
    if (kind === "github") {
      if (await this.ghResolve()) {
        const r = await this.gh(["pr", "view", url, "--json", "createdAt", "--jq", ".createdAt"], true);
        out = r.code === 0 ? chomp(r.stdout) : "";
      }
    } else if (kind === "gitlab") {
      const iid = glabIid(url);
      if (iid !== "") {
        const r = await this.glab(["mr", "view", iid, "--output", "json"]);
        out = glabFields(r.stdout, ["created_at"]).join("\n");
      }
    }
    return out.replace(/\r$/, "");
  }

  /** `jig_pr_state <url> 2>/dev/null`: merged, open, closed or unknown, asked of the forge now. */
  async prState(url: string): Promise<string> {
    if (url === "") return "unknown";
    let kind: string;
    const sink = this.sink;
    this.sink = () => {};
    try {
      kind = await this.forgeKind();
      if (kind === "github") {
        await this.ghPrepare("pull request state");
        const r = await this.gh(["pr", "view", url, "--json", "state", "--jq", ".state"], true);
        if (r.code !== 0) return "unknown";
        const raw = r.stdout.toLowerCase().replace(/\n+$/, "");
        return raw === "merged" || raw === "open" || raw === "closed" ? raw : "unknown";
      }
      if (kind === "gitlab") {
        const iid = glabIid(url);
        if (iid === "") return "unknown";
        const r = await net(this.ctx, this.deadline, "glab", ["mr", "view", iid, "--output", "json"], { cwd: this.ctx.root });
        if (r.code !== 0) return "unknown";
        let raw = /"state":"([^"]*)"/.exec(r.stdout.replace(/[ \n]/g, ""))?.[1] ?? "";
        if (raw === "opened") raw = "open";
        return raw === "merged" || raw === "open" || raw === "closed" ? raw : "unknown";
      }
      return "unknown";
    } catch {
      return "unknown";
    } finally {
      this.sink = sink;
    }
  }
}

/**
 * `jig_glab_fields <key>...`: one line per top-level object of glab's JSON, its <key> values joined by tabs; a key
 * `name@text` takes the first value of `name` that holds <text>. An object whose first key has no value is left out.
 * The two awks of bash, step for step.
 */
export function glabFields(json: string, keys: readonly string[]): string[] {
  const objects: string[] = [];
  let depth = 0;
  let instr = false;
  let esc = false;
  let buf = "";
  for (const line of json.split("\n")) {
    let from = -1;
    for (let k = 0; k < line.length; k++) {
      const c = line[k] as string;
      if (instr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') instr = false;
      } else if (c === '"') {
        if (depth > 0) instr = true;
      } else if (c === "{") {
        if (depth === 0) {
          from = k;
          buf = "";
        }
        depth++;
      } else if (c === "[") {
        if (depth > 0) depth++;
      } else if (c === "}" || c === "]") {
        if (depth > 0) {
          depth--;
          if (depth === 0) {
            objects.push(buf + line.slice(from < 0 ? 0 : from, k + 1));
            from = -1;
            buf = "";
          }
        }
      }
    }
    if (depth > 0) {
      buf += line.slice(from < 0 ? 0 : from);
    }
  }
  const field = (obj: string, key0: string): string => {
    let key = key0;
    let need = "";
    const at = key.indexOf("@");
    if (at >= 0) {
      need = key.slice(at + 1);
      key = key.slice(0, at);
    }
    const k = `"${key}":"`;
    let rest = obj;
    for (;;) {
      const i = rest.indexOf(k);
      // A boolean has no quotes: `"has_conflicts":false`.
      if (i < 0) return need === "" ? (new RegExp(`"${key}":(true|false)`).exec(rest)?.[1] ?? "") : "";
      const j = rest.indexOf('"', i + k.length);
      if (j < 0) return "";
      const v = rest.slice(i + k.length, j);
      if (need === "" || v.includes(need)) return v;
      rest = rest.slice(j + 1);
    }
  };
  const out: string[] = [];
  for (const o of objects) {
    const first = field(o, keys[0] as string);
    if (first === "") continue;
    out.push([first, ...keys.slice(1).map((key) => field(o, key))].join("\t"));
  }
  return out;
}

/** `read -r a b c`: the words of the first line. */
function words(s: string): string[] {
  return (s.split("\n")[0] ?? "").trim().split(/\s+/).filter((w) => w !== "");
}

/** `_jig_ship_glab_mr <url>`: the merge request's iid, or "". */
export function glabIid(url: string): string {
  const at = url.lastIndexOf("/merge_requests/");
  if (at < 0) return /^[0-9]+$/.test(url) ? url : "";
  const iid = url.slice(at + "/merge_requests/".length).split(/[/?#]/, 1)[0] ?? "";
  return /^[0-9]+$/.test(iid) ? iid : "";
}

/** `jig_glab_fields web_url@/merge_requests/ | head -n 1` over `glab mr list --output json`: the first one's URL and draft flag. */
function glabFirst(json: string): { url: string; draft: boolean } {
  try {
    const v: unknown = JSON.parse(json);
    if (!Array.isArray(v)) return { url: "", draft: false };
    for (const o of v) {
      const { web_url: u, draft } = o as { web_url?: unknown; draft?: unknown };
      if (typeof u === "string" && u.includes("/merge_requests/")) return { url: u, draft: draft === true };
    }
  } catch {
    // no answer
  }
  return { url: "", draft: false };
}

const CI_POLL = 15;
const CI_GRACE = 120;

/** `_jig_ship_ci_wait`: green, red, none or timeout. */
async function ciWait(timeout: number, reader: () => Promise<number[]>): Promise<string> {
  const start = realNow();
  const deadline = start + timeout * 60;
  for (;;) {
    let counts: number[];
    try {
      counts = await reader();
    } catch {
      counts = [0, 0, 0];
    }
    const [passed = 0, failed = 0, pending = 0] = counts;
    if (failed > 0) return "red";
    if (pending === 0 && passed > 0) return "green";
    const now = realNow();
    if (pending === 0 && now - start >= CI_GRACE) return "none";
    if (now >= deadline) return pending === 0 ? "none" : "timeout";
    let left = deadline - now;
    if (left > CI_POLL) left = CI_POLL;
    await waitSeconds(left);
  }
}

function ciReason(state: string, timeout: number): string {
  if (state === "red") return "a check failed";
  if (state === "none") return "CI checked nothing: no check ran on the pull request";
  return `the checks did not finish within ${timeout} minutes (agent.ci_timeout)`;
}

function ciCode(state: string): string {
  if (state === "red") return "ci-red";
  if (state === "none") return "ci-none";
  return "ci-pending";
}

