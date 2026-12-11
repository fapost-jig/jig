// Shared by the status-flow-*.test.ts files (task bash-tests-to-ts-5, block ST4: the staging flow, the staging drift report, tasks parked at the
// staging branch, drafts, the per-user pr-review skill, hook waivers, autopilot runs waiting for a person and an answer at the human gate of
// v0.51.2 tests/status.t.sh): `fixture_staging_repo` as an installed project built once per process, the commits that move origin's staging
// branch, the forge cache written by hand, and `jig status` read as text or as the data of `--json`.

import fs from "node:fs";
import path from "node:path";
import { prototype } from "./fixture-helpers.ts";
import { fixtureTask, installed, status } from "./status-head-helpers.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { gitEnv, git, ok, readFile, writeFile } from "./task-helpers.ts";
import type { JigOpts, TestCtx } from "./task-helpers.ts";
import { copyProject } from "./fixture-helpers.ts";

/** The clock of a run that reads the age of commits made now: the real one when asked, since the fixture's commits carry the real date. */
export const realNow = (): string => String(Math.floor(Date.now() / 1000));

/** `git` with extra environment (an author other than the tests'); must succeed. */
export function gitAs(dir: string, env: Record<string, string>, ...args: string[]): string {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ ...gitEnv(dir), ...env }) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const stagingPrototype = (): Promise<string> =>
  prototype("status-flow-staging", async (t) => {
    // `fixture_staging_repo`: a project on the staging flow with an origin and five started tasks on task/<id>: `on` merged into origin's
    // staging; `behind` merged there and then given a fix; `promoted` merged there and then given origin's main, which moved, by a merge;
    // `never` with a commit nobody shipped; `fresh` with no commit of its own. HEAD is back on main.
    const dir = await installed(t);
    fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "origin.git/\nci/\n");
    fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.flow: staging\ngit.staging_branch: staging\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "jig init snapshot");
    const fork = git(dir, "rev-parse", "HEAD").trim();
    git(dir, "clone", "-q", "--bare", ".", "origin.git");
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "branch", "staging");
    git(dir, "push", "-q", "origin", "main", "staging");
    for (const id of ["on", "behind", "promoted", "never"]) {
      git(dir, "checkout", "-q", "-b", `task/${id}`, "main");
      writeFile(dir, `${id}.txt`, `${id}\n`);
      git(dir, "add", `${id}.txt`);
      git(dir, "commit", "-q", "-m", id);
    }
    git(dir, "branch", "task/fresh", "main");
    for (const id of ["on", "behind", "promoted"]) {
      git(dir, "checkout", "-q", "staging");
      git(dir, "merge", "-q", "--no-ff", "-m", `ship ${id}`, `task/${id}`);
    }
    git(dir, "push", "-q", "origin", "staging");
    git(dir, "checkout", "-q", "task/behind");
    fs.appendFileSync(path.join(dir, "behind.txt"), "fix\n");
    git(dir, "commit", "-q", "-am", "fix behind");
    git(dir, "checkout", "-q", "main");
    writeFile(dir, "later.txt", "later\n");
    git(dir, "add", "later.txt");
    git(dir, "commit", "-q", "-m", "main moves on");
    git(dir, "push", "-q", "origin", "main");
    git(dir, "checkout", "-q", "task/promoted");
    git(dir, "merge", "-q", "--no-ff", "-m", "bring main in", "origin/main");
    git(dir, "checkout", "-q", "main");
    git(dir, "branch", "-D", "-q", "staging");
    for (const id of ["on", "behind", "promoted", "never", "fresh"]) fixtureTask(dir, id, `task/${id}`, "active", "class:T2", `base_commit:${fork}`);
    return dir;
  });

/** A copy of the staging project (`fixture_staging_repo`), its origin its own. */
export async function stagingRepo(t: TestCtx): Promise<string> {
  return copyProject(t, await stagingPrototype());
}

/** `fixture_staging_repo` with the given tasks `ready`, as a ship leaves them (`_st_park`). */
export async function parkedRepo(t: TestCtx, ...ids: string[]): Promise<string> {
  const dir = await stagingRepo(t);
  for (const id of ids) setState(dir, id, "status: active", "status: ready");
  return dir;
}

/** Replace one whole line of a task's state file. */
export function setState(dir: string, id: string, from: string, to: string): void {
  const rel = `.ai/workspace/tasks/${id}/state`;
  const text = readFile(dir, rel);
  if (!text.split("\n").includes(from)) throw new Error(`no line ${JSON.stringify(from)} in ${rel}`);
  writeFile(dir, rel, text.split("\n").map((l) => (l === from ? to : l)).join("\n"));
}

/** `sed '/^<key>:/d' .ai/config.yaml`. */
export function dropConfig(dir: string, key: string): void {
  writeFile(dir, ".ai/config.yaml", readFile(dir, ".ai/config.yaml").split("\n").filter((l) => !l.startsWith(`${key}:`)).join("\n"));
}

/** `fixture_staging_ci_lands <id>`: what CI does under `git.staging_land: external`: task/<id> pushed and merged into staging with no pull request. */
export function ciLands(dir: string, id: string): void {
  git(dir, "push", "-q", "origin", `task/${id}`);
  if (!fs.existsSync(path.join(dir, "ci"))) git(dir, "clone", "-q", "origin.git", "ci");
  const ci = path.join(dir, "ci");
  git(ci, "fetch", "-q", "origin");
  git(ci, "checkout", "-q", "-B", "staging", "origin/staging");
  git(ci, "merge", "-q", "--no-ff", "-m", `CI lands ${id}`, `origin/task/${id}`);
  git(ci, "push", "-q", "origin", "staging");
  git(dir, "fetch", "-q", "origin");
}

/** A commit straight onto origin's staging branch from a checkout that is gone again, fetched back. */
export function commitToStaging(dir: string, file: string, message: string, env: Record<string, string> = {}): void {
  git(dir, "checkout", "-q", "-B", "staging", "origin/staging");
  writeFile(dir, file, `${file}\n`);
  git(dir, "add", file);
  gitAs(dir, env, "commit", "-q", "-m", message);
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-D", "-q", "staging");
  git(dir, "fetch", "-q", "origin");
}

/**
 * `st_backdate_staging <days>`: origin's staging branch rebuilt with the commits of its first-parent line `days` old: the same trees and
 * the other parents. The days are counted from `realNow()`, which the run that reads them is pinned to.
 */
export function backdateStaging(dir: string, days: number): void {
  const when = `${Number(realNow()) - days * 86400} +0000`;
  const root = git(dir, "merge-base", "origin/staging", "main").trim();
  let created = root;
  const commits = git(dir, "rev-list", "--first-parent", "--reverse", "origin/staging", `^${root}`).split("\n").filter((c) => c !== "");
  for (const c of commits) {
    const parents = git(dir, "rev-list", "--parents", "-n", "1", c).trim().split(" ").slice(2);
    const args = ["-p", created];
    for (const p of parents) args.push("-p", p);
    const subject = git(dir, "log", "-1", "--format=%s", c).trim();
    created = gitAs(dir, { GIT_COMMITTER_DATE: when }, "commit-tree", `${c}^{tree}`, ...args, "-m", subject).trim();
  }
  git(dir, "push", "-q", "-f", "origin", `${created}:refs/heads/staging`);
  git(dir, "fetch", "-q", "origin");
}

/** The forge cache, written by hand (`printf '...' > .ai/runtime/forge-cache`): one row per argument, its fields joined by tabs. */
export function forgeCache(dir: string, ...rows: Array<readonly string[]>): void {
  writeFile(dir, ".ai/runtime/forge-cache", rows.map((r) => r.join("\t") + "\n").join(""));
}

/** `jig status` that must succeed: its text. */
export async function statusText(dir: string, args: readonly string[] = [], o: JigOpts = {}): Promise<string> {
  const r = await status(dir, args, o);
  if (r.code !== 0) throw new Error(`jig status ${args.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
  return r.out;
}

/** The text of a run: stdout and stderr together. */
export const txt = (r: { out: string; err: string }): string => r.out + r.err;

/** A run with the real clock, which the commits of the staging project carry. */
export const atNow = (extra: Record<string, string> = {}): JigOpts => ({ env: { JIG_NOW: realNow(), ...extra } });

export { ok };
