// The reviews of a closed task's pull request, read from the forge in the moment housekeeping moves the task's workspace to the
// trash and kept in the workspace (`external-review`, core/metrics/external-review.ts) for the row `recordTask` writes next. Only
// reads: GitHub is asked by four REST GETs (no field, no input, no method: core/exec.ts `forgeRead` takes any of those for a write,
// which would forget what the run remembers of the forge and git), GitLab by two `glab api` GETs. The account is the clone's own,
// through `Forge`. Nothing here throws, and what the forge does not give is a reason in the file, not a failed housekeeping run.

import type { JigCtx } from "../context.ts";
import { firstLine, forgeByName, glabIid } from "../forge/forge.ts";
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

/** GitHub's reviews of the pull request at `url`: facts, or why not. */
async function githubReading(forge: Forge, url: string): Promise<ReviewFacts | { why: string }> {
  const at = githubPullAddress(url);
  if (at === undefined) return { why: `the pull request address is not one Jig reads: ${url}` };
  const base = at.base;
  const n = at.number;
  const answers: string[] = [];
  for (const path of [`${base}/pulls/${n}`, `${base}/pulls/${n}/reviews?per_page=100`, `${base}/pulls/${n}/comments?per_page=100`, `${base}/issues/${n}/events?per_page=100`]) {
    const r = await forge.gh(["api", path], false);
    if (r.code !== 0) return { why: unanswered(r).unavailable };
    answers.push(r.stdout);
  }
  return githubFacts(answers[0] as string, answers[1] as string, answers[2] as string, answers[3] as string);
}

/** GitLab's notes of the merge request at `url`: facts, or why not. */
async function gitlabReading(forge: Forge, url: string): Promise<ReviewFacts | { why: string }> {
  const iid = glabIid(url);
  if (iid === "") return { why: `the merge request address is not one Jig reads: ${url}` };
  const mr = await forge.glab(["api", `projects/:id/merge_requests/${iid}`]);
  if (mr.code !== 0) return { why: unanswered(mr).unavailable };
  const notes = await forge.glab(["api", "--paginate", "--output", "ndjson", `projects/:id/merge_requests/${iid}/notes?sort=asc&order_by=created_at&per_page=100`]);
  if (notes.code !== 0) return { why: unanswered(notes).unavailable };
  return gitlabFacts(mr.stdout, notes.stdout);
}

/**
 * What a reader of a closed task's pull request starts from, the same for the reviews and for the CI runs: nothing when the task
 * has no pull request, the reason the forge cannot be asked (no forge, or the pull request is on another one), or the address, the
 * workspace and the forge's name to ask it by.
 */
export async function pullRequestGuard(ctx: JigCtx, forge: Forge, fw: ForgeWorld, tid: string): Promise<undefined | { unavailable: string } | { prUrl: string; dir: string; kind: "github" | "gitlab" }> {
  const prUrl = stateGet(ctx, tid, "pr_url");
  if (prUrl === "") return undefined;
  const dir = workspaceDir(ctx, tid);
  if (fw.kind !== "github" && fw.kind !== "gitlab") {
    return { unavailable: fw.failed !== undefined ? "the forge did not answer housekeeping's list of pull requests" : await forge.noneWhy() };
  }
  const on = forgeByName(prUrl);
  if (on !== fw.kind) return { unavailable: `the pull request is on ${on}, not on this clone's forge ${fw.kind}` };
  return { prUrl, dir, kind: fw.kind };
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
    const facts = guard.kind === "github" ? await githubReading(forge, guard.prUrl) : await gitlabReading(forge, guard.prUrl);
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
