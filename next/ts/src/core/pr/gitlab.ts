// The GitLab half of `jig pr` that every subcommand shares (scripts/lib/prgitlab.sh, the top of it): glab run as the
// account it keeps for the host, the ndjson reader, what an account may do on a project, the login to propose and the
// one a draft posts as, and a merge request read. adr-20261110-a-merge-request-review-is-posted-as-discussions.

import { die } from "../errors.ts";
import { programOnPath } from "../exec.ts";
import { net } from "../forge/net.ts";
import type { NetResult } from "../forge/net.ts";
import type { Pr, PrEnv } from "./common.ts";

/** The token variables glab takes before any stored account (_PR_GL_TOKEN_VARS). */
const GL_TOKEN_VARS = ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"] as const;

/**
 * `_pr_glab <args>...`: `glab api --hostname <host> --output ndjson <args>`, the token variables removed (unless
 * pr.glEnv), the host variables removed so that --hostname alone names the instance, glab told not to prompt or look
 * for its own updates.
 */
export function glab(p: PrEnv, pr: Pr, args: readonly string[], input?: string): Promise<NetResult> {
  const env: Record<string, string | undefined> = {};
  if (!pr.glEnv) {
    for (const v of GL_TOKEN_VARS) env[v] = undefined;
    env["CI_JOB_TOKEN"] = undefined;
  }
  for (const v of ["GITLAB_HOST", "GL_HOST", "GITLAB_URI", "GITLAB_URL"]) env[v] = undefined;
  env["GLAB_CHECK_UPDATE"] = "false";
  env["GLAB_NO_PROMPT"] = "1";
  return net(p.base, p.deadline, "glab", ["api", "--hostname", pr.host, "--output", "ndjson", ...args], {
    env,
    ...(input === undefined ? {} : { input }),
  });
}

/**
 * `_pr_json_lines`: ndjson in, one `<path>\t<value>` line per scalar out. <path> is the value's record number (0 for
 * the first line) and its keys and array indices joined by `.`. A string is decoded (\uXXXX; \r dropped; \t, \b, \f
 * and other control characters a space); each newline in it starts a continuation line, a TAB and the next line of
 * the text. A number, true, false or null is printed as it stands. A record that cannot be read prints `!`.
 */
export function jsonLines(input: string): string[] {
  const out: string[] = [];
  let r = 0;
  let s = "";
  let n = 0;
  let p = 0;
  let sv = "";
  const ws = (): void => {
    while (p < n) {
      const c = s[p];
      if (c !== " " && c !== "\t" && c !== "\r" && c !== "\n") break;
      p++;
    }
  };
  const hex4 = (t: string): number => {
    if (!/^[0-9a-fA-F]{4}$/.test(t)) return -1;
    return parseInt(t, 16);
  };
  const str = (path: string): boolean => {
    p++;
    let cur = "";
    let pre = `${path}\t`;
    let a = p;
    while (p < n) {
      const c = s[p];
      if (c !== '"' && c !== "\\") {
        p++;
        continue;
      }
      cur += s.slice(a, p);
      if (c === '"') {
        p++;
        if (path !== "") out.push(pre + cur);
        sv = cur;
        return true;
      }
      const e = s[p + 1] ?? "";
      p += 2;
      if (e === "n") {
        if (path !== "") {
          out.push(pre + cur);
          pre = "\t";
          cur = "";
        } else cur += "\n";
      } else if (e === "r") {
        // dropped
      } else if (e === "t" || e === "b" || e === "f") cur += " ";
      else if (e === "u") {
        let cp = hex4(s.slice(p, p + 4));
        p += 4;
        if (cp < 0) return false;
        if (cp >= 55296 && cp < 56320 && s.slice(p, p + 2) === "\\u") {
          const lo = hex4(s.slice(p + 2, p + 6));
          if (lo >= 56320 && lo < 57344) {
            cp = 65536 + (cp - 55296) * 1024 + (lo - 56320);
            p += 6;
          }
        }
        if (cp === 10) {
          if (path !== "") {
            out.push(pre + cur);
            pre = "\t";
            cur = "";
          } else cur += "\n";
        } else if (cp === 13) {
          // dropped
        } else if (cp < 32) cur += " ";
        else cur += String.fromCodePoint(cp);
      } else if (e === '"' || e === "\\" || e === "/") cur += e;
      else return false;
      a = p;
    }
    return false;
  };
  const value = (path: string): boolean => {
    ws();
    const c = s[p];
    if (c === "{") return object(path);
    if (c === "[") return array(path);
    if (c === '"') return str(path);
    const a = p;
    while (p < n) {
      if (",]} \t\r\n".includes(s[p] as string)) break;
      p++;
    }
    if (p === a) return false;
    const lit = s.slice(a, p);
    if (!/^(true|false|null|-?[0-9][0-9.eE+-]*)$/.test(lit)) return false;
    out.push(`${path}\t${lit}`);
    return true;
  };
  const object = (path: string): boolean => {
    p++;
    ws();
    if (s[p] === "}") {
      p++;
      return true;
    }
    for (;;) {
      ws();
      if (s[p] !== '"') return false;
      if (!str("")) return false;
      const k = sv;
      ws();
      if (s[p] !== ":") return false;
      p++;
      if (!value(`${path}.${k}`)) return false;
      ws();
      const c = s[p];
      p++;
      if (c === "}") return true;
      if (c !== ",") return false;
    }
  };
  const array = (path: string): boolean => {
    p++;
    ws();
    if (s[p] === "]") {
      p++;
      return true;
    }
    let i = 0;
    for (;;) {
      if (!value(`${path}.${i}`)) return false;
      i++;
      ws();
      const c = s[p];
      p++;
      if (c === "]") return true;
      if (c !== ",") return false;
    }
  };
  const records = input.split("\n");
  if (records.length > 0 && records[records.length - 1] === "") records.pop();
  for (const rec of records) {
    s = rec;
    n = s.length;
    p = 0;
    ws();
    if (p >= n) continue;
    // A value that fails part-way may have printed lines before it: awk prints as it goes, and so does this.
    if (!value(String(r))) {
      out.push("!");
      continue;
    }
    ws();
    if (p < n) out.push("!");
    r++;
  }
  return out;
}

/**
 * `$(_pr_glab ... 2>/dev/null | _pr_json_lines) || ...`: glab's stdout read as lines; none when glab failed (jig runs
 * under `set -o pipefail`, so the pipeline fails with it).
 */
export async function glabLines(p: PrEnv, pr: Pr, args: readonly string[]): Promise<string[]> {
  const r = await glab(p, pr, args);
  return r.code === 0 ? jsonLines(r.stdout) : [];
}

/** `_pr_gl_token_env`: the token variables set in this environment, space-joined. */
export function glTokenEnv(p: PrEnv): string {
  return GL_TOKEN_VARS.filter((v) => (p.base.env[v] ?? "") !== "").join(" ");
}

/** `_pr_gl_project_path`: the project's full path, URL-encoded as the API takes it. */
export function glProjectPath(pr: Pr): string {
  return `${pr.owner}/${pr.repo}`.split("/").join("%2F");
}

/** The value of the first line of `lines` under <key> (`<key>\t<value>`); undefined when none. */
export function lineValue(lines: readonly string[], key: string): string | undefined {
  const pre = `${key}\t`;
  for (const l of lines) if (l.startsWith(pre)) return l.slice(pre.length);
  return undefined;
}

/** `_pr_gl_user`: the username the next glab call answers as; "" when GitLab names none. */
export async function glUser(p: PrEnv, pr: Pr): Promise<string> {
  const lines = await glabLines(p, pr, ["user"]);
  return lineValue(lines, "0.username") ?? "";
}

/**
 * `_pr_gl_access <project>`: `[access, id]` — what the next glab call's account may do on <project> (an id or the
 * encoded path): `comment`, `read` or `none` — and the project's numeric id ("" with none).
 */
export async function glAccess(p: PrEnv, pr: Pr, projectRef: string): Promise<[string, string]> {
  const lines = await glabLines(p, pr, [`projects/${projectRef}`]);
  let id = "";
  let vis = "";
  let pa = "0";
  let ga = "0";
  for (const line of lines) {
    const tab = line.indexOf("\t");
    const v = tab < 0 ? line : line.slice(tab + 1);
    if (line.startsWith("0.id\t")) id = v;
    else if (line.startsWith("0.visibility\t")) vis = v;
    else if (line.startsWith("0.permissions.project_access.access_level\t")) pa = v;
    else if (line.startsWith("0.permissions.group_access.access_level\t")) ga = v;
  }
  if (!/^[0-9]+$/.test(id)) return ["none", ""];
  if (!/^[0-9]+$/.test(pa)) pa = "0";
  if (!/^[0-9]+$/.test(ga)) ga = "0";
  let lvl = Number(pa);
  if (Number(ga) > lvl) lvl = Number(ga);
  if (lvl >= 20 || (lvl >= 10 && vis !== "public")) return ["comment", id];
  return ["read", id];
}

/**
 * `_pr_gl_propose_login <owner/repo>`: the GitLab half of proposeLogin — pr.accounts and pr.active (glab keeps one
 * account a host), pr.tokenEnv, pr.login (that account when it may comment as a member, or `ask` with pr.why), the
 * project's id in pr.glPid, and in pr.glEnv whether the reads that follow use the environment's token.
 */
export async function glProposeLogin(p: PrEnv, pr: Pr, slug: string): Promise<void> {
  pr.glEnv = false;
  const u = await glUser(p, pr);
  pr.accounts = u;
  pr.active = u;
  pr.tokenEnv = glTokenEnv(p);
  pr.login = "ask";
  pr.why = "";
  pr.glPid = "";
  if (pr.tokenEnv !== "") {
    pr.glEnv = true;
    const [, id] = await glAccess(p, pr, glProjectPath(pr));
    pr.glPid = id;
    pr.why = `${pr.tokenEnv} in the environment overrides glab's account`;
    return;
  }
  const [acc, id] = await glAccess(p, pr, glProjectPath(pr));
  pr.glPid = id;
  if (u === "") pr.why = `glab holds no account for ${pr.host}`;
  else if (acc === "comment") pr.login = u;
  else pr.why = `${u} may not comment on ${slug} as a member`;
}

/**
 * `_pr_gl_as <who> <login>`: the account glab keeps for the host, or the environment's token when that is the one that
 * answers as <login> (pr.glEnv); GitLab must name that very login either way. What it may do on project pr.glPid goes
 * into pr.acc.
 */
export async function glAs(p: PrEnv, pr: Pr, who: string, login: string): Promise<void> {
  if (!programOnPath("glab", p.base.env)) throw die(`pr ${who}: the GitLab CLI (glab) is needed`);
  const me = login.toLowerCase();
  pr.glEnv = false;
  let whoAm = await glUser(p, pr);
  if (whoAm.toLowerCase() !== me && glTokenEnv(p) !== "") {
    pr.glEnv = true;
    whoAm = await glUser(p, pr);
  }
  if (whoAm.toLowerCase() !== me) {
    throw die(`pr ${who}: glab answers for ${pr.host} as ${whoAm === "" ? "nobody" : whoAm}; the draft's login, ${login}, is the one it posts as`);
  }
  const [acc] = await glAccess(p, pr, pr.glPid);
  pr.acc = acc;
  if (pr.acc === "none") throw die(`pr ${who}: ${login} cannot reach ${pr.slug} on ${pr.host}`);
}

/** What `_pr_gl_mr_info` reads of a merge request (_PR_GL_*). */
export interface GlMr {
  state: string;
  target: string;
  sha: string;
  locked: string;
  changes: string;
  base: string;
  start: string;
  headSha: string;
  src: string;
  title: string;
  desc: string;
}

/** `_pr_gl_mr_info`: merge request pr.n of project pr.glPid; undefined when GitLab gave none or no head sha. */
export async function glMrInfo(p: PrEnv, pr: Pr): Promise<GlMr | undefined> {
  const mr: GlMr = { state: "", target: "", sha: "", locked: "", changes: "", base: "", start: "", headSha: "", src: "", title: "", desc: "" };
  const r = await glab(p, pr, [`projects/${pr.glPid}/merge_requests/${pr.n}`]);
  if (r.code !== 0) return undefined;
  const lines = jsonLines(r.stdout);
  const rest: string[] = [];
  let last = "";
  for (const line of lines) {
    const tab = line.indexOf("\t");
    const v = tab < 0 ? line : line.slice(tab + 1);
    if (line === "!") return undefined;
    if (line.startsWith("0.state\t")) mr.state = v;
    else if (line.startsWith("0.target_branch\t")) mr.target = v;
    else if (line.startsWith("0.sha\t")) mr.sha = v;
    else if (line.startsWith("0.discussion_locked\t")) mr.locked = v;
    else if (line.startsWith("0.changes_count\t")) mr.changes = v;
    else if (line.startsWith("0.diff_refs.base_sha\t")) mr.base = v;
    else if (line.startsWith("0.diff_refs.start_sha\t")) mr.start = v;
    else if (line.startsWith("0.diff_refs.head_sha\t")) mr.headSha = v;
    else if (line.startsWith("0.source_branch\t")) mr.src = v;
    else if (line.startsWith("0.title\t")) mr.title = v;
    else if (line.startsWith("0.description\t")) mr.desc = v;
    // A line of a multi-line string follows as a TAB and the text: the description's next line.
    if (line.startsWith("\t")) {
      if (last === "description") rest.push(line.slice(1));
    } else if (line.startsWith("0.description\t")) last = "description";
    else last = "";
  }
  if (rest.length > 0) mr.desc = `${mr.desc}\n${rest.join("\n")}`;
  return mr.sha === "" ? undefined : mr;
}
