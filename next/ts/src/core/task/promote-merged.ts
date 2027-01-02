// Which tasks a promotion that was merged has brought to the base already, where ancestry does not say it: a squash or a
// rebase merge makes new commits. The forge is asked, not the content of the base
// (adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent): an answer "already there" makes
// `jig task promote --all` leave the task out, and work left out by mistake never reaches the base.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { errorLine } from "../forge/forge.ts";
import type { Forge } from "../forge/forge.ts";

/** A task's branch on origin: its name and its tip. */
export interface Branch {
  readonly id: string;
  readonly name: string;
  readonly sha: string;
}

export interface Merged {
  /** The merged pull request that brought each task found in the base. */
  readonly urls: ReadonlyMap<string, string>;
  /** What could not be answered, in words; the tasks it is about are not in `urls`. */
  readonly unanswered: readonly string[];
}

/** A merged pull request of this repository: its head's name and commit. */
interface Row {
  readonly head: string;
  readonly commit: string;
  readonly url: string;
}

/** How many merged pull requests one question brings, the newest; a branch not among them is asked for by its name. */
const GITHUB_LIMIT = 200;
const GITLAB_LIMIT = 100;

function lines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** The pull requests into <base>, merged or all, every head or <head>, a fork's left out; or why the forge gave none. */
async function ask(forge: Forge, kind: string, base: string, head: string, state: "merged" | "all" = "merged"): Promise<{ rows: Row[]; full: boolean } | { why: string }> {
  const github = kind === "github";
  const from = head === "" ? [] : [github ? "--head" : "--source-branch", head];
  const r = github
    ? await forge.gh(
        ["pr", "list", "--state", state, "--base", base, ...from, "--limit", String(GITHUB_LIMIT), "--json", "headRefName,headRefOid,url,isCrossRepository", "--jq", '.[] | "\\(.headRefName)\\t\\(.headRefOid)\\t\\(.url)\\t\\(.isCrossRepository)"'],
        true,
      )
    : await forge.glab(["mr", "list", `--${state}`, "--target-branch", base, ...from, "--per-page", String(GITLAB_LIMIT), "--output", "json"]);
  if (r.code !== 0) return { why: errorLine(`${r.stderr}${r.stdout}`.trim()) || "it gave no reason" };
  const listed = github ? githubRows(r.stdout) : gitlabRows(r.stdout);
  if (listed === undefined) return { why: "its answer could not be read" };
  // A fork may have a branch of the same name: what does not say that it is of this repository is not taken for it.
  return { rows: listed.filter((l) => l.ours && /^[0-9a-f]{40,64}$/.test(l.commit)), full: listed.length >= (github ? GITHUB_LIMIT : GITLAB_LIMIT) };
}

/** The heads of the pull requests from <head> into <base>, newest first, whatever their state; undefined for no answer. */
export async function landedHeads(forge: Forge, head: string, base: string): Promise<string[] | undefined> {
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    return undefined;
  }
  if (kind !== "github" && kind !== "gitlab") return undefined;
  const a = await ask(forge, kind, base, head, "all");
  return "why" in a ? undefined : a.rows.filter((r) => r.head === head).map((r) => r.commit);
}

function githubRows(out: string): (Row & { ours: boolean })[] {
  return lines(out).map((l) => {
    const [head = "", commit = "", url = "", fork = ""] = l.split("\t");
    return { head, commit, url, ours: fork === "false" };
  });
}

function gitlabRows(out: string): (Row & { ours: boolean })[] | undefined {
  let list: unknown;
  try {
    list = JSON.parse(out.trim() === "" ? "[]" : out);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const word = (v: unknown): string => (typeof v === "string" ? v : "");
  return (list as (Record<string, unknown> | null)[]).map((o) => ({
    head: word(o?.["source_branch"]),
    commit: word(o?.["sha"]),
    url: word(o?.["web_url"]),
    ours: typeof o?.["source_project_id"] === "number" && o["source_project_id"] === o["target_project_id"],
  }));
}

/**
 * Which of <branches> a merged pull request from the branch into <base> has brought there whole: every commit the branch has
 * and the base does not is in the head that pull request was merged at. No commit is excepted, a merge of the base neither:
 * it may hold a resolved conflict, and what a commit holds is not guessed here. The branch's name only finds the pull
 * request; a name used again, or commits added after the merge, are judged by that head. One question answers for all
 * branches unless the forge has more merged pull requests than it lists at once.
 */
export async function mergedIntoBase(ctx: JigCtx, forge: Forge, base: string, baseSha: string, branches: readonly Branch[]): Promise<Merged> {
  const urls = new Map<string, string>();
  const unanswered: string[] = [];
  const answer: Merged = { urls, unanswered };
  if (branches.length === 0) return answer;
  const silent = (why: string): Merged => {
    unanswered.push(`could not ask the forge which pull requests into ${base} are merged (${why}); a task merged there by a squash or a rebase may be promoted again`);
    return answer;
  };
  let kind: string;
  try {
    kind = await forge.forgeKind();
  } catch {
    kind = "none";
  }
  if (kind !== "github" && kind !== "gitlab") return silent("no forge available");
  const first = await ask(forge, kind, base, "");
  if ("why" in first) return silent(first.why);

  let byName = first.full;
  for (const b of branches) {
    let rows = first.rows.filter((r) => r.head === b.name);
    if (rows.length === 0 && byName) {
      const one = await ask(forge, kind, base, b.name);
      if ("why" in one) {
        // Not asked again for the rest: each question may take the whole time limit of a silent forge.
        byName = false;
        unanswered.push(`could not ask the forge whether a pull request from ${b.name} into ${base} is merged (${one.why}); it, and any other branch not among the newest merged, may be promoted again`);
        continue;
      }
      rows = one.rows.filter((r) => r.head === b.name);
    }
    let missing = "";
    for (const r of rows) {
      if ((await git(ctx, ctx.root, ["cat-file", "-e", `${r.commit}^{commit}`])).code !== 0) {
        missing = `could not read ${r.commit}, the head ${r.url} was merged at, so whether it brought all of ${b.id} to ${base} is not known`;
        continue;
      }
      const since = await git(ctx, ctx.root, ["rev-list", "-n", "1", b.sha, `^${baseSha}`, `^${r.commit}`]);
      if (since.code !== 0 || text(since.stdout).trim() !== "") continue;
      urls.set(b.id, r.url);
      break;
    }
    if (missing !== "" && !urls.has(b.id)) unanswered.push(missing);
  }
  return answer;
}
