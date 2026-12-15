// `jig pr reviewers [--base <branch>] [--json]` (_pr_reviewers, _pr_reviewers_main in scripts/lib/pr.sh and the readers
// of scripts/lib/reviewers.sh that it needs): who `jig task ship --reviewer` would offer for a pull request into <base> —
// the reviewers of the last merged ones, most frequent first, or everyone the repository may ask. adr-20261113-reviewers-are-read-from-the-forge.

import { nowUtc } from "../clock.ts";
import type { JigCtx, LooseProject, Output } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { Forge } from "../forge/forge.ts";
import { net } from "../forge/net.ts";
import type { NetResult } from "../forge/net.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { stagingInUse } from "../staging/parked.ts";
import { cfg } from "../storage/config.ts";
import { revisionAt } from "../storage/project.ts";
import { PR_USAGE, refuseInsideReviewTree } from "./common.ts";
import type { PrEnv } from "./common.ts";

/** How many of the last merged pull requests into the branch the history reads (REVIEWERS_HISTORY). */
const REVIEWERS_HISTORY = 30;

/** The GraphQL query for the people a GitHub repository may ask: users only (_RV_GH_ASSIGNABLE). */
const RV_GH_ASSIGNABLE = "query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){assignableUsers(first:100,after:$endCursor){nodes{login name} pageInfo{hasNextPage endCursor}}}}";

/** The forge could not be asked: `why` is its first line (_RV_WHY). */
export class ForgeUnasked extends Error {}

/** `_rv_urlencode <s>`: every byte of <s> as %XX. */
export function rvUrlencode(s: string): string {
  let out = "";
  for (const b of Buffer.from(s, "utf8")) out += `%${b.toString(16).padStart(2, "0")}`;
  return out;
}

/** `${s%%<tab>*}` and `${s#*<tab>}` of one split: without a tab the first is all of <s>, and so is the second. */
function tabSplit(s: string): [string, string] {
  const i = s.indexOf("\t");
  return i < 0 ? [s, s] : [s.slice(0, i), s.slice(i + 1)];
}

/** `_pr_reviewer_fields <line>`: login, name and count of a `<login>\t<name>\t<reviews>` line, split by hand. */
export function reviewerFields(line: string): { login: string; name: string; count: string } {
  const [login, rest] = tabSplit(line);
  const [name, count] = tabSplit(rest);
  return { login, name, count };
}

/**
 * `_jig_pr_usernames <json> reviewers`: the `username` values inside the array held under "reviewers", the array walked
 * to its own closing `]`, strings skipped with their escapes.
 */
export function prUsernames(json: string, key: string): string[] {
  const k = `"${key}":[`;
  const i = json.indexOf(k);
  if (i < 0) return [];
  let p = i + k.length;
  let depth = 1;
  let ins = false;
  let out = "";
  while (p < json.length && depth > 0) {
    const c = json[p] as string;
    if (ins) {
      if (c === "\\") {
        out += c + (json[p + 1] ?? "");
        p += 2;
        continue;
      }
      if (c === '"') ins = false;
    } else if (c === '"') ins = true;
    else if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) break;
    }
    out += c;
    p++;
  }
  return [...out.matchAll(/"username":"[^"]*"/g)].map((m) => m[0].slice('"username":"'.length, -1));
}

/** The first `"<key>":"<value>"` of a line, the value; "" when there is none (the awk `field`). */
function awkField(line: string, key: string): string {
  const m = new RegExp(`"${key}":"[^"]*"`).exec(line);
  return m === null ? "" : m[0].slice(key.length + 4, -1);
}

/** The awk of jig_reviewers_assignable over GitLab's members, one JSON member a line: `<username>\t<name>` of each person. */
export function gitlabMembers(lines: string): string[] {
  const out: string[] = [];
  for (const line of lines.split("\n")) {
    if (line.includes('"bot":true')) continue;
    const u = awkField(line, "username");
    if (u === "" || /^(project|group)_[0-9]+_bot/.test(u)) continue;
    const s = awkField(line, "state");
    if (s !== "" && s !== "active") continue;
    out.push(`${u}\t${awkField(line, "name")}`);
  }
  return out;
}

/**
 * The tail of jig_reviewers_history: the logins (one a line) counted, most frequent first, then by login — one
 * `<count>\t<login>` line each.
 */
export function historyCounts(logins: string): string[] {
  const counts = new Map<string, number>();
  for (const l of logins.split("\n")) {
    if (!/[^ \t]/.test(l)) continue;
    counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  const rows = [...counts].map(([l, n]) => ({ n, login: l.trim().split(/[ \t]+/)[0] as string }));
  rows.sort((a, b) => (b.n !== a.n ? b.n - a.n : a.login < b.login ? -1 : a.login > b.login ? 1 : 0));
  return rows.map((r) => `${r.n}\t${r.login}`);
}

/**
 * The awk of jig_reviewers_candidates: from the assignable list and the history, one `<login>\t<name>\t<reviews>` line
 * per candidate — the reviewers of the history the repository may still ask, or else everyone it may ask.
 */
export function mergeCandidates(assignable: string, history: string, self: string): string[] {
  const name = new Map<string, string>();
  const order: string[] = [];
  for (const line of assignable.split("\n")) {
    if (line === "") continue;
    const [login = "", nm = ""] = line.split("\t");
    if (login === self) continue;
    name.set(login, nm);
    order.push(login);
  }
  const lines: string[] = [];
  for (const h of history.split("\n")) {
    if (h === "") continue;
    const [count = "", login = ""] = h.split("\t");
    if (!name.has(login) || /\[bot\]$/.test(login)) continue;
    lines.push(`${login}\t${name.get(login) as string}\t${count}`);
  }
  if (lines.length > 0) return lines;
  return order.map((l) => `${l}\t${name.get(l) as string}\t`);
}

/** What `jig pr reviewers` reads: the account, where the candidates came from, and one line per candidate. */
export interface Candidates {
  source: "history" | "assignable";
  self: string;
  lines: string;
}

/** The forge as `jig_reviewers_*` asks it: one `Forge` per command, like the process globals of bash. */
export class Reviewers {
  readonly forge: Forge;
  private readonly ctx: JigCtx;
  private readonly cwd: string;
  /** `forge`: the command's own, when it has one already (`jig task ship`), so that the account is resolved once. */
  constructor(ctx: JigCtx, cwd: string, sink: (t: string) => void, forge?: Forge) {
    this.ctx = ctx;
    this.cwd = cwd;
    this.forge = forge ?? new Forge(ctx, { at: undefined }, sink);
  }

  /** `_rv_kind`: github or gitlab; throws ForgeUnasked with why otherwise. */
  private async kind(): Promise<"github" | "gitlab"> {
    const k = await this.forge.forgeKind();
    if (k === "none") throw new ForgeUnasked(await this.forge.noneWhy());
    return k;
  }

  /**
   * `_rv_run <out-var> <command>...`: a forge call's stdout, carriage returns dropped; ForgeUnasked with its first line
   * on stderr when it failed.
   */
  private async run(call: () => Promise<NetResult>): Promise<string> {
    const r = await call();
    if (r.code !== 0) {
      let why = "";
      for (const l of r.stderr.split("\n")) {
        if (/[^ \t]/.test(l)) {
          why = l;
          break;
        }
      }
      throw new ForgeUnasked(why !== "" ? why : `jig_net exited ${r.code} with no message`);
    }
    return r.stdout.replace(/\n+$/, "").replace(/\r/g, "").replace(/\n+$/, "");
  }

  private glab(args: readonly string[]): Promise<NetResult> {
    return net(this.ctx, this.forge.deadline, "glab", args, { cwd: this.cwd });
  }

  /** `jig_reviewers_self`: the login this clone asks the forge as: the author of the pull request a ship opens. */
  async self(): Promise<string> {
    const kind = await this.kind();
    let out: string;
    if (kind === "github") out = await this.run(() => this.forge.gh(["api", "user", "--jq", ".login"], true));
    else {
      out = await this.run(() => this.glab(["api", "user"]));
      const flat = out.replace(/[ \n]/g, "");
      const m = /^[^}]*"username":"([^"]*)"/.exec(flat);
      out = m === null ? "" : (m[1] as string);
    }
    out = out.split("\n")[0] as string;
    if (out === "") throw new ForgeUnasked("the forge named no account");
    return out;
  }

  /** `jig_reviewers_assignable`: `<login>\t<name>` per person the repository may ask to review. */
  async assignable(): Promise<string> {
    const kind = await this.kind();
    if (kind === "github") {
      return this.run(() =>
        this.forge.gh(
          ["api", "graphql", "--paginate", "-f", `query=${RV_GH_ASSIGNABLE}`, "-F", "owner={owner}", "-F", "name={repo}", "--jq", '.data.repository.assignableUsers.nodes[] | "\\(.login)\\t\\(if .name then .name else "" end)"'],
          true,
        ),
      );
    }
    const out = await this.run(() => this.glab(["api", "--paginate", "--output", "ndjson", "projects/:id/members/all?per_page=100"]));
    return gitlabMembers(out).join("\n");
  }

  /** `jig_reviewers_history <base>`: `<count>\t<login>` per person who reviewed one of the last merged pull requests into <base>. */
  async history(base: string): Promise<string> {
    const kind = await this.kind();
    let out: string;
    if (kind === "github") {
      out = await this.run(() =>
        this.forge.gh(
          ["pr", "list", "--base", base, "--state", "merged", "--limit", String(REVIEWERS_HISTORY), "--json", "author,reviews", "--jq", ".[] | .author.login as $a | [.reviews[]?.author.login | select(. != null and . != $a)] | unique | .[]"],
          true,
        ),
      );
    } else {
      const raw = await this.run(() => this.glab(["api", "--output", "ndjson", `projects/:id/merge_requests?state=merged&per_page=${REVIEWERS_HISTORY}&target_branch=${rvUrlencode(base)}`]));
      const names: string[] = [];
      for (const l of raw.replace(/ /g, "").split("\n")) {
        if (l === "") continue;
        const am = /.*"author":\{[^}]*"username":"([^"]*)".*/.exec(l);
        const author = am === null ? "" : (am[1] as string);
        const seen = new Set<string>();
        for (const r of prUsernames(l, "reviewers")) if (r !== author) seen.add(r);
        names.push(...[...seen].sort());
      }
      out = names.join("\n");
    }
    return historyCounts(out).join("\n");
  }

  /**
   * `jig_reviewers_resolve <who> <value> [<self>]`: the login <value> names — an exact login, else the one login or name
   * of a person the repository may ask that holds it. Refuses a team, nobody and several matches (`reviewer-unknown`),
   * and a forge that could not be asked (`forge-unavailable`).
   */
  async resolve(who: string, value: string, self: string): Promise<string> {
    const q = value.replace(/^@/, "");
    if (q === "") throw new JigError("reviewer-unknown", `${who}: --reviewer needs a login or a name`);
    if (q.includes("/")) throw new JigError("reviewer-unknown", `${who}: --reviewer ${q}: a team is not asked for a review, only people: name each of them`);
    let all: string;
    try {
      all = await this.assignable();
    } catch (e) {
      if (!(e instanceof ForgeUnasked)) throw e;
      throw new JigError("forge-unavailable", `${who}: --reviewer ${q}: the forge could not be asked who it may be: ${e.message}`);
    }
    const lq = q.toLowerCase();
    let exact = "";
    const some: Array<[string, string]> = [];
    for (const line of all.split("\n")) {
      if (line === "") continue;
      const f = line.split("\t");
      const login = f[0] ?? "";
      const name = f[1] ?? "";
      if (login.toLowerCase() === lq) exact = login;
      else if (login !== self && (login.toLowerCase().includes(lq) || name.toLowerCase().includes(lq))) some.push([login, name]);
    }
    let login: string;
    if (exact !== "") login = exact;
    else if (some.length === 0) throw new JigError("reviewer-unknown", `${who}: --reviewer ${q}: nobody this repository may ask for a review matches it; give the login`);
    else if (some.length > 1) {
      const names = some.map(([l, n]) => `${l}${n !== "" ? ` (${n})` : ""}`).join(", ");
      throw new JigError("reviewer-unknown", `${who}: --reviewer ${q} matches several people: ${names}; name one of them by login`);
    } else login = (some[0] as [string, string])[0];
    if (/[^A-Za-z0-9._-]/.test(login)) throw new JigError("forge-unavailable", `${who}: --reviewer ${q}: the forge answered '${login}', which is no login`);
    return login;
  }

  /** `jig_reviewers_candidates <base>`. */
  async candidates(base: string): Promise<Candidates> {
    const self = await this.self();
    const assignable = await this.assignable();
    const history = await this.history(base);
    const lines = mergeCandidates(assignable, history, self).join("\n");
    return { source: /\t[\s\S]*[0-9]$/.test(lines) ? "history" : "assignable", self, lines };
  }
}

/** `_pr_reviewers_main`: the text or the JSON this command prints; refuses by throwing. */
async function reviewersMain(project: LooseProject, args: readonly string[], json: boolean, io: Output): Promise<string> {
  let base = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--json") i++;
    else if (a === "--base") {
      const v = args[i + 1] ?? "";
      if (v === "" || v.startsWith("-")) throw new JigError("usage", "pr reviewers: --base requires a value");
      base = v;
      i += 2;
    } else throw new JigError("usage", `pr reviewers: unknown argument: ${a}; ${PR_USAGE}`);
  }
  if (project.root === undefined) throw new JigError("not-a-repository", "not inside a git repository");
  const ctx: JigCtx = { ...project.base, root: project.root, keys: project.keys, lib: project.lib };
  const env: PrEnv = {
    base: { ...project.base, root: project.root },
    keys: project.keys,
    lib: project.lib,
    deadline: { at: undefined },
    out: (t) => io.out(t),
    err: (t) => io.err(t),
  };
  refuseInsideReviewTree(env);
  if (base === "") base = (await stagingInUse(ctx)) ?? cfg(ctx, ctx.keys, "git.base_branch", "main");
  const rv = new Reviewers(ctx, project.base.root, (t) => io.err(t));
  let kind = "";
  try {
    kind = await rv.forge.forgeKind();
  } catch {
    kind = "";
  }
  if (kind === "github") await rv.forge.ghPrepare("pr reviewers");
  let c: Candidates;
  try {
    c = await rv.candidates(base);
  } catch (e) {
    if (e instanceof ForgeUnasked) throw new JigError("forge-unavailable", `pr reviewers: the forge could not be asked: ${e.message}`);
    throw e;
  }
  const lines = c.lines.split("\n").filter((l) => l !== "");
  if (json) {
    const items = lines.map((line) => {
      const f = reviewerFields(line);
      return `{"login":${jsonQuote(f.login)},"name":${jsonStrOrNull(f.name)},"reviews":${jsonIntOrNull(f.count)}}`;
    });
    return `{"base":${jsonQuote(base)},"source":${jsonQuote(c.source)},"author":${jsonQuote(c.self)},"candidates":[${items.join(",")}]}\n`;
  }
  if (c.lines === "") return `nobody this repository may ask for a review, besides ${c.self}\n`;
  let o = c.source === "history" ? `reviewers of the last merged pull requests into ${base}, most frequent first:\n` : `nobody reviewed the last merged pull requests into ${base}; everyone this repository may ask:\n`;
  for (const line of lines) {
    const f = reviewerFields(line);
    o += `  ${f.login}`;
    if (f.name !== "") o += ` (${f.name})`;
    if (f.count !== "") o += ` — ${f.count} review(s)`;
    o += "\n";
  }
  o += "request them with: jig task ship <id> --reviewer <login or name> (repeat for each)\n";
  return o;
}

/**
 * `jig pr reviewers [--base <branch>] [--json]` (_pr_reviewers): runs its own checks — with `--json` every refusal is
 * the envelope's (json_run) — and returns the exit status.
 */
export async function prReviewers(project: LooseProject, args: readonly string[], io: Output): Promise<number> {
  const json = args.includes("--json");
  if (!json) {
    io.out(await reviewersMain(project, args, false, io));
    return 0;
  }
  // `json_run`: the revision is read before the data, never after.
  const revision = await revisionAt(project.base, project.base.root);
  const at = nowUtc(project.base.clock);
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  let data = "";
  let failure: { code: string; message: string } | undefined;
  try {
    data = (await reviewersMain(project, args, true, io)).replace(/\n+$/, "");
  } catch (e) {
    const err = e instanceof JigError ? e : die(e instanceof Error ? e.message : String(e));
    io.err(`jig: error: ${err.message}\n`);
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  if (failure === undefined) {
    if (data !== "") {
      io.out(`${head}"data":${data}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}
