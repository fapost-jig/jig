// The GitHub account of `jig pr` (scripts/lib/pr.sh, "accounts and tokens"): gh run for one call as one account, what
// that account may do on the repository, the login to propose, and the one a draft posts as.
//
// Every gh call keeps its arguments byte for byte as bash gives them, `--jq` filters included: a stub of gh in the
// tests answers by endpoint and filter, and the recordings compare what it was asked.

import { die } from "../errors.ts";
import { programOnPath } from "../exec.ts";
import { net } from "../forge/net.ts";
import type { NetResult } from "../forge/net.ts";
import { dotcomKind, ghAccounts, storedToken, tokenEnv, tokenOverlay } from "../gh/resolve.ts";
import type { Pr, PrEnv } from "./common.ts";

/**
 * `_pr_gh <args>...`: `gh api --hostname <host> <args>`. With pr.token set, that token is the one gh uses, for this
 * call only: every token variable removed and the host's own set to it.
 */
export function gh(p: PrEnv, pr: Pr, args: readonly string[], input?: string): Promise<NetResult> {
  const env = pr.token !== "" ? tokenOverlay(pr.host, pr.token) : undefined;
  return net(p.base, p.deadline, "gh", ["api", "--hostname", pr.host, ...args], {
    ...(env === undefined ? {} : { env }),
    ...(input === undefined ? {} : { input }),
  });
}

/** `$(_pr_gh ... 2>/dev/null)`: stdout without its trailing newlines, or undefined when gh failed. */
export async function ghOut(p: PrEnv, pr: Pr, args: readonly string[]): Promise<string | undefined> {
  const r = await gh(p, pr, args);
  if (r.code !== 0) return undefined;
  return r.stdout.replace(/\n+$/, "");
}

/**
 * What GitHub says is the merge base of `from...to`: the commit its diff and its review comments start at, or "" when
 * gh failed. The arguments are the ones `jig pr comments` checks the review against, byte for byte.
 */
export async function ghMergeBase(p: PrEnv, slug: string, pr: Pr, from: string, to: string): Promise<string> {
  const r = await gh(p, pr, [`repos/${slug}/compare/${from}...${to}`, "--jq", ".merge_base_commit.sha"]);
  return r.code === 0 ? r.stdout.replace(/\r/g, "").replace(/\n+$/, "") : "";
}

/** `_pr_stored_token <login>`. */
export function prStoredToken(p: PrEnv, pr: Pr, login: string): Promise<string | undefined> {
  return storedToken(p.base, pr.host, login);
}

/** `_pr_env_token`: the token gh would take from the environment for the host. */
export function envToken(p: PrEnv, pr: Pr): string {
  const e = p.base.env;
  const pick = (a: string, b: string): string => {
    const x = e[a] ?? "";
    return x !== "" ? x : (e[b] ?? "");
  };
  return dotcomKind(pr.host) ? pick("GH_TOKEN", "GITHUB_TOKEN") : pick("GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN");
}

/**
 * `_pr_access <owner/repo>`: what the account of pr.token may do there — `comment` as a member, `read` when it only
 * reads, `none` when GitHub shows it nothing.
 */
export async function access(p: PrEnv, pr: Pr, slug: string): Promise<"comment" | "read" | "none"> {
  const out = ((await ghOut(p, pr, [`repos/${slug}`, "--jq", "[.private, .permissions.pull, .permissions.push, .permissions.triage, .permissions.maintain, .permissions.admin] | map(tostring) | join(\" \")"])) ?? "").replace(/\r/g, "");
  // `read -r priv pull push triage maintain admin` of the first line.
  const f = (out.split("\n")[0] ?? "").split(/[ \t]+/).filter((w) => w !== "");
  const [priv, pull, push, triage, maintain, admin] = f;
  if (push === "true" || triage === "true" || maintain === "true" || admin === "true") return "comment";
  if (pull === "true" && priv === "true") return "comment";
  if (pull === "true") return "read";
  return "none";
}

/**
 * `_pr_propose_login <owner/repo>`: pr.accounts, pr.active, pr.tokenEnv, and pr.login — the one account that may
 * comment as a member, or `ask` with pr.why. Leaves in pr.token the first account that can read the repository.
 */
export async function proposeLogin(p: PrEnv, pr: Pr, slug: string): Promise<void> {
  const { accounts, active } = await ghAccounts(p.base, pr.host);
  // `IFS=<tab> read -r _PR_ACCOUNTS _PR_ACTIVE` of jig_gh_accounts' line: the accounts space-joined.
  pr.accounts = accounts.join(" ");
  pr.active = active;
  pr.tokenEnv = tokenEnv(p.base.env, pr.host).join(" ");
  pr.login = "ask";
  pr.why = "";
  pr.token = "";
  if (pr.tokenEnv !== "") {
    pr.why = `${pr.tokenEnv} in the environment overrides every gh account`;
    return;
  }
  if (pr.accounts === "") {
    pr.why = `gh holds no account for ${pr.host}`;
    return;
  }
  const commenters: string[] = [];
  let reader = "";
  let tokens = 0;
  for (const a of pr.accounts.split(" ").filter((w) => w !== "")) {
    const t = await prStoredToken(p, pr, a);
    if (t === undefined) continue;
    tokens++;
    pr.token = t;
    const acc = await access(p, pr, slug);
    if (acc === "comment") {
      commenters.push(a);
      if (reader === "") reader = t;
    } else if (acc === "read") {
      if (reader === "") reader = t;
    }
  }
  pr.token = reader;
  if (tokens === 0) pr.why = `gh gives no token per account (gh auth token --user needs gh 2.40 or later); accounts: ${pr.accounts}`;
  else if (commenters.length === 1) pr.login = commenters[0] as string;
  else if (commenters.length === 0) pr.why = `no account may comment on ${slug} as a member; accounts: ${pr.accounts}`;
  else pr.why = `several accounts may comment: ${commenters.join(" ")}; active: ${pr.active === "" ? "none" : pr.active}`;
}

/** `_pr_pull_info <owner/repo>`: `<base ref>\t<head sha>\t<state>\t<base sha>\t<locked>\t<changed files>`, or undefined. */
export async function pullInfo(p: PrEnv, pr: Pr, slug: string): Promise<string | undefined> {
  const out = await ghOut(p, pr, [`repos/${slug}/pulls/${pr.n}`, "--jq", "[.base.ref, .head.sha, .state, .base.sha, (.locked | tostring), (.changed_files | tostring)] | @tsv"]);
  if (out === undefined) return undefined;
  return out.replace(/\r/g, "");
}

/**
 * `_pr_gh_as <who> <login>`: the token gh keeps for <login> (or the environment's) into pr.token, confirmed by GitHub
 * naming that very login, and what it may do on pr.slug into pr.acc; refuses when either does not hold.
 */
export async function ghAs(p: PrEnv, pr: Pr, who: string, login: string): Promise<void> {
  if (!programOnPath("gh", p.base.env)) throw die(`pr ${who}: the GitHub CLI (gh) is needed`);
  pr.token = (await prStoredToken(p, pr, login)) ?? envToken(p, pr);
  if (pr.token === "") throw die(`pr ${who}: gh gives no token for ${login} on ${pr.host} (gh auth login --hostname ${pr.host}; gh auth token --user needs gh 2.40 or later)`);
  const r = await gh(p, pr, ["user", "--jq", ".login"]);
  // `$(_pr_gh user --jq .login 2>/dev/null | tr -d '\r') || who_am=""`: the pipeline's status is tr's, so a failing gh
  // still gives its stdout.
  const whoAm = r.stdout.replace(/\r/g, "").replace(/\n+$/, "");
  if (whoAm.toLowerCase() !== login.toLowerCase()) {
    throw die(`pr ${who}: the token for ${login} answers as ${whoAm === "" ? "nobody" : whoAm}; the draft's login is the one it posts as`);
  }
  pr.acc = await access(p, pr, pr.slug);
  if (pr.acc === "none") throw die(`pr ${who}: ${login} cannot reach ${pr.slug} on ${pr.host}`);
}
