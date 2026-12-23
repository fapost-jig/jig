// The reviews of a closed task's pull request, read from the forge in the moment housekeeping moves the task's workspace to the
// trash and kept in the workspace (`external-review`, core/metrics/external-review.ts) for the row `recordTask` writes next. Only
// reads: GitHub is asked by four REST GETs (no field, no input, no method: core/exec.ts `forgeRead` takes any of those for a write,
// which would forget what the run remembers of the forge and git), GitLab by two `glab api` GETs. The repository or project asked is
// the one the pull request's address names, on the address's host, which must be origin's where the two can be compared
// (`addressRefusal`). The account is the clone's own, through `Forge`. Nothing here throws, and what the forge does not give is a
// reason in the file, not a failed housekeeping run.

import type { JigCtx } from "../context.ts";
import { firstLine, forgeByName } from "../forge/forge.ts";
import type { Forge } from "../forge/forge.ts";
import type { NetResult } from "../forge/net.ts";
import { externalReviewOf, githubFacts, gitlabFacts, keepExternalReview } from "../metrics/external-review.ts";
import type { ReviewFacts } from "../metrics/external-review.ts";
import { stateGet, workspaceDir } from "../task/read.ts";
import type { ForgeWorld } from "./forgefacts.ts";

/** The reason a call gave no answer: the first line it said on stderr, else on stdout. */
export const unanswered = (r: NetResult): { unavailable: string } => ({ unavailable: `the forge did not answer: ${firstLine(r.stderr) || firstLine(r.stdout)}`.trimEnd() });

/** The REST path of the repository of the GitHub pull request at `url` (`repos/<owner>/<repo>`) and its number, or undefined. */
export function githubPullAddress(url: string): { base: string; number: string } | undefined {
  const m = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/([0-9]+)/.exec(url);
  return m === null ? undefined : { base: `repos/${m[1]}/${m[2]}`, number: m[3] as string };
}

/** The host of an https address, lowercase and with no user or port; undefined when it is not one. */
export function urlHost(url: string): string | undefined {
  const m = /^https?:\/\/(?:[^/?#]*@)?([^/?#:]+)/i.exec(url);
  return m === null ? undefined : (m[1] as string).toLowerCase();
}

/** The hosts a forge gives SSH on port 443, which are the forge itself. */
const SSH_ENDPOINTS: Readonly<Record<string, string>> = { "ssh.github.com": "github.com", "altssh.gitlab.com": "gitlab.com" };
const forgeHost = (host: string): string => SSH_ENDPOINTS[host.toLowerCase()] ?? host.toLowerCase();

/** The host origin's URL names (https, `ssh://` or `[user@]host:path`) and whether it is SSH; undefined for a path or no URL. */
export function originHost(url: string): { host: string; ssh: boolean } | undefined {
  const web = urlHost(url);
  if (web !== undefined) return { host: forgeHost(web), ssh: false };
  // A host of one letter is a Windows drive, and a path with a slash before the first colon is a local path.
  const m = /^ssh:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url) ?? (url.includes("://") ? null : /^(?:[^@/:]*@)?([^/:]{2,}):/.exec(url));
  return m === null ? undefined : { host: forgeHost(m[1] as string), ssh: true };
}

/** The repository path origin's URL names, with no leading or trailing slash and no `.git`; "" when it names none. */
export function originPath(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.*)$/i.exec(url) ?? (url.includes("://") ? null : /^(?:[^@/:]*@)?[^/:]{2,}:(.*)$/.exec(url));
  return m === null ? "" : (m[1] as string).replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
}

/**
 * The project and the number of the GitLab merge request at `url`, or undefined. The project is origin's (`:id`, which glab fills
 * in, also on a GitLab served under a path of its host) when the address's path is origin's, else the address's own path,
 * URL-encoded: a merge request of another project, a fork whose path ends with origin's included, is read there, never as origin's
 * of the same number.
 */
export function gitlabMergeAddress(url: string, origin = ""): { project: string; iid: string } | undefined {
  const m = /^https?:\/\/[^/]+\/(.+?)(?:\/-)?\/merge_requests\/([0-9]+)(?:[/?#]|$)/.exec(url);
  if (m === null) return undefined;
  const path = m[1] as string;
  const own = originPath(origin);
  const project = own !== "" && path === own ? ":id" : encodeURIComponent(path);
  return { project, iid: m[2] as string };
}

/**
 * Why the pull request at `prUrl` is not asked about on this clone's forge `kind`, or null. Its address may name another forge;
 * else its host must be origin's. A self-hosted forge's address names no forge, and an SSH origin may name a host of its own, an
 * alias (`alias` is what it reaches) or not, so there the address naming the forge is enough, as it is with no origin to compare.
 */
export function addressRefusal(prUrl: string, kind: "github" | "gitlab", origin: string, alias = ""): string | null {
  const on = forgeByName(prUrl);
  const elsewhere = `the pull request is on ${on}, not on this clone's forge ${kind}`;
  if (on !== "none" && on !== kind) return elsewhere;
  const pr = urlHost(prUrl);
  const from = originHost(origin);
  if (pr === undefined || from === undefined) return on === kind ? null : elsewhere;
  if (from.host === pr || (from.ssh && (forgeHost(alias) === pr || on === kind))) return null;
  return `the pull request is on ${pr}, not on origin's host ${from.host}`;
}

/** The arguments of a REST read on `host`: `gh api` asks github.com unless it is told another. */
export const ghApi = (host: string, path: string): string[] => (host === "github.com" ? ["api", path] : ["api", "--hostname", host, path]);

/** GitHub's reviews of the pull request on `host` at `url`: facts, or why not. */
async function githubReading(forge: Forge, host: string, url: string): Promise<ReviewFacts | { why: string }> {
  const at = githubPullAddress(url);
  if (at === undefined) return { why: `the pull request address is not one Jig reads: ${url}` };
  const base = at.base;
  const n = at.number;
  const answers: string[] = [];
  for (const path of [`${base}/pulls/${n}`, `${base}/pulls/${n}/reviews?per_page=100`, `${base}/pulls/${n}/comments?per_page=100`, `${base}/issues/${n}/events?per_page=100`]) {
    const r = await forge.gh(ghApi(host, path), false);
    if (r.code !== 0) return { why: unanswered(r).unavailable };
    answers.push(r.stdout);
  }
  return githubFacts(answers[0] as string, answers[1] as string, answers[2] as string, answers[3] as string);
}

/** GitLab's notes of the merge request at `url`: facts, or why not. */
async function gitlabReading(forge: Forge, url: string, origin: string): Promise<ReviewFacts | { why: string }> {
  const at = gitlabMergeAddress(url, origin);
  if (at === undefined) return { why: `the merge request address is not one Jig reads: ${url}` };
  const request = `projects/${at.project}/merge_requests/${at.iid}`;
  const mr = await forge.glab(["api", request]);
  if (mr.code !== 0) return { why: unanswered(mr).unavailable };
  const notes = await forge.glab(["api", "--paginate", "--output", "ndjson", `${request}/notes?sort=asc&order_by=created_at&per_page=100`]);
  if (notes.code !== 0) return { why: unanswered(notes).unavailable };
  return gitlabFacts(mr.stdout, notes.stdout);
}

/**
 * What a reader of a closed task's pull request starts from, the same for the reviews and for the CI runs: nothing when the task
 * has no pull request, the reason the forge cannot be asked (no forge, or the pull request is on another one or another host), or
 * the address and its host, origin's URL, the workspace and the forge's name to ask it by.
 */
export async function pullRequestGuard(ctx: JigCtx, forge: Forge, fw: ForgeWorld, tid: string): Promise<undefined | { unavailable: string } | { prUrl: string; host: string; origin: string; dir: string; kind: "github" | "gitlab" }> {
  const prUrl = stateGet(ctx, tid, "pr_url");
  if (prUrl === "") return undefined;
  const dir = workspaceDir(ctx, tid);
  if (fw.kind !== "github" && fw.kind !== "gitlab") {
    return { unavailable: fw.failed !== undefined ? "the forge did not answer housekeeping's list of pull requests" : await forge.noneWhy() };
  }
  const origin = await forge.originUrl();
  let why = addressRefusal(prUrl, fw.kind, origin);
  // `ssh -G` is asked only when the host origin names is not the pull request's.
  if (why !== null && originHost(origin)?.ssh === true) why = addressRefusal(prUrl, fw.kind, origin, await forge.sshAlias(origin));
  if (why !== null) return { unavailable: why };
  return { prUrl, host: urlHost(prUrl) ?? "github.com", origin, dir, kind: fw.kind };
}

/** The reason a call that threw gave no answer, as a reading keeps it: the first line of what it said. */
export const rejected = (e: unknown): { unavailable: string } => ({ unavailable: `the forge did not answer: ${e instanceof Error ? e.message : String(e)}`.split("\n")[0] as string });

/**
 * Reads the reviews of the task's pull request and keeps them in its workspace: the field, or the reason there is none. A task with
 * no pull request gets no file. Called for a task housekeeping is about to move to the trash, never in a dry run; never throws.
 */
export async function captureExternalReview(ctx: JigCtx, forge: Forge, fw: ForgeWorld, tid: string): Promise<void> {
  try {
    const guard = await pullRequestGuard(ctx, forge, fw, tid);
    if (guard === undefined) return;
    if ("unavailable" in guard) {
      keepExternalReview(workspaceDir(ctx, tid), guard);
      return;
    }
    const facts = guard.kind === "github" ? await githubReading(forge, guard.host, guard.prUrl) : await gitlabReading(forge, guard.prUrl, guard.origin);
    keepExternalReview(guard.dir, "why" in facts ? { unavailable: facts.why } : externalReviewOf(facts).value);
  } catch (e) {
    // The call may reject (a missing program, a refused call): that is the forge not answering.
    try {
      keepExternalReview(workspaceDir(ctx, tid), rejected(e));
    } catch {
      // The record is not what housekeeping is for.
    }
  }
}
