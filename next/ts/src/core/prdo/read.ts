// What a person's actions on a task's pull request read from the forge (scripts/lib/prdo.sh, "reading the forge", and the
// review reader of common.sh, jig_pr_approval_v): the pull request as the forge says it now, its checks, the rules of
// its base branch and its review. Each call keeps its arguments byte for byte as bash gives them, `--jq` filters
// included: a stub of gh or glab in the tests answers by them.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { Forge, errorLine, glabPipeline } from "../forge/forge.ts";
import type { NetResult } from "../forge/net.ts";
import { prUsernames } from "../pr/reviewers.ts";

/** The forge call failed: `why` is the first line of what it said (`_PRDO_WHY`). */
export class ForgeFailed extends Error {}

/** What `_prdo_view` leaves: the pull request as the forge says it now. */
export interface PrView {
  /** open | merged | closed */
  readonly state: string;
  /** true | false, as the forge said it */
  readonly draft: string;
  readonly base: string;
  readonly head: string;
  /** clean | conflict | unknown */
  readonly mergeable: string;
  /** The forge's own word for the merge state. */
  readonly mstate: string;
  /** GitLab: the id of the head commit's pipeline; "" when the pipeline is another commit's or there is none. */
  readonly pipeline: string;
  /** GitLab: CI of the head commit, from its pipeline. GitHub's checks are asked for apart. */
  readonly ci?: "green" | "red" | "pending" | "none";
}

/** `_jig_ship_glab_mr <url>`: the merge request's iid, or "". */
export function glabMr(url: string): string {
  const at = url.indexOf("/merge_requests/");
  let iid = at < 0 ? url : url.slice(url.lastIndexOf("/merge_requests/") + "/merge_requests/".length);
  const cut = iid.search(/[/?#]/);
  if (cut >= 0) iid = iid.slice(0, cut);
  return /^[0-9]+$/.test(iid) ? iid : "";
}

/**
 * `_prdo_run <out-var> <command>...`: a forge call's stdout, carriage returns dropped and trailing newlines taken off;
 * ForgeFailed with the first line of its error when it failed.
 */
export async function prdoRun(call: () => Promise<NetResult>): Promise<string> {
  const r = await call();
  if (r.code !== 0) {
    const why = errorLine(r.stderr);
    throw new ForgeFailed(why !== "" ? why : `jig_net exited ${r.code} with no message`);
  }
  return r.stdout.replace(/\n+$/, "").replace(/\r/g, "").replace(/\n+$/, "");
}

/**
 * `_prdo_json_fields <keys> <json>`: the top-level <keys> of the JSON object <json>, one line of their values; of each
 * object of a JSON array, one line each. A value that is absent, null or empty reads `-`; a nested object or array reads
 * `-`. The awk's walk, character for character: strings skipped, so a key of a nested object never answers for a
 * top-level one, and a text that is no JSON gives what the awk gives, never an exception.
 */
export function jsonFields(keys: readonly string[], json: string): string[][] {
  // awk reads the text line by line and keeps each with its newline.
  const lines = json === "" ? [] : json.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const S = lines.map((l) => `${l}\n`).join("");
  const N = S.length;
  // 1-based, as awk's substr; past the end is "".
  const at = (k: number): string => (k >= 1 && k <= N ? (S[k - 1] as string) : "");
  const sub = (a: number, len: number): string => {
    if (len <= 0) return "";
    const from = Math.max(a, 1);
    const to = a + len - 1;
    if (to < from) return "";
    return S.slice(from - 1, Math.min(to, N));
  };
  const strend = (k0: number): number => {
    let k = k0 + 1;
    while (k <= N) {
      const d = at(k);
      if (d === "\\") {
        k += 2;
        continue;
      }
      if (d === '"') return k;
      k++;
    }
    return N;
  };
  const unq = (a: number, b: number): string => sub(a + 1, b - a - 1).replaceAll('\\"', '"').replaceAll("\\/", "/").replaceAll("\\\\", "\\");
  const ws = (c: string): boolean => c === " " || c === "\t" || c === "\r" || c === "\n";
  const field = (a: number, b: number, key: string): string => {
    let depth = 0;
    let i = a;
    while (i <= b) {
      const c = at(i);
      if (c === '"') {
        const j = strend(i);
        if (depth === 1) {
          let k = j + 1;
          while (k <= b && ws(at(k))) k++;
          if (at(k) === ":" && unq(i, j) === key) {
            k++;
            while (k <= b && ws(at(k))) k++;
            const v = at(k);
            if (v === '"') return unq(k, strend(k));
            if (v === "{" || v === "[") return "";
            let m = k;
            while (m <= b && !/[\],} \t\r\n]/.test(at(m))) m++;
            const val = sub(k, m - k);
            return val === "null" ? "" : val;
          }
        }
        i = j + 1;
        continue;
      }
      if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") depth--;
      i++;
    }
    return "";
  };
  const out: string[][] = [];
  const emit = (a: number, b: number): void => {
    out.push(keys.map((key) => {
      const v = field(a, b, key);
      return v === "" ? "-" : v;
    }));
  };
  let i = 1;
  while (i <= N && ws(at(i))) i++;
  if (at(i) === "{") {
    emit(i, N);
    return out;
  }
  if (at(i) !== "[") return out;
  let depth = 0;
  let start = 0;
  while (i <= N) {
    const c = at(i);
    if (c === '"') {
      i = strend(i) + 1;
      continue;
    }
    if (c === "{") {
      if (depth === 1) start = i;
      depth++;
    } else if (c === "[") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 1 && start !== 0) {
        emit(start, i);
        start = 0;
      }
    } else if (c === "]") depth--;
    i++;
  }
  return out;
}

/** `IFS=<sep> read -r a b ...` of one line into `n` names: the last takes the rest; IFS whitespace runs collapse. */
export function readFields(line: string, sep: "|" | "\t", n: number): string[] {
  if (sep === "|") {
    const parts = line.split("|");
    const head = parts.slice(0, n - 1);
    const rest = parts.slice(n - 1).join("|");
    while (head.length < n - 1) head.push("");
    return [...head, parts.length >= n ? rest : ""].slice(0, n);
  }
  // A tab is IFS whitespace: leading and trailing tabs go, and a run of them splits once.
  const s = line.replace(/^\t+/, "");
  const out: string[] = [];
  let rest = s;
  for (let k = 0; k < n - 1; k++) {
    const t = rest.indexOf("\t");
    if (t < 0) {
      out.push(rest);
      rest = "";
      continue;
    }
    out.push(rest.slice(0, t));
    rest = rest.slice(t).replace(/^\t+/, "");
  }
  out.push(rest.replace(/\t+$/, ""));
  return out;
}

/**
 * The forge as prdo.sh asks it: which one this clone uses, the GitHub account resolved once (`_prdo_forge`), and the
 * readers. One per command, like the process globals of bash.
 */
export class PrdoForge {
  readonly forge: Forge;
  kind: "github" | "gitlab" | "none" = "none";

  /** A forge already made (a landing's, whose GitHub account is resolved) is asked through; else a new one. */
  constructor(ctx: JigCtx, warn: (t: string) => void, forge?: Forge) {
    this.forge = forge ?? new Forge(ctx, { at: undefined }, warn);
  }

  /** `_prdo_forge <who>`: the forge into `kind`, after naming the GitHub account; a `forge-unavailable` refusal when there is none. */
  async prepare(who: string): Promise<void> {
    this.kind = await this.forge.forgeKind();
    if (this.kind === "github") {
      if (!(await this.forge.ghResolve())) throw new JigError("forge-unavailable", `${who}: ${this.forge.ghWhy}`);
    } else if (this.kind !== "gitlab") throw new JigError("forge-unavailable", `${who}: the forge cannot be asked: ${await this.forge.noneWhy()}`);
  }

  /** `_prdo_view <kind> <url>`: the pull request read once, or ForgeFailed with why. */
  async view(url: string): Promise<PrView> {
    if (this.kind === "github") {
      let out = await prdoRun(() =>
        this.forge.gh(["pr", "view", url, "--json", "state,isDraft,baseRefName,headRefOid,mergeable,mergeStateStatus", "--jq", '"\\(.state)|\\(.isDraft)|\\(.baseRefName)|\\(.headRefOid)|\\(.mergeable)|\\(.mergeStateStatus)"'], false),
      );
      out = out.split("\n")[0] as string;
      const [state = "", draft = "", base = "", head = "", ms = "", conflicts = ""] = readFields(out, "|", 6);
      const st = state.toLowerCase();
      if (st !== "open" && st !== "merged" && st !== "closed") throw new ForgeFailed(`gh answered '${state !== "" ? state : "nothing"}', which is no pull request state`);
      return {
        state: st,
        draft,
        base,
        head,
        mergeable: ms === "MERGEABLE" ? "clean" : ms === "CONFLICTING" ? "conflict" : "unknown",
        mstate: conflicts.toLowerCase(),
        pipeline: "",
      };
    }
    const iid = glabMr(url);
    if (iid === "") throw new ForgeFailed(`no merge request number in ${url}`);
    const out = await prdoRun(() => this.forge.glab(["mr", "view", iid, "--output", "json"]));
    const row = jsonFields(["state", "draft", "work_in_progress", "target_branch", "sha", "detailed_merge_status", "has_conflicts"], out)[0];
    const [state = "", draft = "", wip = "", base0 = "", head0 = "", ms0 = "", conflicts = ""] = readFields((row ?? []).join("\t"), "\t", 7);
    let st: string;
    if (state === "opened" || state === "open") st = "open";
    else if (state === "merged") st = "merged";
    else if (state === "closed" || state === "locked") st = "closed";
    else throw new ForgeFailed(`glab answered '${state !== "" ? state : "-"}', which is no merge request state`);
    const base = base0 === "-" ? "" : base0;
    const head = head0 === "-" ? "" : head0;
    const ms = ms0 === "-" ? "" : ms0;
    let mergeable: string;
    if (conflicts === "true") mergeable = "conflict";
    // `conflict` with no conflict behind it is GitLab's first second after a push.
    else if (ms === "conflict" || ms === "checking" || ms === "unchecked" || ms === "preparing" || ms === "approvals_syncing") mergeable = "unknown";
    else if (conflicts === "false") mergeable = "clean";
    else mergeable = "unknown";
    const flat = out.replace(/\n/g, " ");
    const pipe = /.*"head_pipeline":[ \t\r\f\v]*\{[ \t\r\f\v]*"id":[ \t\r\f\v]*([0-9]+)/.exec(flat);
    const ci = glabPipeline(out, head);
    const checked = /"head_pipeline":\s*\{[^}]*"sha":\s*"([^"]*)"/.exec(flat)?.[1];
    return {
      state: st,
      draft: draft === "true" || wip === "true" ? "true" : "false",
      base,
      head,
      mergeable,
      mstate: ms,
      pipeline: pipe === null || checked !== head ? "" : (pipe[1] as string),
      ci,
    };
  }

  /**
   * `_prdo_checks <kind> <url> <pipeline>`: one `[name, bucket, link, started, completed]` per check (`-` for what is
   * not there): GitHub's checks, GitLab's jobs of the head pipeline. A forge that cannot say has none.
   */
  async checks(url: string, pipeline: string): Promise<string[][]> {
    const rows: string[][] = [];
    if (this.kind === "github") {
      const r = await this.forge.gh(
        ["pr", "checks", url, "--json", "name,bucket,link,startedAt,completedAt", "--jq", 'def d: if . == null or . == "" then "-" else . end; .[] | [(.name|d),(.bucket|d),(.link|d),(.startedAt|d),(.completedAt|d)] | @tsv'],
        false,
      );
      // gh exits 8 while a check is pending: its output stands all the same.
      const out = r.stdout.replace(/\n+$/, "").replace(/\r/g, "");
      for (const line of out.split("\n")) rows.push(readFields(line, "\t", 5));
      return rows;
    }
    if (pipeline === "") return rows;
    const r = await this.forge.glab(["api", `projects/:id/pipelines/${pipeline}/jobs?per_page=100`]);
    if (r.code !== 0) return rows;
    const jobs = r.stdout.replace(/\n+$/, "");
    for (const f of jsonFields(["name", "status", "web_url", "started_at", "finished_at"], jobs)) {
      const [name = "", status = "", link = "", started = "", finished = ""] = readFields(f.join("\t"), "\t", 5);
      if (name === "") continue;
      let bucket: string;
      if (status === "success") bucket = "pass";
      else if (status === "failed") bucket = "fail";
      else if (status === "canceled" || status === "canceling") bucket = "cancel";
      else if (status === "skipped" || status === "manual") bucket = "skipping";
      else bucket = "pending";
      rows.push([name, bucket, link, started, finished]);
    }
    return rows;
  }

  /**
   * `_prdo_protection <kind> <url> <base>`: the rules of the base branch as the forge reports them — the approvals (a
   * number or empty) and, on GitHub, the required checks (comma-separated); undefined when it would not say.
   */
  async protection(url: string, base: string): Promise<{ approvals: string; checks: string } | undefined> {
    if (this.kind === "github") {
      const enc = base.replaceAll("/", "%2F");
      const r = await this.forge.gh(
        [
          "api",
          `repos/{owner}/{repo}/rules/branches/${enc}`,
          "--jq",
          '"\\([.[] | select(.type == "pull_request") | .parameters.required_approving_review_count] | max | if . == null then 0 else . end)|\\([.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[]?.context] | unique | join(","))"',
        ],
        false,
      );
      if (r.code !== 0) return undefined;
      const out = (r.stdout.replace(/\n+$/, "").split("\n")[0] as string).replace(/\r/g, "");
      const bar = out.indexOf("|");
      return bar < 0 ? { approvals: out, checks: out } : { approvals: out.slice(0, bar), checks: out.slice(bar + 1) };
    }
    const iid = glabMr(url);
    if (iid === "") return undefined;
    // `| tr -d ' \n\r'`: the pipeline's status is tr's, so a failed call reads as an empty answer.
    const r = await this.forge.glab(["api", `projects/:id/merge_requests/${iid}/approvals`]);
    const out = r.stdout.replace(/[ \n\r]/g, "");
    const m = /.*"approvals_required":([0-9]+)/.exec(out);
    if (m === null) return undefined;
    return { approvals: m[1] as string, checks: "" };
  }

  /**
   * `jig_pr_approval_v <state> <pending> <url>`: approved, changes, waiting, none or unknown, and who is waited for
   * (only when waiting). The forge is asked which one it is again, as bash does.
   */
  async approval(url: string): Promise<{ state: string; pending: string[] }> {
    let s = "unknown";
    let p: string[] = [];
    if (url !== "") {
      const kind = await this.forge.forgeKind();
      if (kind === "github") {
        const r = await this.forge.gh(
          [
            "pr",
            "view",
            url,
            "--json",
            "reviewDecision,latestReviews,reviewRequests",
            "--jq",
            '"\\(.reviewDecision | if . == null then "" else . end)|\\([.latestReviews[]?.state] | join(","))|\\([.reviewRequests[]? | (if .login then .login elif .slug then .slug else .name end) | select(. != null)] | join(","))"',
          ],
          false,
        );
        if (r.code === 0) {
          let out = r.stdout.replace(/\n+$/, "").split("\n")[0] as string;
          if (out.endsWith("\r")) out = out.slice(0, -1);
          const bar = out.indexOf("|");
          const dec = bar < 0 ? out : out.slice(0, bar);
          const rest = bar < 0 ? out : out.slice(bar + 1);
          const bar2 = rest.indexOf("|");
          const reviews = bar2 < 0 ? rest : rest.slice(0, bar2);
          const pending = rest === reviews ? "" : rest.slice(bar2 + 1);
          s = approvalGithub(dec, reviews, pending);
          p = pending === "" ? [] : pending.split(",");
        }
      } else if (kind === "gitlab") {
        const iid = glabMr(url);
        if (iid !== "") {
          const a = await this.forge.glab(["api", `projects/:id/merge_requests/${iid}/approvals`]);
          const out = a.stdout.replace(/[ \n\r]/g, "");
          if (out.includes('"approved_by":[')) {
            // `$(jig_net glab mr view ... | tr -d ' \n\r')`: tr's status, so a failed call reads as an empty answer.
            const v = await this.forge.glab(["mr", "view", iid, "--output", "json"]);
            {
              const rv = v.stdout.replace(/[ \n\r]/g, "");
              const by = prUsernames(out, "approved_by");
              const left = /.*"approvals_left":([0-9]+)/.exec(out)?.[1] ?? "";
              p = prUsernames(rv, "reviewers").filter((r) => !by.includes(r));
              s = out.includes('"approved_by":[]') ? "none" : "approved";
              if (p.length > 0) s = "waiting";
              else if (s === "approved" && Number(left === "" ? "0" : left) > 0) s = "waiting";
            }
          }
        }
      }
    }
    if (s !== "waiting") p = [];
    return { state: s, pending: p };
  }
}

/** `jig_pr_approval_github_v`: GitHub's word for one pull request, from its decision, latest reviews and requests. */
export function approvalGithub(dec: string, reviews: string, pending: string): string {
  if (!["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", "", "null"].includes(dec)) return "unknown";
  const has = (w: string): boolean => `,${reviews},`.includes(`,${w},`);
  if (dec === "CHANGES_REQUESTED" || has("CHANGES_REQUESTED")) return "changes";
  if (pending !== "") return "waiting";
  if (dec === "APPROVED") return "approved";
  if (dec === "REVIEW_REQUIRED") return "none";
  return has("APPROVED") ? "approved" : "none";
}
