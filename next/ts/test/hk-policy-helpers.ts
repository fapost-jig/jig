// Shared by the hk-policy-*.test.ts files (task bash-tests-to-ts-5, block HK1: the housekeeping policy, moved from
// tests/housekeeping.t.sh): what the bash tests' `hk_setup`, `fixture_task`, `fixture_merge_repo`, `hk_days_ago`, `hk_stub_gh`
// and `hk_stub_gh_failing` did, written for the port run in-process with the real git and a fake forge.

import fs from "node:fs";
import path from "node:path";
import { setConfig } from "./config-helpers.ts";
import { prototype } from "./fixture-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { PINNED_NOW, forge, git, jig } from "./task-helpers.ts";
import type { Forge, JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";

/** `hk_setup`: no forge and no fetch, so a run is about the policy and the purge, not the network. */
export const HK_CONFIG = "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n";

/**
 * A project in a git repository on `main` with its config and ignore rules committed, one level down in a directory of
 * the test's own: the `..` a worktree or a link points into is not shared with tests running at once.
 */
export function hkProject(t: TestCtx, config = HK_CONFIG): string {
  const root = tmpDir(t);
  const dir = path.join(root, "repo");
  fs.mkdirSync(dir);
  makeProject(dir, config);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "config");
  return dir;
}

/** The local day of `JIG_NOW` `n` days back (`hk_days_ago`), as `YYYY-MM-DD`. */
export function daysAgo(n: number): string {
  const d = new Date(Number(PINNED_NOW) * 1000);
  d.setDate(d.getDate() - n);
  const p = (v: number): string => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * `fixture_task <id> <branch> <status> [key:value ...]` on the day `day` (`created_at` and `updated_at`): a task workspace made
 * directly, with the `branch` and `updated_at` a test needs; an override replaces its key.
 */
export function fixtureTaskOn(day: string, dir: string, id: string, branch: string, status: string, ...overrides: string[]): void {
  const keys: Array<[string, string]> = [
    ["task_id", id],
    ["branch", branch],
    ["status", status],
    ["knowledge_consolidated", status === "consolidated" ? "true" : "false"],
    ["created_at", day],
    ["updated_at", day],
  ];
  for (const kv of overrides) {
    const k = kv.slice(0, kv.indexOf(":"));
    const v = kv.slice(kv.indexOf(":") + 1);
    const at = keys.findIndex(([name]) => name === k);
    if (at >= 0) keys[at] = [k, v];
    else keys.push([k, v]);
  }
  const wsDir = path.join(dir, ".ai", "workspace", "tasks", id);
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "state"), keys.map(([k, v]) => `${k}: ${v}\n`).join(""));
  fs.writeFileSync(path.join(wsDir, "task.md"), `# ${id}\n`);
}

/** `fixtureTaskOn` the day of `JIG_NOW`. */
export const fixtureTask = (dir: string, id: string, branch: string, status: string, ...overrides: string[]): void =>
  fixtureTaskOn(daysAgo(0), dir, id, branch, status, ...overrides);

export const taskPath = (dir: string, id: string, rel = ""): string => path.join(dir, ".ai", "workspace", "tasks", id, rel);
export const runtimePath = (dir: string, rel: string): string => path.join(dir, ".ai", "runtime", rel);
export const stateOf = (dir: string, id: string): string => fs.readFileSync(taskPath(dir, id, "state"), "utf8");

/** `fixture_merge_repo`'s branches: how each of them reaches `main`, and what the ancestry tier says of it. */
function buildMergeRepo(dir: string): void {
  const write = (name: string, text: string, append = false): void => {
    if (append) fs.appendFileSync(path.join(dir, name), text);
    else fs.writeFileSync(path.join(dir, name), text);
  };
  const commit = (name: string, message: string): void => {
    git(dir, "add", name);
    git(dir, "commit", "-q", "-m", message);
  };
  git(dir, "checkout", "-q", "-b", "ff-merged");
  write("ff.txt", "ff\n");
  commit("ff.txt", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");

  git(dir, "checkout", "-q", "-b", "commit-merged");
  write("mc.txt", "mc\n");
  commit("mc.txt", "merge-commit work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge commit-merged", "commit-merged");

  // Two commits, so that only the combined diff matches the squash.
  git(dir, "checkout", "-q", "-b", "squash-merged");
  write("sq.txt", "sq1\n");
  commit("sq.txt", "squash work 1");
  write("sq.txt", "sq2\n", true);
  commit("sq.txt", "squash work 2");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "--squash", "squash-merged");
  git(dir, "commit", "-q", "-m", "squashed squash-merged");

  git(dir, "checkout", "-q", "-b", "rebase-merged");
  write("rb.txt", "rb\n");
  commit("rb.txt", "rebase work");
  git(dir, "checkout", "-q", "main");
  git(dir, "cherry-pick", "rebase-merged");

  git(dir, "checkout", "-q", "-b", "still-open");
  write("open.txt", "open\n");
  commit("open.txt", "open work");
  git(dir, "checkout", "-q", "main");

  git(dir, "checkout", "-q", "-b", "gone-merged");
  write("gone.txt", "gone\n");
  commit("gone.txt", "gone work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "--squash", "gone-merged");
  git(dir, "commit", "-q", "-m", "squashed gone-merged");
  git(dir, "branch", "-q", "-D", "gone-merged");
}

/**
 * `hk_setup` plus `fixture_merge_repo`, built once per process and copied for each test. The copy sits one level down, in
 * a directory of the test's own, as `hkProject` does.
 */
export function hkMergeProject(t: TestCtx): string {
  const proto = prototype("hk-policy-merge-repo", (c) => {
    const dir = hkProject(c);
    buildMergeRepo(dir);
    return dir;
  });
  const root = tmpDir(t);
  const dir = path.join(root, "repo");
  fs.cpSync(proto, dir, { recursive: true });
  return dir;
}

/** A project of the plain `hk_setup`, copied from one built once per process (its `..` is the test's own). */
export function hkPlainProject(t: TestCtx): string {
  const proto = prototype("hk-policy-plain", (c) => hkProject(c));
  const root = tmpDir(t);
  const dir = path.join(root, "repo");
  fs.cpSync(proto, dir, { recursive: true });
  return dir;
}

/** `jig housekeeping <args>` in the project. */
export function housekeeping(dir: string, args: readonly string[] = [], o: JigOpts = {}): Promise<Result> {
  return jig(dir, ["housekeeping", ...args], o);
}

/** What a run printed: stdout then stderr, the `$OUT` of the bash tests (`run` merged them). */
export const outOf = (r: Result): string => r.out + r.err;

/** One pull request of the fake forge: `<head> <base> <state>`, tab-separated as the bash stub printed it. */
export type PrRow = readonly [string, string, string];

/** The `PATH` of a run that finds the test's own `gh` and `glab` programs first. */
export const withPrograms = (t: TestCtx): Record<string, string> => ({ PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` });

/**
 * `hk_stub_gh <rows>` / `hk_stub_gh_failing`: a `gh` that is signed in, answers every `pr` call with the rows (tab-separated
 * `<head> <base> <state>` lines, a function for rows that change in the course of a test) or fails it, and prints nothing for
 * the rest. The project's forge and origin are the test's own to set, as `githubRows` does.
 */
export function ghStub(t: TestCtx, rows: readonly string[] | (() => readonly string[]) | "failing"): { f: Forge; o: JigOpts } {
  const f = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    {
      cmd: "gh",
      match: /^pr /,
      answer: () => {
        if (rows === "failing") return { code: 1 };
        return { code: 0, stdout: (typeof rows === "function" ? rows() : rows).map((r) => `${r}\n`).join("") };
      },
    },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);
  return { f, o: { forge: f, env: withPrograms(t) } };
}

/** GitHub as the project's forge with an origin at `url`, and `ghStub` answering with the rows (`PrRow`s) or failing. */
export function githubRows(t: TestCtx, dir: string, rows: readonly PrRow[] | "failing", url = "https://github.com/example/example.git"): { f: Forge; o: JigOpts } {
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", url);
  return ghStub(t, rows === "failing" ? rows : rows.map((r) => r.join("\t")));
}

/** `githubRows` with one row, or the failing `gh`. */
export const githubForge = (t: TestCtx, dir: string, row: PrRow | "failing"): { f: Forge; o: JigOpts } =>
  githubRows(t, dir, row === "failing" ? row : [row]);
