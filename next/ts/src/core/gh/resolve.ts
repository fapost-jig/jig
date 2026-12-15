// The GitHub account of this clone (jig_gh_resolve and what it calls, scripts/lib/common.sh;
// adr-20261110-a-clone-names-its-github-account). A person may hold several accounts in `gh`, and `gh` answers as the
// active one, a setting of the whole machine. Jig never switches: it names the account of this clone and hands that
// account's own token to the one `gh` call, in the child's environment only — never an argument, a file or output.

import type { Ctx } from "../context.ts";
import { text } from "../exec.ts";
import type { ExecOpts } from "../exec.ts";
import { cfg } from "../storage/config.ts";
import type { LocalKeyLists } from "../storage/framework.ts";
import { readGhMemo, writeGhMemo } from "../storage/gh.ts";
import { ghOrigin } from "./origin.ts";
import type { GhOrigin } from "./origin.ts";

type Env = NonNullable<ExecOpts["env"]>;

/** Where the account came from: `config` (github.account), `detected` (the one account that may push), `only`, `env`, or `gh` (nothing here names one). */
export type GhHow = "config" | "detected" | "only" | "env" | "gh";

export interface GhAccount {
  readonly how: string;
  readonly login: string;
  /** Empty for `env` and `gh`, where gh is run as it is. */
  readonly token: string;
  readonly origin: GhOrigin | undefined;
}

export type GhResolution = ({ readonly ok: true } & GhAccount) | { readonly ok: false; readonly why: string };

export interface GhCtx {
  readonly base: Pick<Ctx, "exec" | "env">;
  /** The repository's top level (or the directory the command started in): where origin, the config and the memo are read. */
  readonly dir: string;
  readonly keys: LocalKeyLists;
}

const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

/** `jig_gh_dotcom_kind`: a host gh reads GH_TOKEN/GITHUB_TOKEN for — github.com and GitHub's tenancy hosts (*.ghe.com). */
export function dotcomKind(host: string): boolean {
  return host === "github.com" || host.endsWith(".ghe.com");
}

/** `jig_gh_token_env`: the token variables set in this environment that gh would use for the host instead of any stored account. */
export function tokenEnv(env: Readonly<Record<string, string | undefined>>, host: string): string[] {
  const names = dotcomKind(host) ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
  return names.filter((n) => (env[n] ?? "") !== "");
}

/** `_jig_gh_token_export`: the environment gh runs under for the host with this token — every token variable removed, the host's own set. */
export function tokenOverlay(host: string, token: string): Env {
  const overlay: Record<string, string | undefined> = {};
  for (const v of TOKEN_VARS) overlay[v] = undefined;
  overlay[dotcomKind(host) ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"] = token;
  return overlay;
}

/**
 * `jig_gh_accounts`: the logins gh holds for the host that are signed in, and the active one. Read from
 * `gh auth status`, whose exit status is ignored: it fails as a whole when one account is broken, and the others
 * still count. An older gh that names one account and no active line makes that one active.
 */
export async function ghAccounts(ctx: Pick<Ctx, "exec">, host: string): Promise<{ accounts: string[]; active: string }> {
  let out = "";
  try {
    const r = await ctx.exec("gh", ["auth", "status", "--hostname", host]);
    out = text(r.stdout) + text(r.stderr);
  } catch {
    out = "";
  }
  const accounts: string[] = [];
  let last = "";
  let active = "";
  for (const line of out.split("\n")) {
    if (/Logged in to /.test(line) && !/Failed/.test(line)) {
      let login = "";
      const f = line.split(/[ \t]+/).filter((w) => w !== "");
      for (let i = 0; i < f.length - 1; i++) {
        if (f[i] === "account" || f[i] === "as") {
          login = f[i + 1] as string;
          break;
        }
      }
      login = login.replace(/[()]/g, "");
      if (login !== "") {
        accounts.push(login);
        last = login;
      }
      continue;
    }
    if (/Active account: true/.test(line) && last !== "") active = last;
  }
  if (active === "" && accounts.length === 1) active = last;
  return { accounts, active };
}

/**
 * `jig_gh_stored_token`: the token gh keeps for the login on the host, asked with every token variable removed so
 * that gh answers for the stored account (`gh auth token --user`, gh 2.40 and later). Undefined when gh gives none.
 */
export async function storedToken(ctx: Pick<Ctx, "exec">, host: string, login: string): Promise<string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const v of TOKEN_VARS) env[v] = undefined;
  let r;
  try {
    r = await ctx.exec("gh", ["auth", "token", "--hostname", host, "--user", login], { env, input: "" });
  } catch {
    return undefined;
  }
  if (r.code !== 0) return undefined;
  const token = text(r.stdout).replace(/[\r\n]/g, "");
  return token === "" ? undefined : token;
}

/** `_jig_gh_may_push`: whether the account of the token may write to the origin repository — push, maintain or admin. */
async function mayPush(ctx: Pick<Ctx, "exec">, o: GhOrigin, token: string): Promise<boolean> {
  let r;
  try {
    r = await ctx.exec(
      "gh",
      ["api", "--hostname", o.host, `repos/${o.slug}`, "--jq", '[.permissions.push, .permissions.maintain, .permissions.admin] | map(tostring) | join(" ")'],
      { env: tokenOverlay(o.host, token), input: "" },
    );
  } catch {
    return false;
  }
  if (r.code !== 0) return false;
  const out = text(r.stdout).replace(/\n+$/, "").replace(/\r/g, "");
  return ` ${out} `.includes(" true ");
}

/** `IFS=<tab> read -r a b c`: tab is white space of IFS, so leading ones go and a run counts as one; the rest is the last one's. */
function readTabs(line: string): [string, string, string] {
  const parts: string[] = [];
  let rest = line.replace(/^\t+/, "");
  while (parts.length < 2 && rest !== "") {
    const i = rest.indexOf("\t");
    if (i < 0) {
      parts.push(rest);
      rest = "";
      break;
    }
    parts.push(rest.slice(0, i));
    rest = rest.slice(i).replace(/^\t+/, "");
  }
  const third = parts.length === 2 ? rest.replace(/\t+$/, "") : "";
  return [parts[0] ?? "", parts[1] ?? "", third];
}

/**
 * `jig_gh_resolve`: name the account of this clone. The first that answers:
 *   1. a token in the environment: gh is run as it is;
 *   2. `github.account` (local only): that account's stored token, and a refusal when gh gives none for it;
 *   3. the account remembered for this origin, while gh still gives its token;
 *   4. the one account gh holds;
 *   5. of several, the only one that may push to the origin repository, or the active one when several may; a
 *      refusal when several may and the active one is not among them. None that may push leaves gh to its own choice.
 */
export async function resolveGh(c: GhCtx): Promise<GhResolution> {
  const { base, dir } = c;
  const nothing = (origin: GhOrigin | undefined, how: string, login = "", token = ""): GhResolution => ({ ok: true, how, login, token, origin });
  const origin = await ghOrigin(base, dir);
  if (origin === undefined) return nothing(undefined, "gh");
  const { host, slug } = origin;
  if (tokenEnv(base.env, host).length > 0) return nothing(origin, "env");
  const want = cfg({ root: dir }, c.keys, "github.account", "");
  if (want !== "") {
    const t = await storedToken(base, host, want);
    if (t !== undefined) return nothing(origin, "config", want, t);
    const held = await ghAccounts(base, host);
    return {
      ok: false,
      why: `github.account is ${want}, and gh gives no token for it on ${host} (accounts gh holds: ${held.accounts.length > 0 ? held.accounts.join(" ") : "none"}; gh auth login --hostname ${host}, or jig config set --local github.account <login>; gh auth token --user needs gh 2.40 or later)`,
    };
  }
  const memo = readGhMemo(dir);
  if (memo !== undefined) {
    const [memoOrigin, memoLogin, memoHow] = readTabs(memo);
    if (memoOrigin === origin.url && memoLogin !== "") {
      const t = await storedToken(base, host, memoLogin);
      if (t !== undefined) return nothing(origin, memoHow === "" ? "detected" : memoHow, memoLogin, t);
    }
  }
  const { accounts, active } = await ghAccounts(base, host);
  if (accounts.length === 0) return nothing(origin, "gh");
  if (accounts.length === 1) {
    const only = accounts[0] as string;
    const t = await storedToken(base, host, only);
    if (t === undefined) return nothing(origin, "gh");
    writeGhMemo(dir, `${origin.url}\t${only}\tonly`);
    return nothing(origin, "only", only, t);
  }
  let login = "";
  let token = "";
  let firstToken = "";
  const writers: string[] = [];
  for (const a of accounts) {
    const t = await storedToken(base, host, a);
    if (t === undefined) continue;
    if (!(await mayPush(base, origin, t))) continue;
    writers.push(a);
    if (firstToken === "") firstToken = t;
    if (a === active) {
      login = a;
      token = t;
    }
  }
  if (writers.length === 0) return nothing(origin, "gh");
  if (writers.length === 1) {
    login = writers[0] as string;
    token = firstToken;
  } else if (login === "") {
    return {
      ok: false,
      why: `several gh accounts may push to ${slug} (${writers.join(" ")}) and the active one (${active === "" ? "none" : active}) is not among them; name this clone's: jig config set --local github.account <login>`,
    };
  }
  writeGhMemo(dir, `${origin.url}\t${login}\tdetected`);
  return nothing(origin, "detected", login, token);
}
