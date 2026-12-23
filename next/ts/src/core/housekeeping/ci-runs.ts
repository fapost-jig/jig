// The CI of a closed task's pull request, read from the forge in the moment housekeeping moves the task's workspace to the trash and
// kept in the workspace (`ci-runs`, core/metrics/ci-runs.ts) for the row `recordTask` writes next, beside the reviews
// (core/housekeeping/external-review.ts, whose guards it shares). Only reads: GitHub is asked by GETs of the pull request, of the
// runs of its branch (the `pull_request` event's and the `push` event's, and the pull request's commits when a push run was
// created before it was opened, to tell the ship's own from an earlier pull request's of the same branch) and of the jobs of each
// run, a page at a time; GitLab by `glab api` GETs of the merge request, its pipelines and their jobs, in the project the merge
// request's address names. The answers are parsed here, in TypeScript: no `--jq`, no field, no input and no method, because
// core/exec.ts `forgeRead` counts fields (`-f`, `-F`, `--field`, `--raw-field`), inputs (`--input`) and a method other than GET as writes, which would forget
// what the run remembers of the forge and git. Which runs are the pull request's is decided in core/metrics/ci-runs.ts from what the
// runs say and from the pull request's own times (GitHub empties the pull requests of a run once the pull request is closed). The
// account is the clone's own, through `Forge`. Nothing here throws, and what the forge does not give is a reason in the file, not a
// failed housekeeping run. The pull request and its CI are read apart: a list of runs the forge did not give leaves the pull
// request's times as they are.

import type { JigCtx } from "../context.ts";
import type { Forge } from "../forge/forge.ts";
import { JOB_PAGES, PAGE, beforeOpening, chooseRuns, ciOf, githubCiFacts, githubPullRequest, githubPushRuns, githubRuns, gitlabCiFacts, gitlabPipelines, gitlabPullRequest, jobsPage, keepCiRuns, pullCommits } from "../metrics/ci-runs.ts";
import type { CiFacts, CiReading, RunRef } from "../metrics/ci-runs.ts";
import { workspaceDir } from "../task/read.ts";
import type { ForgeWorld } from "./forgefacts.ts";
import { ghApi, githubPullAddress, gitlabMergeAddress, pullRequestGuard, rejected, unanswered } from "./external-review.ts";

type Unavailable = { unavailable: string };

/** The CI part of a reading from facts: the field and its windows, or why not. */
function ciPart(facts: CiFacts | { why: string }): Pick<CiReading, "ci" | "windows"> {
  if ("why" in facts) return { ci: { unavailable: facts.why }, windows: [] };
  const { value, windows } = ciOf(facts);
  return { ci: value, windows };
}

/** One run's jobs, a page at a time until the run's count is reached, a page is short or the pages Jig reads are used: the pages, or why not. */
async function githubJobPages(forge: Forge, host: string, base: string, run: RunRef): Promise<string[] | Unavailable> {
  const pages: string[] = [];
  let seen = 0;
  for (let k = 1; k <= JOB_PAGES; k++) {
    const r = await forge.gh(ghApi(host, `${base}/actions/runs/${run.id}/jobs?filter=all&per_page=${PAGE}&page=${k}`), false);
    if (r.code !== 0) return unanswered(r);
    pages.push(r.stdout);
    const page = jobsPage(r.stdout);
    if (page === undefined) break;
    seen += page.count;
    if (page.count < PAGE || (page.total !== null && seen >= page.total)) break;
  }
  return pages;
}

/** GitHub's pull request on `host` and the CI runs of its branch at `url`. */
async function githubReading(forge: Forge, host: string, url: string): Promise<CiReading | Unavailable> {
  const at = githubPullAddress(url);
  if (at === undefined) return { unavailable: `the pull request address is not one Jig reads: ${url}` };
  const get = (path: string) => forge.gh(ghApi(host, `${at.base}/${path}`), false);
  const pr = await get(`pulls/${at.number}`);
  if (pr.code !== 0) return unanswered(pr);
  const head = githubPullRequest(pr.stdout);
  if ("why" in head) return { unavailable: head.why };
  const noCi = (why: string): CiReading => ({ pull_request: head.pr, ...ciPart({ why }) });
  const branch = encodeURIComponent(head.ref);
  const listed = await get(`actions/runs?branch=${branch}&event=pull_request&per_page=${PAGE}`);
  if (listed.code !== 0) return noCi(unanswered(listed).unavailable);
  const asked = githubRuns(listed.stdout, at.number, head.repo, { opened: head.pr.opened, closed: head.closed });
  if ("why" in asked) return noCi(asked.why);
  // Another workflow may run on push only, so the branch's push runs are always read beside the others.
  const more = await get(`actions/runs?branch=${branch}&event=push&per_page=${PAGE}`);
  if (more.code !== 0) return noCi(unanswered(more).unavailable);
  const pushed = githubPushRuns(more.stdout, at.number, head.repo, head.closed);
  if ("why" in pushed) return noCi(pushed.why);
  // The push of `jig task ship` precedes the pull request, so such a run is told from an earlier pull request's by its commit.
  let commits: ReadonlySet<string> = new Set();
  if (beforeOpening(asked, pushed, head.pr.opened)) {
    const got = await get(`pulls/${at.number}/commits?per_page=${PAGE}`);
    if (got.code !== 0) return noCi(unanswered(got).unavailable);
    const shas = pullCommits(got.stdout);
    if ("why" in shas) return noCi(shas.why);
    commits = shas;
  }
  const runs = chooseRuns(asked, pushed, head.pr.opened, commits);
  if ("why" in runs) return noCi(runs.why);
  const pages: string[][] = [];
  for (const run of runs) {
    const got = await githubJobPages(forge, host, at.base, run);
    if ("unavailable" in got) return noCi(got.unavailable);
    pages.push(got);
  }
  return { pull_request: head.pr, ...ciPart(githubCiFacts(runs, pages)) };
}

/** GitLab's merge request at `url` and the CI pipelines of it, both in the project the address names. */
async function gitlabReading(forge: Forge, url: string, origin: string): Promise<CiReading | Unavailable> {
  const at = gitlabMergeAddress(url, origin);
  if (at === undefined) return { unavailable: `the merge request address is not one Jig reads: ${url}` };
  const project = `projects/${at.project}`;
  const mr = await forge.glab(["api", `${project}/merge_requests/${at.iid}`]);
  if (mr.code !== 0) return unanswered(mr);
  const opened = gitlabPullRequest(mr.stdout);
  if ("why" in opened) return { unavailable: opened.why };
  const listed = await forge.glab(["api", "--paginate", "--output", "ndjson", `${project}/merge_requests/${at.iid}/pipelines?per_page=${PAGE}`]);
  if (listed.code !== 0) return { pull_request: opened, ...ciPart({ why: unanswered(listed).unavailable }) };
  const pipelines = gitlabPipelines(listed.stdout);
  if ("why" in pipelines) return { pull_request: opened, ...ciPart(pipelines) };
  const jobs: string[] = [];
  for (const p of pipelines) {
    const r = await forge.glab(["api", "--paginate", "--output", "ndjson", `${project}/pipelines/${p.id}/jobs?include_retried=true&per_page=${PAGE}`]);
    if (r.code !== 0) return { pull_request: opened, ...ciPart({ why: unanswered(r).unavailable }) };
    jobs.push(r.stdout);
  }
  return { pull_request: opened, ...ciPart(gitlabCiFacts(pipelines, jobs)) };
}

/**
 * Reads the CI of the task's pull request and keeps it in its workspace: the fields, or the reasons there are none. A task with no
 * pull request gets no file. Called for a task housekeeping is about to move to the trash, never in a dry run; never throws.
 */
export async function captureCiRuns(ctx: JigCtx, forge: Forge, fw: ForgeWorld, tid: string): Promise<void> {
  try {
    const guard = await pullRequestGuard(ctx, forge, fw, tid);
    if (guard === undefined) return;
    if ("unavailable" in guard) {
      keepCiRuns(workspaceDir(ctx, tid), guard);
      return;
    }
    keepCiRuns(guard.dir, guard.kind === "github" ? await githubReading(forge, guard.host, guard.prUrl) : await gitlabReading(forge, guard.prUrl, guard.origin));
  } catch (e) {
    // The call may reject (a missing program, a refused call): that is the forge not answering.
    try {
      keepCiRuns(workspaceDir(ctx, tid), rejected(e));
    } catch {
      // The record is not what housekeeping is for.
    }
  }
}
