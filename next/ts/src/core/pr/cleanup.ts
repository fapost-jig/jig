// `jig pr list` and `jig pr cleanup <n|url>` (scripts/lib/pr.sh `_pr_list`, `_pr_cleanup`): what fetch made for a pull
// request, shown and taken back — the worktree, the refs of Jig's own, the state.

import { JigError, die } from "../errors.ts";
import { text } from "../exec.ts";
import { isDir, isFile, readDirEntries, recordGet, removeDirIfEmpty, removeFile, worktreeLeftover, exists } from "../storage/pr.ts";
import { PR_USAGE, clone, commonDir, newPr, prGit, prGitOut, project, resolveArg, stateDir, validNumber, worktreeKind, worktreePath } from "./common.ts";
import type { PrEnv } from "./common.ts";

/** `_pr_list`: one line a fetched pull request, from the clone's workspace and from its git directory. */
export async function prList(p: PrEnv, args: readonly string[]): Promise<number> {
  if (args.length !== 0) throw new JigError("usage", `pr list: unknown argument: ${args[0]}; ${PR_USAGE}`);
  const common = (await commonDir(p)) ?? "";
  let any = false;
  let out = "";
  for (const root of [`${clone(p)}/.ai/workspace/pr`, common === "" ? "" : `${common}/jig/pr`]) {
    if (root === "" || !isDir(root)) continue;
    // `for d in "$root"/*/`: directories (a link to one too), not hidden ones, in the glob's order.
    const names = (readDirEntries(root) ?? []).map((e) => e.name).filter((n) => !n.startsWith(".")).sort();
    for (const n of names) {
      const d = `${root}/${n}`;
      if (!isDir(d)) continue;
      if (!validNumber(n)) continue;
      const rec = `${d}/record`;
      if (!isFile(rec)) continue;
      any = true;
      const has = isFile(`${d}/draft.md`) ? "yes" : "no";
      out += `${n} ${recordGet(rec, "url")} head=${recordGet(rec, "head")} worktree=${recordGet(rec, "worktree")} draft=${has}\n`;
    }
  }
  if (!any) out += "no pull requests fetched in this clone\n";
  p.out(out);
  return 0;
}

/** What a git call printed that a person sees: its stdout and stderr, as bash leaves them on the terminal. */
function showGit(p: PrEnv, r: { stdout: Buffer; stderr: Buffer }): void {
  if (r.stdout.length > 0) p.out(text(r.stdout));
  if (r.stderr.length > 0) p.err(text(r.stderr));
}

/**
 * `_pr_cleanup <n|url>`: takes back what fetch made for one pull request, and nothing else — the worktree (only by
 * `git worktree remove` without --force, only when git lists it detached and unlocked), the refs
 * refs/jig/pr/<n>/{head,base,pr-base,reviewed} (each at the commit it holds when read), and the state jig wrote.
 */
export async function prCleanup(p: PrEnv, args: readonly string[]): Promise<number> {
  if (args.length !== 1) throw new JigError("usage", `pr cleanup: one pull request number or URL is required; ${PR_USAGE}`);
  const pr = newPr();
  await resolveArg(p, pr, "cleanup", args[0] as string);
  const n = pr.n;
  const wt = worktreePath(p, n);
  const kind = await worktreeKind(p, wt);
  let did = false;
  switch (kind) {
    case "detached": {
      const r = await prGit(p, project(p), ["worktree", "remove", wt]);
      showGit(p, r);
      if (r.code !== 0) {
        throw die(`pr cleanup: git kept the worktree ${wt} (above); commit nothing there — discard what changed in it, then run cleanup again`);
      }
      if (exists(wt) && !worktreeLeftover(wt)) p.err(`jig: warning: pr cleanup: ${wt} still holds files git did not remove; delete them yourself\n`);
      p.out(`removed worktree ${wt}\n`);
      did = true;
      break;
    }
    case "none":
      if (exists(wt)) p.err(`jig: warning: pr cleanup: ${wt} is not a worktree of this clone; left as it is\n`);
      break;
    case "locked":
      throw die(`pr cleanup: the worktree ${wt} is locked; git worktree unlock it first, then run cleanup again`);
    default:
      throw die(`pr cleanup: ${wt} has a branch checked out; it is not a pull request jig fetched, so it stays`);
  }
  for (const r of ["head", "base", "pr-base", "reviewed"]) {
    const sha = await prGitOut(p, project(p), ["rev-parse", "--verify", "--quiet", `refs/jig/pr/${n}/${r}`]);
    if (sha === undefined) continue;
    const u = await prGit(p, project(p), ["update-ref", "-d", `refs/jig/pr/${n}/${r}`, sha]);
    showGit(p, u);
    if (u.code !== 0) throw die(`pr cleanup: could not delete refs/jig/pr/${n}/${r}`);
    p.out(`deleted ref refs/jig/pr/${n}/${r}\n`);
    did = true;
  }
  const dir = await stateDir(p, n);
  if (isDir(dir)) {
    for (const f of ["record", "draft.md", "payload.json", "shown.md", "shown", "posted", "post.json", "followup"]) removeFile(`${dir}/${f}`);
    // `for r in "$dir"/part-*.json`: the number between, a pull request number or 0.
    const parts = (readDirEntries(dir) ?? []).map((e) => e.name).filter((f) => f.startsWith("part-") && f.endsWith(".json") && f.length >= "part-.json".length).sort();
    for (const f of parts) {
      const k = f.slice("part-".length, f.length - ".json".length);
      if (validNumber(k) || k === "0") removeFile(`${dir}/part-${k}.json`);
    }
    if (removeDirIfEmpty(dir)) {
      p.out(`removed ${dir}\n`);
      did = true;
    } else p.err(`jig: warning: pr cleanup: ${dir} holds files jig did not write; left as it is\n`);
  }
  if (!did) p.out(`nothing to clean up for pull request ${n}\n`);
  return 0;
}
